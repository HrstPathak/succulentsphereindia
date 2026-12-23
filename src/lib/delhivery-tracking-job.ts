import "server-only";

import { getFirebaseDb } from "@/lib/firebase-admin";
import { getOrderPaymentSummary } from "@/lib/orderAmounts";
import { buildOrderTrackerUrl } from "@/lib/delhiveryTracking";
import {
  fetchDelhiveryTrackingEvents,
  normalizeDelhiveryLifecycle,
  type DelhiveryTrackingEvent,
} from "@/lib/delhivery";
import { sendOrderStatusEmail } from "@/lib/order-email";
import type { OrderStatusEmailStatus } from "@/lib/email-templates/orderStatus";

const PAGE_SIZE = 240;
const AWBS_PER_REQUEST = 30;
const MAX_PARALLEL_REQUESTS = 3;
const FLAG: Record<"IN_TRANSIT" | "OUT_FOR_DELIVERY" | "DELIVERED", number> = {
  IN_TRANSIT: 1,
  OUT_FOR_DELIVERY: 2,
  DELIVERED: 4,
};

type OrderRecord = Record<string, any>;
type JobCounts = {
  scanned: number;
  changed: number;
  delivered: number;
  returned: number;
  skippedNoAwb: number;
  missingAtCarrier: number;
  missingAwbs: string[];
  lookupErrors: number;
  lookupErrorDetails: string[];
  emailSent: number;
  emailSkipped: number;
  emailFailed: number;
  etaEmailsSent: number;
  processingEmailsSent: number;
};

function localDateKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${value.year}-${value.month}-${value.day}`;
}

function addDays(dateKey: string, days: number): string {
  const [year, month, day] = dateKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}-${String(date.getUTCDate()).padStart(2, "0")}`;
}

function carrierDay(value: unknown): string {
  const match = String(value || "").trim().match(/^(\d{4}-\d{2}-\d{2})/);
  return match?.[1] || "";
}

function displayCarrierDate(value: unknown): string {
  const match = String(value || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return "";
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(date);
}

function displayCarrierDateTime(value: unknown): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const parsed = new Date(hasZone ? raw : `${raw}+05:30`);
  if (!Number.isFinite(parsed.getTime())) return raw;
  return `${new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(parsed)} IST`;
}

