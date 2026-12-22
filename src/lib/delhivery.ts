import "server-only";

type DelhiveryScan = {
  Scan?: string;
  ScanType?: string;
  StatusCode?: string;
  ScanDateTime?: string;
  StatusDateTime?: string;
  ScannedLocation?: string;
  Instructions?: string;
};

type DelhiveryShipment = {
  AWB?: string;
  Status?: {
    Status?: string;
    StatusType?: string;
    StatusCode?: string;
    StatusLocation?: string;
    StatusDateTime?: string;
    Instructions?: string;
  };
  Scans?: Array<{ ScanDetail?: DelhiveryScan }>;
  Scan?: Array<{ ScanDetail?: DelhiveryScan }>;
  ExpectedDeliveryDate?: string | null;
  PromisedDeliveryDate?: string | null;
  ExpectedReturnDate?: string | null;
  ReturnPromisedDeliveryDate?: string | null;
  DeliveryDate?: string | null;
  RTOStartedDate?: string | null;
  ReturnedDate?: string | null;
  CODAmount?: number | string | null;
};

type DelhiveryTrackingPayload = {
  ShipmentData?: Array<{ Shipment?: DelhiveryShipment }>;
  Error?: string;
  error?: string;
};

export type DelhiveryTrackingEvent = {
  awb: string;
  status: string;
  statusType: string;
  statusCode: string;
  statusLocation: string;
  statusDateTime: string;
  instructions: string;
  expectedDeliveryDate: string;
  promisedDeliveryDate: string;
  expectedReturnDate: string;
  returnPromisedDeliveryDate: string;
  deliveryDate: string;
  rtoStartedDate: string;
  returnedDate: string;
  codAmount: number;
  scans: DelhiveryScan[];
};

const MAX_WAYBILLS_PER_REQUEST = 30;

function clean(value: unknown): string {
  return String(value ?? "").trim();
}

function trackingUrl(waybills: string[]): URL {
  const url = new URL("https://track.delhivery.com/api/v1/packages/json/");
  url.searchParams.set("waybill", waybills.join(","));
  return url;
}

function mapShipment(shipment: DelhiveryShipment): DelhiveryTrackingEvent | null {
  const awb = clean(shipment.AWB);
  if (!awb) return null;
  const current = shipment.Status || {};
  const scans = (Array.isArray(shipment.Scans) ? shipment.Scans : Array.isArray(shipment.Scan) ? shipment.Scan : [])
    .map((item) => item?.ScanDetail || {})
    .filter((scan) => Boolean(clean(scan.Scan || scan.Instructions || scan.StatusCode)));
  return {
    awb,
    status: clean(current.Status),
    statusType: clean(current.StatusType).toUpperCase(),
    statusCode: clean(current.StatusCode),
    statusLocation: clean(current.StatusLocation),
    statusDateTime: clean(current.StatusDateTime),
    instructions: clean(current.Instructions),
    expectedDeliveryDate: clean(shipment.ExpectedDeliveryDate),
    promisedDeliveryDate: clean(shipment.PromisedDeliveryDate),
    expectedReturnDate: clean(shipment.ExpectedReturnDate),
    returnPromisedDeliveryDate: clean(shipment.ReturnPromisedDeliveryDate),
    deliveryDate: clean(shipment.DeliveryDate),
    rtoStartedDate: clean(shipment.RTOStartedDate),
    returnedDate: clean(shipment.ReturnedDate),
    codAmount: Number(shipment.CODAmount || 0) || 0,
    scans,
  };
}

