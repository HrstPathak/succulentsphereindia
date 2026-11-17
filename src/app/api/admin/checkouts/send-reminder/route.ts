import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-auth";
import { getFirebaseDb } from "@/lib/firebase-admin";
import { sendCheckoutReminderEmail } from "@/lib/checkout-reminder-email";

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

    const reference = getFirebaseDb().collection("checkoutRecords").doc(checkoutId);
    const snapshot = await reference.get();
    if (!snapshot.exists) return NextResponse.json({ error: "Checkout record not found." }, { status: 404 });

    const record = snapshot.data() || {};
    if (String(record.paymentStatus || "").toLowerCase() !== "pending" || record.orderCreated) {
      return NextResponse.json({ error: "Reminders can only be sent for pending checkouts without an order." }, { status: 409 });
    }

    const customer = record.customer && typeof record.customer === "object" ? record.customer : {};
    const email = String(customer.email || record.customerEmail || "").trim();
    if (!email) return NextResponse.json({ error: "This checkout has no customer email address." }, { status: 400 });

    const result = await sendCheckoutReminderEmail({
      to: email,
      firstName: String(customer.fullName || customer.name || "").trim().split(/\s+/)[0] || null,
      siteOrigin: String(record.siteOrigin || "").trim() || null,
      items: Array.isArray(record.items) ? record.items : [],
    });
    const sentAt = new Date().toISOString();
    await reference.set({
      checkoutReminderEmailStatus: "sent",
      checkoutReminderEmailProvider: result.provider,
      checkoutReminderEmailProviderId: result.id || "",
      checkoutReminderEmailSentAt: sentAt,
      checkoutReminderEmailError: "",
    }, { merge: true });

    return NextResponse.json({ ok: true, sentAt, provider: result.provider, embeddedImages: result.embeddedImages });
  } catch (error) {
    const message = String((error as Error)?.message || error);
    if (checkoutId && !["ADMIN_REQUIRED", "UNAUTHENTICATED"].includes(message)) {
      await getFirebaseDb().collection("checkoutRecords").doc(checkoutId).set({
        checkoutReminderEmailStatus: "failed",
        checkoutReminderEmailError: message.slice(0, 300),
        checkoutReminderEmailUpdatedAt: new Date().toISOString(),
      }, { merge: true }).catch(() => undefined);
    }
    const status = message === "ADMIN_REQUIRED" ? 404 : message === "UNAUTHENTICATED" ? 401 : 500;
    return NextResponse.json({ error: status === 500 ? message : "Not found." }, { status });
  }
}