function displayCarrierLocation(value: unknown): string {
  return String(value || "")
    .trim()
    .replace(/_[A-Z0-9]{1,4}(?=\s*\()/g, "")
    .replace(/_/g, " ")
    .replace(/\s+/g, " ");
}

function orderWaybills(order: OrderRecord): string[] {
  // The tracking array can contain UPL numbers and obsolete AWBs from earlier
  // label attempts. `awb` is the canonical current Delhivery waybill. Only
  // fall back to a numeric Delhivery-format number for legacy orders without it.
  const canonical = String(order.awb || "").trim();
  if (/^\d{14}$/.test(canonical)) return [canonical];
  const legacy = Array.isArray(order.tracking)
    ? order.tracking.map((item: any) => String(item?.number || "").trim()).find((value) => /^\d{14}$/.test(value))
    : "";
  return legacy ? [legacy] : [];
}

/** Adopt flags already sent by earlier/manual flows before the first cron run. */
function initialFlag(order: OrderRecord): number {
  const explicit = Number(order.shippingEmailFlag);
  if ([-1, 0, 1, 2, 4].includes(explicit)) return explicit;
  const fulfillment = String(order.fulfillmentStatus || order.status || "").toUpperCase();
  if (fulfillment === "CANCELLED" || order.statusEmail_CANCELLED?.status === "sent") return -1;
  if (order.statusEmail_DELIVERED?.status === "sent") return 4;
  if (order.statusEmail_OUT_FOR_DELIVERY?.status === "sent") return 2;
  if (
    order.statusEmail_IN_TRANSIT?.status === "sent" ||
    String(order.trackingEmailStatus || "").toLowerCase() === "sent"
  ) return 1;
  return 0;
}

function statusData(event: DelhiveryTrackingEvent) {
  const lastScan = event.scans[event.scans.length - 1];
  return {
    delhiveryStatus: event.status,
    delhiveryStatusType: event.statusType,
    delhiveryStatusCode: event.statusCode,
    delhiveryStatusInstructions: event.instructions,
    delhiveryStatusLocation: event.statusLocation || String(lastScan?.ScannedLocation || ""),
    delhiveryStatusDateTime: event.statusDateTime || String(lastScan?.ScanDateTime || lastScan?.StatusDateTime || ""),
    delhiveryExpectedDeliveryDate: event.expectedDeliveryDate || "",
    delhiveryPromisedDeliveryDate: event.promisedDeliveryDate || "",
    delhiveryLastScans: event.scans.slice(-12).map((scan) => ({
      status: String(scan.Scan || ""),
      type: String(scan.ScanType || ""),
      code: String(scan.StatusCode || ""),
      dateTime: String(scan.ScanDateTime || scan.StatusDateTime || ""),
      location: String(scan.ScannedLocation || ""),
      instructions: String(scan.Instructions || ""),
    })),
  };
}

async function persistOrderAndShipment(orderId: string, order: OrderRecord, patch: Record<string, unknown>) {
  const db = getFirebaseDb();
  const shipmentPatch: Record<string, unknown> = {
    orderId,
    awb: String(order.awb || order.tracking?.[0]?.number || ""),
    tracking: Array.isArray(order.tracking) ? order.tracking : [],
    ...Object.fromEntries(Object.entries(patch).filter(([key]) => key.startsWith("delhivery") || key.startsWith("trackingLast"))),
    updatedAt: new Date().toISOString(),
  };
  for (const key of ["fulfillmentStatus", "status", "statusSource", "statusUpdatedAt", "deliveredAt", "trackingTerminalReason", "trackingTerminalAt"]) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) shipmentPatch[key] = patch[key];
  }
  await Promise.all([
    db.collection("orders").doc(orderId).set(patch, { merge: true }),
    db.collection("shipments").doc(orderId).set(shipmentPatch, { merge: true }),
  ]);
}

async function notifyMilestone(args: {
  orderId: string;
  order: OrderRecord;
  event: DelhiveryTrackingEvent;
  status: OrderStatusEmailStatus;
  amountDue?: number;
}) {
  const customer = args.order.customer && typeof args.order.customer === "object" ? args.order.customer : {};
  const latest = args.event.scans[args.event.scans.length - 1];
  return sendOrderStatusEmail({
    orderId: args.orderId,
    orderNumber: Number(args.order.orderNumber || 0),
    customerName: String(customer.fullName || customer.name || args.order.customerName || "Customer"),
    customerEmail: String(args.order.emailLower || customer.email || "").trim(),
    status: args.status,
    trackingNumber: args.event.awb,
    trackingUrl: buildOrderTrackerUrl(args.event.awb),
    carrier: "Delhivery",
    amountDue: args.amountDue || 0,
    lastScanLocation: displayCarrierLocation(args.event.statusLocation || latest?.ScannedLocation),
    lastScanAt: displayCarrierDateTime(args.event.statusDateTime || latest?.ScanDateTime || latest?.StatusDateTime),
  });
}