/** Pulls one or more live Delhivery shipments, preserving the status and scan details. */
export async function fetchDelhiveryTrackingEvents(waybills: string[]): Promise<Map<string, DelhiveryTrackingEvent>> {
  const token = clean(process.env.DELHIVERY_API_TOKEN);
  if (!token) throw new Error("Delhivery tracking is not configured (DELHIVERY_API_TOKEN is missing).");

  const unique = [...new Set(waybills.map(clean).filter(Boolean))];
  if (!unique.length) return new Map();
  if (unique.length > MAX_WAYBILLS_PER_REQUEST) {
    throw new Error(`Delhivery tracking accepts up to ${MAX_WAYBILLS_PER_REQUEST} AWBs per request.`);
  }

  const response = await fetch(trackingUrl(unique), {
    cache: "no-store",
    headers: {
      Accept: "application/json,text/plain,*/*",
      "User-Agent": "SucculentSphere/1.0 (+https://succulentsphere.com)",
      Authorization: `Token ${token}`,
    },
    signal: AbortSignal.timeout(15000),
  });
  const raw = await response.text();
  if (!response.ok) throw new Error(`Delhivery tracking returned HTTP ${response.status}.`);

  let payload: DelhiveryTrackingPayload;
  try {
    payload = raw ? (JSON.parse(raw) as DelhiveryTrackingPayload) : {};
  } catch {
    throw new Error("Delhivery tracking returned an unreadable response.");
  }
  if (payload.Error || payload.error) throw new Error(clean(payload.Error || payload.error));
  const events = new Map<string, DelhiveryTrackingEvent>();
  for (const item of payload.ShipmentData || []) {
    const event = item.Shipment ? mapShipment(item.Shipment) : null;
    if (event) events.set(event.awb, event);
  }
  return events;
}

function normalizeStatus(value: string): string {
  return clean(value).toUpperCase().replace(/\s+/g, "_");
}

/**
 * Maps a live Delhivery scan into the public store lifecycle. RT is a return
 * journey even when its display status says "In Transit" and must never become
 * a forward-delivery email.
 */
export function normalizeDelhiveryLifecycle(event: DelhiveryTrackingEvent):
  | "IN_TRANSIT"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "RETURN_TO_ORIGIN"
  | "NO_MILESTONE" {
  const status = normalizeStatus(event.status);
  const type = clean(event.statusType).toUpperCase();
  if (type === "RT" || event.rtoStartedDate || status === "RTO" || status.includes("RETURNED")) {
    return "RETURN_TO_ORIGIN";
  }
  if (type === "DL" && status === "DELIVERED") return "DELIVERED";
  if (status === "DELIVERED" && type !== "RT") return "DELIVERED";
  const latest = event.scans[event.scans.length - 1];
  const scan = normalizeStatus(latest?.Scan || "");
  const instruction = normalizeStatus(latest?.Instructions || event.instructions);
  if (
    status === "DISPATCHED" && /OUT_FOR_DELIVERY|DELIVERY/.test(instruction) ||
    scan === "DISPATCHED" && /OUT_FOR_DELIVERY|DELIVERY/.test(instruction) ||
    status.includes("OUT_FOR_DELIVERY") || scan.includes("OUT_FOR_DELIVERY")
  ) return "OUT_FOR_DELIVERY";
  if (type === "UD" && (status === "IN_TRANSIT" || status === "PENDING" || status === "DISPATCHED")) {
    return status === "DISPATCHED" ? "OUT_FOR_DELIVERY" : status === "IN_TRANSIT" ? "IN_TRANSIT" : "NO_MILESTONE";
  }
  if (status === "IN_TRANSIT" || scan === "IN_TRANSIT") return "IN_TRANSIT";
  return "NO_MILESTONE";
}

/** Compatibility helper for existing customer tracking lookups. */
export async function fetchDelhiveryTrackingEvent(input: {
  trackingNumber: string;
  company?: string;
}): Promise<string | null> {
  const trackingNumber = clean(input.trackingNumber);
  const company = clean(input.company).toLowerCase();
  if (!trackingNumber || (company && !company.includes("delhivery"))) return null;
  try {
    const event = (await fetchDelhiveryTrackingEvents([trackingNumber])).get(trackingNumber);
    if (!event) return null;
    const lifecycle = normalizeDelhiveryLifecycle(event);
    return lifecycle === "NO_MILESTONE" || lifecycle === "RETURN_TO_ORIGIN" ? event.status || null : lifecycle;
  } catch {
    // Public tracking views should stay available if Delhivery is temporarily unreachable.
    return null;
  }
}
