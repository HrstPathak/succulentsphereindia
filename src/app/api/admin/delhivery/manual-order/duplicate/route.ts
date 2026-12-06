import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { getFirebaseDb } from "@/lib/firebase-admin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const asText = (value: unknown) => String(value ?? "").trim();
const toDocId = (orderId: string) => orderId.replace(/[^A-Za-z0-9_-]/g, "_");

export async function POST(request: Request) {
  try {
    await requireAdmin();
    const body = await request.json();
    const sourceId = asText(body?.id);
    if (!sourceId || sourceId.includes("/") || sourceId.includes("\\")) {
      return NextResponse.json({ error: "A valid saved order is required." }, { status: 400 });
    }

    const db = getFirebaseDb();
    const sourceSnapshot = await db.collection("manualOrders").doc(sourceId).get();
    if (!sourceSnapshot.exists) {
      return NextResponse.json({ error: "That saved order could not be found." }, { status: 404 });
    }

    const source = sourceSnapshot.data() || {};
    const parentOrderId = asText(source.parentOrderId) || asText(source.orderId) || sourceId;
    if (!/^[A-Za-z0-9_-]+$/.test(parentOrderId)) {
      return NextResponse.json({ error: "This order ID cannot be copied safely." }, { status: 409 });
    }

    const siblings = await db
      .collection("manualOrders")
      .where("parentOrderId", "==", parentOrderId)
      .get();
    const childPattern = new RegExp(`^${parentOrderId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-(\\d+)$`);
    let highestSequence = 1;
    for (const sibling of siblings.docs) {
      const siblingOrderId = asText(sibling.get("orderId"));
      const match = siblingOrderId.match(childPattern);
      const sequence = Number(match?.[1] || 0);
      if (sequence >= 2) highestSequence = Math.max(highestSequence, sequence);
    }

    let nextSequence = highestSequence + 1;
    let newOrderId = `${parentOrderId}-${nextSequence}`;
    // Also guard against IDs created before parentOrderId was introduced.
    while ((await db.collection("manualOrders").doc(toDocId(newOrderId)).get()).exists) {
      nextSequence += 1;
      newOrderId = `${parentOrderId}-${nextSequence}`;
    }

    return NextResponse.json({
      ok: true,
      parentOrderId,
      draft: {
        orderId: newOrderId,
        name: asText(source.name),
        phone: asText(source.phone),
        email: asText(source.email),
        address: asText(source.address),
        city: asText(source.city),
        state: asText(source.state),
        pincode: asText(source.pincode),
        amount: String(source.amount ?? ""),
        paymentMode: asText(source.paymentMode).toUpperCase() === "PREPAID" ? "Prepaid" : "COD",
      },
    });
  } catch (error) {
    const message = String((error as Error).message || error);
    const status = message === "UNAUTHENTICATED" ? 401 : message === "ADMIN_REQUIRED" ? 404 : 500;
    return NextResponse.json({ error: status === 500 ? message : "Not found." }, { status });
  }
}