async function notifyOrderProcessing(
  orderId: string,
  order: OrderRecord,
  awb: string,
  event: DelhiveryTrackingEvent | undefined,
  counts: JobCounts,
) {
  const previous = String(order.statusEmail_ORDER_PROCESSING?.status || "").toLowerCase();
  if (previous === "sent" || previous === "skipped") return;
  const customer = order.customer && typeof order.customer === "object" ? order.customer : {};
  const latest = event?.scans[event.scans.length - 1];
  const result = await sendOrderStatusEmail({
    orderId,
    orderNumber: Number(order.orderNumber || 0),
    customerName: String(customer.fullName || customer.name || order.customerName || "Customer"),
    customerEmail: String(order.emailLower || customer.email || "").trim(),
    status: "ORDER_PROCESSING",
    trackingNumber: awb,
    trackingUrl: buildOrderTrackerUrl(awb),
    carrier: "Delhivery",
    lastScanLocation: event ? displayCarrierLocation(event.statusLocation || latest?.ScannedLocation) : "",
    lastScanAt: event ? displayCarrierDateTime(event.statusDateTime || latest?.ScanDateTime || latest?.StatusDateTime) : "",
  });
  if (result.sent) {
    counts.emailSent += 1;
    counts.processingEmailsSent += 1;
  } else if (result.skipped) {
    counts.emailSkipped += 1;
  } else {
    counts.emailFailed += 1;
  }
}

async function processOrder(orderId: string, order: OrderRecord, event: DelhiveryTrackingEvent, counts: JobCounts) {
  const now = new Date().toISOString();
  const lifecycle = normalizeDelhiveryLifecycle(event);
  const currentFlag = initialFlag(order);
  const patch: Record<string, unknown> = {
    ...statusData(event),
    trackingLastSyncedAt: now,
    trackingLastSyncError: "",
    updatedAt: now,
  };

  if (currentFlag === -1 || String(order.fulfillmentStatus || order.status || "").toUpperCase() === "CANCELLED") {
    if (currentFlag !== -1) patch.shippingEmailFlag = -1;
    await persistOrderAndShipment(orderId, order, patch);
    return;
  }

  if (lifecycle === "RETURN_TO_ORIGIN") {
    patch.fulfillmentStatus = "RETURN_TO_ORIGIN";
    patch.status = "RETURN_TO_ORIGIN";
    patch.statusSource = "delhivery";
    patch.statusUpdatedAt = event.statusDateTime || now;
    if (event.returnedDate || /^RTO$|RETURNED/.test(event.status.toUpperCase())) {
      patch.trackingTerminalReason = "returned_to_origin";
      patch.trackingTerminalAt = now;
      counts.returned += 1;
    }
    await persistOrderAndShipment(orderId, order, patch);
    return;
  }

  if (lifecycle === "NO_MILESTONE") {
    await notifyOrderProcessing(orderId, order, event.awb, event, counts);
    await persistOrderAndShipment(orderId, order, patch);
    return;
  }

  const nextFlag = FLAG[lifecycle];
  if (nextFlag < currentFlag) {
    // Delhivery can return a stale scan after a newer one. Keep the order's
    // customer-facing lifecycle monotonic and retain only the raw carrier data.
    await persistOrderAndShipment(orderId, order, patch);
    return;
  }
  const statusEmailField = `statusEmail_${lifecycle}`;
  const previousEmailState = String(order[statusEmailField]?.status || "").toLowerCase();
  const shouldNotify = nextFlag > currentFlag || previousEmailState === "failed";
  patch.fulfillmentStatus = lifecycle;
  patch.status = lifecycle;
  patch.statusSource = "delhivery";
  patch.statusUpdatedAt = event.statusDateTime || now;
  if (lifecycle === "DELIVERED") {
    patch.deliveredAt = event.deliveryDate || event.statusDateTime || now;
    patch.trackingTerminalReason = "delivered";
    patch.trackingTerminalAt = now;
  }

  let notification = { sent: false, skipped: true, reason: "milestone_already_notified" } as Awaited<ReturnType<typeof sendOrderStatusEmail>>;
  if (shouldNotify) {
    const payment = getOrderPaymentSummary(order);
    notification = await notifyMilestone({
      orderId,
      order,
      event,
      status: lifecycle,
      amountDue: lifecycle === "OUT_FOR_DELIVERY" ? payment.codBalance : 0,
    });
    if (notification.sent) counts.emailSent += 1;
    else if (notification.skipped) counts.emailSkipped += 1;
    else counts.emailFailed += 1;
  }

  const permanentlySkipped = notification.skipped && notification.reason !== "not_configured";
  const statusEmailRecorded = notification.sent || permanentlySkipped;
  if (statusEmailRecorded) patch.shippingEmailFlag = nextFlag;
  if (lifecycle === "DELIVERED" && statusEmailRecorded) counts.delivered += 1;

  counts.changed += 1;

  // Send one date-keyed reminder only when the parcel is still on its forward
  // journey and Delhivery currently estimates arrival is tomorrow.
  const today = localDateKey();
  const etaDay = carrierDay(event.expectedDeliveryDate);
  const etaKey = etaDay.replace(/-/g, "");
  const etaEmailField = etaKey ? `statusEmail_DELIVERY_TOMORROW_${etaKey}` : "";
  const etaAlreadySent = etaEmailField && order[etaEmailField]?.status === "sent";
  if (lifecycle === "IN_TRANSIT" && currentFlag >= 1 && etaDay === addDays(today, 1) && !etaAlreadySent) {
    const customer = order.customer && typeof order.customer === "object" ? order.customer : {};
    const latest = event.scans[event.scans.length - 1];
    const etaResult = await sendOrderStatusEmail({
      orderId,
      orderNumber: Number(order.orderNumber || 0),
      customerName: String(customer.fullName || customer.name || order.customerName || "Customer"),
      customerEmail: String(order.emailLower || customer.email || "").trim(),
      status: "DELIVERY_TOMORROW",
      trackingNumber: event.awb,
      trackingUrl: buildOrderTrackerUrl(event.awb),
      carrier: "Delhivery",
      lastScanLocation: displayCarrierLocation(event.statusLocation || latest?.ScannedLocation),
      lastScanAt: displayCarrierDateTime(event.statusDateTime || latest?.ScanDateTime || latest?.StatusDateTime),
      expectedDeliveryDate: displayCarrierDate(event.expectedDeliveryDate),
      notificationKey: etaKey,
    });
    if (etaResult.sent) {
      counts.etaEmailsSent += 1;
      patch[`statusEmail_DELIVERY_TOMORROW_${etaKey}`] = { status: "sent", sentAt: now };
    } else if (!etaResult.skipped) {
      counts.emailFailed += 1;
    }
  }
  if (event.returnedDate) patch.trackingTerminalReason = "returned_to_origin";
  await persistOrderAndShipment(orderId, order, patch);
}

