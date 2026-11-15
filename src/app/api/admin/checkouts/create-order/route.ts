import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { getFirebaseDb } from "@/lib/firebase-admin";
import { invalidateAdminScopes } from "@/lib/admin-cache";
import {
  ensureFirebaseOrderForPayment,
  getCheckoutSessionByOrderId,
  noteCheckoutSessionError,
} from "@/lib/razorpayCheckout";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  let checkoutId = "";
  try {
    await requireAdmin();
    const body = await request.json();
    checkoutId = String(body?.id || "").trim();
    if (!checkoutId || checkoutId.includes("/") || checkoutId.includes("\\")) {
      return NextResponse.json({ error: "A valid checkout record ID is required." }, { status: 400 });
    }

    const db = getFirebaseDb();
    const [recordSnapshot, session] = await Promise.all([
      db.collection("checkoutRecords").doc(checkoutId).get(),
      getCheckoutSessionByOrderId(checkoutId),
    ]);
    if (!recordSnapshot.exists || !session) {
      return NextResponse.json({ error: "Checkout record or payment session not found." }, { status: 404 });
    }

    const record = recordSnapshot.data() || {};
    if (record.orderDeleted) {
      return NextResponse.json({ error: "This checkout's order was deleted and cannot be recreated from this record." }, { status: 409 });
    }
    if (record.orderCreated || session.firebaseOrderId) {
      return NextResponse.json({ error: "An order has already been created for this checkout." }, { status: 409 });
    }
    if (String(record.paymentStatus || "").toLowerCase() !== "pending" || String(session.paymentStatus || "pending").toLowerCase() !== "pending") {
      return NextResponse.json({ error: "Only pending checkout records can be manually created as orders." }, { status: 409 });
    }

    const result = await ensureFirebaseOrderForPayment({
      razorpayOrderId: checkoutId,
      paymentId: session.paymentId || String(record.paymentId || ""),
      paymentStatus: "captured",
      amountPaise: Number(session.expectedAmountPaise),
      currency: session.currency,
      adminConfirmPayment: true,
      waitForLockMs: 15000,
    });

    if (result.firebaseOrderId) invalidateAdminScopes("orders");
    return NextResponse.json({
      ok: true,
      firebaseOrderId: result.firebaseOrderId || "",
      orderNumber: result.orderNumber || 0,
      alreadyCreated: result.alreadyCreated,
      processing: result.processing,
      paymentMode: session.paymentMode,
      shipment: result.shipment || null,
    }, { status: result.processing ? 202 : 200 });
  } catch (error) {
    const message = String((error as Error).message || "Unable to create the order.");
    if (checkoutId && !["ADMIN_REQUIRED", "UNAUTHENTICATED"].includes(message)) {
      await noteCheckoutSessionError(checkoutId, message).catch(() => undefined);
    }
    const status = message === "ADMIN_REQUIRED" ? 404 : message === "UNAUTHENTICATED" ? 401 : 500;
    return NextResponse.json({ error: status === 500 ? message : "Not found." }, { status });
  }
}
