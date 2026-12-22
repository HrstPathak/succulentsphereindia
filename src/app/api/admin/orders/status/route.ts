import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { getFirebaseDb } from "@/lib/firebase-admin";
import { sendOrderStatusEmail, type OrderLifecycleStatus } from "@/lib/order-email";
import { buildDelhiveryTrackingUrl } from "@/lib/delhiveryTracking";
import { invalidateAdminScopes } from "@/lib/admin-cache";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Carrier milestones now come from the daily Delhivery job. Admins retain the
// cancellation action because that is a store decision, not a carrier scan.
const ALLOWED: OrderLifecycleStatus[] = ["CANCELLED"];

/** Fulfillment value stored on the order for each lifecycle status. */
/**
 * POST /api/admin/orders/status
 *
 * Carrier milestone changes are automated by the Delhivery sync. Admins use
 * this route to cancel a store order; a carrier RTO is not a store cancellation.
 */
export async function POST(req: Request) {
  try {
    await requireAdmin();
    const body = await req.json();
    const id = String(body?.id || "").trim();
    const status = String(body?.status || "").toUpperCase() as OrderLifecycleStatus;
    const sendEmail = body?.sendEmail !== false;

    if (!id) return NextResponse.json({ error: "order id required" }, { status: 400 });
    if (!ALLOWED.includes(status)) {
      return NextResponse.json(
        { error: `status must be one of: ${ALLOWED.join(", ")}` },
        { status: 400 },
      );
    }

    const db = getFirebaseDb();
    const doc = await db.collection("orders").doc(id).get();
    if (!doc.exists) {
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }
    const data: any = doc.data() || {};
    const now = new Date().toISOString();

    const patch: Record<string, unknown> = {
      fulfillmentStatus: "CANCELLED",
      status,
      statusSource: "admin_manual",
      statusUpdatedAt: now,
      updatedAt: now,
      shippingEmailFlag: -1,
    };
    patch.cancelledAt = now;
    await doc.ref.set(patch, { merge: true });
    invalidateAdminScopes("orders");

    // Mirror onto the shipment record so both views agree.
    const shipmentRef = db.collection("shipments").doc(id);
    if ((await shipmentRef.get()).exists) {
      await shipmentRef.set(
        {
          fulfillmentStatus: "CANCELLED",
          status,
          statusSource: "admin_manual",
          statusUpdatedAt: now,
          updatedAt: now,
        },
        { merge: true },
      );
    }

    let email: { sent: boolean; skipped: boolean } = { sent: false, skipped: true };
    if (sendEmail) {
      const trackingNumber = data.awb || (data.tracking || [])[0]?.number || "";
      email = await sendOrderStatusEmail({
        orderId: id,
        orderNumber: Number(data.orderNumber || 0),
        customerName: data.customer?.fullName || data.customer?.name || "Customer",
        customerEmail: data.customer?.email || data.emailLower || "",
        status,
        trackingNumber,
        trackingUrl: buildDelhiveryTrackingUrl(trackingNumber),
        carrier: data.tracking?.[0]?.company || data.carrier || "Delhivery",
      });
    }

    return NextResponse.json({ ok: true, id, status, email });
  } catch (error) {
    const message = String((error as Error).message || error);
    if (message === "ADMIN_REQUIRED" || message === "UNAUTHENTICATED") {
      return NextResponse.json({ error: message }, { status: 404 });
    }
    console.error("Admin order status error:", error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