/** Reconciles every non-terminal AWB-backed order in bounded carrier batches. */
export async function runDelhiveryTrackingJob() {
  const db = getFirebaseDb();
  const counts: JobCounts = {
    scanned: 0,
    changed: 0,
    delivered: 0,
    returned: 0,
    skippedNoAwb: 0,
    missingAtCarrier: 0,
    missingAwbs: [],
    lookupErrors: 0,
    lookupErrorDetails: [],
    emailSent: 0,
    emailSkipped: 0,
    emailFailed: 0,
    etaEmailsSent: 0,
    processingEmailsSent: 0,
  };
  const work: Array<{ awb: string; orderId: string; order: OrderRecord }> = [];
  let cursor: FirebaseFirestore.QueryDocumentSnapshot | undefined;

  while (true) {
    let query = db.collection("orders").where("awb", ">", "").orderBy("awb", "asc").limit(PAGE_SIZE);
    if (cursor) query = query.startAfter(cursor) as typeof query;
    const page = await query.get();
    if (page.empty) break;
    for (const doc of page.docs) {
      const order = doc.data() as OrderRecord;
      const flag = initialFlag(order);
      const fulfillment = String(order.fulfillmentStatus || order.status || "").toUpperCase();
      if (typeof order.shippingEmailFlag !== "number") {
        await doc.ref.set({ shippingEmailFlag: flag }, { merge: true });
      }
      if (flag === 4 || flag === -1 || fulfillment === "CANCELLED") {
        continue;
      }
      if (order.trackingTerminalReason === "returned_to_origin") continue;
      const waybills = orderWaybills(order);
      if (!waybills.length) {
        counts.skippedNoAwb += 1;
        continue;
      }
      counts.scanned += 1;
      for (const awb of waybills) work.push({ awb, orderId: doc.id, order });
    }
    cursor = page.docs[page.docs.length - 1];
    if (page.size < PAGE_SIZE) break;
  }

  // Keep every parcel in the carrier lookup, then process every parcel's latest
  // state. For multi-AWB orders the most advanced state wins; delivery is only
  // terminal when all attached AWBs are delivered.
  const uniqueAwbs = [...new Set(work.map((item) => item.awb))];
  const fetched = new Map<string, DelhiveryTrackingEvent>();
  for (let start = 0; start < uniqueAwbs.length; start += AWBS_PER_REQUEST * MAX_PARALLEL_REQUESTS) {
    const slice = uniqueAwbs.slice(start, start + AWBS_PER_REQUEST * MAX_PARALLEL_REQUESTS);
    const groupList = Array.from({ length: Math.ceil(slice.length / AWBS_PER_REQUEST) }, (_, index) => slice.slice(index * AWBS_PER_REQUEST, (index + 1) * AWBS_PER_REQUEST));
    const results = await Promise.allSettled(groupList.map((group) => fetchDelhiveryTrackingEvents(group)));
    results.forEach((result) => {
      if (result.status === "fulfilled") for (const [awb, event] of result.value) fetched.set(awb, event);
      else {
        counts.lookupErrors += 1;
        counts.lookupErrorDetails.push(String(result.reason instanceof Error ? result.reason.message : result.reason).slice(0, 300));
      }
    });
  }

  const byOrder = new Map<string, Array<{ order: OrderRecord; event: DelhiveryTrackingEvent }>>();
  const missingOrders = new Set<string>();
  for (const item of work) {
    const event = fetched.get(item.awb);
    if (!event) {
      counts.missingAtCarrier += 1;
      counts.missingAwbs.push(item.awb);
      missingOrders.add(item.orderId);
      continue;
    }
    const list = byOrder.get(item.orderId) || [];
    list.push({ order: item.order, event });
    byOrder.set(item.orderId, list);
  }
  for (const [orderId, entries] of byOrder) {
    // A partial carrier response must never let one delivered parcel mark a
    // multi-parcel order delivered while another AWB is unknown.
    if (missingOrders.has(orderId)) continue;
    const delivered = entries.filter(({ event }) => normalizeDelhiveryLifecycle(event) === "DELIVERED");
    const forward = entries.filter(({ event }) => ["IN_TRANSIT", "OUT_FOR_DELIVERY"].includes(normalizeDelhiveryLifecycle(event)));
    const selected = delivered.length === entries.length
      ? delivered[0]
      : forward.sort((a, b) => FLAG[normalizeDelhiveryLifecycle(b.event) as keyof typeof FLAG] - FLAG[normalizeDelhiveryLifecycle(a.event) as keyof typeof FLAG])[0]
        || entries.find(({ event }) => normalizeDelhiveryLifecycle(event) !== "DELIVERED")
        || entries[0];
    await processOrder(orderId, entries[0].order, selected.event, counts);
  }
  for (const item of work) {
    if (!missingOrders.has(item.orderId)) continue;
    await notifyOrderProcessing(item.orderId, item.order, item.awb, undefined, counts);
  }

  counts.missingAwbs = [...new Set(counts.missingAwbs)];
  counts.lookupErrorDetails = [...new Set(counts.lookupErrorDetails)];
  return { ...counts, completedAt: new Date().toISOString(), localDate: localDateKey() };
}
