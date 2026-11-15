import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { getFirebaseDb } from "@/lib/firebase-admin";
import { invalidateAdminScopes } from "@/lib/admin-cache";

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id: rawId } = await params;
    const id = String(rawId || "").trim();
    if (!id) return NextResponse.json({ error: "Order id required" }, { status: 400 });
    const db = getFirebaseDb();
    const doc = await db.collection("orders").doc(id).get();
    if (!doc.exists) return NextResponse.json({ error: "Order not found" }, { status: 404 });
    const data = doc.data() || {};
    const shipmentSnap = await db.collection("shipments").doc(id).get();
    const shipment = shipmentSnap.exists ? shipmentSnap.data() : null;
    return NextResponse.json({ order: data, shipment });
  } catch (error) {
    return NextResponse.json({ error: String((error as Error).message || error) }, { status: 500 });
  }
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin();
    const { id: rawId } = await params;
    const id = String(rawId || "").trim();
    if (!id || id.includes("/") || id.includes("\\")) {
      return NextResponse.json({ error: "A valid order id is required." }, { status: 400 });
    }

    const db = getFirebaseDb();
    const orderRef = db.collection("orders").doc(id);
    let deletedOrderNumber = 0;
    let inventoryRestored = false;
    let shipmentExists = false;

    await db.runTransaction(async (tx) => {
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists) throw new Error("ORDER_NOT_FOUND");
      const order = orderSnap.data() || {};
      const orderNumber = Number(order.orderNumber || 0);
      deletedOrderNumber = orderNumber;

      const shipmentRef = db.collection("shipments").doc(id);
      const razorpayOrderId = String(order.razorpayOrderId || "").trim();
      const checkoutRef = razorpayOrderId ? db.collection("checkoutRecords").doc(razorpayOrderId) : null;
      const sessionRef = razorpayOrderId ? db.collection("checkoutSessions").doc(razorpayOrderId) : null;
      const [shipmentSnap, checkoutSnap, sessionSnap] = await Promise.all([
        tx.get(shipmentRef),
        checkoutRef ? tx.get(checkoutRef) : Promise.resolve(null),
        sessionRef ? tx.get(sessionRef) : Promise.resolve(null),
      ]);
      shipmentExists = shipmentSnap.exists || (Array.isArray(order.tracking) && order.tracking.length > 0);

      const fulfillment = String(order.fulfillmentStatus || "").toUpperCase();
      const mayRestoreInventory = !["SHIPPED", "IN_TRANSIT", "OUT_FOR_DELIVERY", "FULFILLED", "DELIVERED"].includes(fulfillment);
      const quantities = new Map<string, number>();
      if (mayRestoreInventory && Array.isArray(order.lineItems)) {
        for (const item of order.lineItems) {
          const productId = String(item?.productId || item?.id || "").trim();
          const quantity = Math.max(0, Math.floor(Number(item?.quantity || 0)));
          if (productId && !productId.includes("/") && quantity > 0) {
            quantities.set(productId, (quantities.get(productId) || 0) + quantity);
          }
        }
      }

      const productRefs = [...quantities.keys()].map((productId) => db.collection("products").doc(productId));
      const productSnaps = await Promise.all(productRefs.map((ref) => tx.get(ref)));
      productSnaps.forEach((productSnap, index) => {
        if (!productSnap.exists) return;
        const currentQuantity = Number(productSnap.get("inventoryQuantity") ?? productSnap.get("quantity") ?? 0);
        tx.update(productSnap.ref, {
          inventoryQuantity: currentQuantity + (quantities.get(productSnap.id) || 0),
          updatedAt: new Date().toISOString(),
        });
        inventoryRestored = true;
      });

      tx.delete(orderRef);
      const now = new Date().toISOString();
      if (checkoutRef && checkoutSnap?.exists) {
        tx.set(checkoutRef, {
          orderDeleted: true,
          orderDeletedAt: now,
          orderCreated: false,
          firebaseOrderId: null,
          orderNumber: null,
          checkoutStatus: "order_deleted",
          lastError: "Order deleted by admin.",
          updatedAt: now,
        }, { merge: true });
      }
      if (sessionRef && sessionSnap?.exists) {
        tx.set(sessionRef, { orderDeleted: true, orderDeletedAt: now, updatedAt: now }, { merge: true });
      }
    });

    invalidateAdminScopes("orders", "products", "customers");
    return NextResponse.json({ ok: true, orderNumber: deletedOrderNumber, inventoryRestored, shipmentExists });
  } catch (error) {
    const message = String((error as Error).message || error);
    if (message === "ORDER_NOT_FOUND") return NextResponse.json({ error: "Order not found." }, { status: 404 });
    const status = message === "ADMIN_REQUIRED" ? 404 : message === "UNAUTHENTICATED" ? 401 : 500;
    return NextResponse.json({ error: status === 500 ? message : "Not found." }, { status });
  }
}
