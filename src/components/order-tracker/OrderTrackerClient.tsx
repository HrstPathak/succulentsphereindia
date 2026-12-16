"use client";

import { useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  BadgeCheck,
  Box,
  CalendarDays,
  Check,
  CircleHelp,
  Clock3,
  CreditCard,
  Leaf,
  Loader2,
  LockKeyhole,
  MapPin,
  PackageCheck,
  RefreshCw,
  Search,
  ShieldCheck,
  Sprout,
  Truck,
} from "lucide-react";
import { SHIPPING_STEP_TITLES, resolveShippingPresentation } from "@/lib/shippingProgress";
import OrderLineItemsClient from "@/components/auth/OrderLineItemsClient";

type MoneyValue = { amount: string; currencyCode: string };
type ShippingAddress = {
  fullName: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  phone: string;
};

type TrackResponse = {
  orderNumber: string;
  orderDate: string;
  trackerStatus: string;
  trackerCaption: string;
  financialStatus: string;
  paymentStatus: string;
  paymentMode: string;
  paymentReceived: number;
  codDepositAmount: number;
  codBalance: number;
  codFee: number;
  subtotal?: MoneyValue;
  shipping?: MoneyValue;
  discount: number;
  total?: MoneyValue;
  shippingAddress?: ShippingAddress;
  tags?: string[];
  fulfillmentOrderStatuses?: string[];
  fulfillmentEvents?: string[];
  lineItems: Array<{
    id: string;
    title: string;
    quantity: number;
    productHandle: string;
    image: string;
    imageAlt?: string;
    customAttributes?: { key: string; value: string }[];
    originalTotalPrice?: MoneyValue;
    discountedTotalPrice?: MoneyValue;
    price: MoneyValue;
  }>;
  trackingNumber: string;
  shippingCarrier: string;
  trackingUrl: string;
  currentStep: number;
};

type TrackOrderApiSuccess = {
  order?: {
    name?: string;
    processedAt?: string;
    fulfillmentStatus?: string;
    financialStatus?: string;
    paymentStatus?: string;
    paymentMode?: string;
    paymentReceived?: number;
    codDepositAmount?: number;
    codBalance?: number;
    codFee?: number;
    subtotal?: MoneyValue;
    shipping?: MoneyValue;
    discount?: number;
    total?: MoneyValue;
    shippingAddress?: ShippingAddress;
    tracking?: Array<{ number?: string; url?: string; company?: string }>;
    tags?: string[];
    fulfillmentOrderStatuses?: string[];
    fulfillmentEvents?: string[];
    lineItems?: TrackResponse["lineItems"];
  };
};

type TrackOrderApiError = { error?: string | { code?: string; message?: string } };
type AwbTrackResponse = { awb?: string; status?: string | null; error?: string };

const STEPS = [
  { title: SHIPPING_STEP_TITLES[0], Icon: BadgeCheck },
  { title: SHIPPING_STEP_TITLES[1], Icon: Box },
  { title: SHIPPING_STEP_TITLES[2], Icon: Truck },
  { title: SHIPPING_STEP_TITLES[3], Icon: PackageCheck },
  { title: SHIPPING_STEP_TITLES[4], Icon: Leaf },
] as const;

function formatOrderDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return date.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "long",
    year: "numeric",
  });
}

function formatMoney(value?: MoneyValue) {
  const amount = Number(value?.amount);
  if (!Number.isFinite(amount)) return "—";
  const currency = value?.currencyCode || "INR";
  try {
    return new Intl.NumberFormat("en-IN", {
      style: "currency",
      currency,
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

function formatPlainAmount(value: number, currencyCode = "INR") {
  if (!Number.isFinite(value)) return "—";
  return formatMoney({ amount: String(value), currencyCode });
}

function carrierStatusCopy(value: string) {
  const normalized = value.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if (normalized.includes("MANIFEST") || normalized.includes("NOT_PICKED")) {
    return {
      title: "Manifested",
      description: "The shipment is registered with Delhivery. A pickup scan has not been recorded yet.",
    };
  }
  if (normalized.includes("OUT_FOR_DELIVERY") || normalized.includes("DISPATCHED")) {
    return {
      title: "Out for delivery",
      description: "Delhivery has dispatched the shipment for delivery to your address.",
    };
  }
  if (normalized.includes("DELIVERED")) {
    return {
      title: "Delivered",
      description: "Delhivery reports that this shipment has been delivered.",
    };
  }
  if (normalized.includes("IN_TRANSIT") || normalized.includes("PICKED_UP") || normalized.includes("ON_THE_WAY")) {
    return {
      title: "In transit",
      description: "Delhivery has scanned the shipment in its network.",
    };
  }
  if (normalized === "PENDING") {
    return {
      title: "At destination hub",
      description: "The shipment has reached a destination facility and is awaiting dispatch.",
    };
  }
  return {
    title: value.replace(/[_-]/g, " "),
    description: "This is the latest shipment status returned by Delhivery.",
  };
}

function paymentLabel(result: TrackResponse) {
  const mode = String(result.paymentMode || "").toLowerCase();
  const status = String(result.financialStatus || "").toUpperCase();
  if (mode === "admin_test") return "Test order";
  if (mode.includes("cod")) {
    if (result.codBalance > 0) return "Cash on delivery";
    if (result.paymentReceived > 0) return "Paid";
    return "COD payment";
  }
  if (["PAID", "CAPTURED", "SUCCESS"].includes(status) || ["paid", "captured", "success"].includes(result.paymentStatus.toLowerCase())) return "Paid in full";
  if (status === "PENDING" || !status) return "Payment pending";
  return result.paymentStatus || result.financialStatus || "Payment pending";
}

export default function OrderTrackerClient({ initialAwb = "" }: { initialAwb?: string }) {
  const [orderNumber, setOrderNumber] = useState("");
  const [email, setEmail] = useState("");
  const [fieldErrors, setFieldErrors] = useState<{ orderNumber?: string; email?: string }>({});
  const [serverError, setServerError] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<TrackResponse | null>(null);
  const [awbStatus, setAwbStatus] = useState("");
  const [awbError, setAwbError] = useState("");
  const [awbLoading, setAwbLoading] = useState(false);
  const [awbRefreshKey, setAwbRefreshKey] = useState(0);

  useEffect(() => {
    if (!initialAwb) return;

    let active = true;
    setAwbLoading(true);
    setAwbError("");
    setAwbStatus("");

    fetch("/api/track-awb", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ awb: initialAwb }),
      cache: "no-store",
    })
      .then(async (response) => {
        const payload = (await response.json()) as AwbTrackResponse;
        if (!response.ok) throw new Error(payload.error || "Unable to load tracking.");
        if (active) setAwbStatus(String(payload.status || "").trim());
      })
      .catch((error) => {
        if (active) setAwbError(String(error?.message || "Unable to load tracking."));
      })
      .finally(() => {
        if (active) setAwbLoading(false);
      });

    return () => {
      active = false;
    };
  }, [initialAwb, awbRefreshKey]);

  const safeStep = useMemo(() => {
    if (!result) return -1;
    return Math.max(0, Math.min(STEPS.length - 1, Number(result.currentStep) || 0));
  }, [result]);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();

    const nextErrors: { orderNumber?: string; email?: string } = {};
    if (!orderNumber.trim()) nextErrors.orderNumber = "Please enter your order number.";
    if (!email.trim()) {
      nextErrors.email = "Please enter your email address.";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      nextErrors.email = "Please enter a valid email address.";
    }
    setFieldErrors(nextErrors);
    setServerError("");
    if (Object.keys(nextErrors).length > 0) return;

    setLoading(true);
    setResult(null);

    try {
      const response = await fetch("/api/track-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          orderNumber: orderNumber.trim(),
          email: email.trim().toLowerCase(),
        }),
      });
      const payload = (await response.json()) as TrackOrderApiSuccess & TrackOrderApiError;

      if (!response.ok) {
        const message =
          typeof payload?.error === "string"
            ? payload.error
            : String(payload?.error?.message || "").trim();
        setServerError(message || "We couldn't find your order. Please check your details and try again.");
        return;
      }

      const order = payload?.order;
      if (!order?.name) {
        setServerError("We couldn't load those order details. Please try again.");
        return;
      }

      const firstTracking = Array.isArray(order.tracking) ? order.tracking[0] : undefined;
      const shippingPresentation = resolveShippingPresentation({
        fulfillmentStatus: order.fulfillmentStatus,
        fulfillmentOrderStatuses: order.fulfillmentOrderStatuses,
        tags: order.tags,
        hasTracking: Boolean(String(firstTracking?.number || "").trim()),
        fulfillmentEvents: order.fulfillmentEvents,
      });

      setResult({
        orderNumber: String(order.name || orderNumber.trim()),
        orderDate: String(order.processedAt || ""),
        trackerStatus: shippingPresentation.label,
        trackerCaption: shippingPresentation.trackerCaption,
        financialStatus: String(order.financialStatus || "PENDING"),
        paymentStatus: String(order.paymentStatus || ""),
        paymentMode: String(order.paymentMode || ""),
        paymentReceived: Number(order.paymentReceived || 0),
        codDepositAmount: Number(order.codDepositAmount || 0),
        codBalance: Number(order.codBalance || 0),
        codFee: Number(order.codFee || 0),
        subtotal: order.subtotal,
        shipping: order.shipping,
        discount: Number(order.discount || 0),
        total: order.total,
        shippingAddress: order.shippingAddress,
        tags: order.tags || [],
        fulfillmentOrderStatuses: order.fulfillmentOrderStatuses || [],
        fulfillmentEvents: order.fulfillmentEvents || [],
        lineItems: Array.isArray(order.lineItems) ? order.lineItems : [],
        trackingNumber: String(firstTracking?.number || ""),
        shippingCarrier: String(firstTracking?.company || ""),
        trackingUrl: String(firstTracking?.url || ""),
        currentStep: shippingPresentation.step,
      });
    } catch {
      setServerError("We couldn't find your order. Please check your details and try again.");
    } finally {
      setLoading(false);
    }
  }

  const awbPresentation = awbStatus ? carrierStatusCopy(awbStatus) : null;

  return (
    <section
      className="relative min-h-screen overflow-x-clip bg-[var(--color-bg)] px-4 pb-20"
      style={{ paddingTop: "calc(var(--ss-header-offset, 64px) + 24px)" }}
    >
      <div className="pointer-events-none absolute -left-28 top-28 h-80 w-80 rounded-full bg-[#dbe8d7]/55 blur-3xl dark:bg-[#1d3a2c]/40" />
      <div className="pointer-events-none absolute -right-24 top-56 h-96 w-96 rounded-full bg-[#f0dac3]/45 blur-3xl dark:bg-[#173144]/45" />

      <div className="relative mx-auto max-w-6xl">
        <header className="relative mb-7 overflow-hidden rounded-[2rem] border border-white/70 bg-[linear-gradient(125deg,#f3f5ee_0%,#f5eee7_52%,#e8eee5_100%)] px-6 py-10 shadow-[0_28px_80px_-54px_rgba(42,66,52,0.75)] sm:px-10 sm:py-12 lg:px-14">
          <div className="absolute -right-8 -top-14 h-56 w-56 rounded-full border border-[#496253]/10" />
          <div className="absolute -right-1 -top-7 h-44 w-44 rounded-full border border-[#496253]/10" />
          <div className="relative max-w-3xl">
            <div className="mb-5 inline-flex items-center gap-2 rounded-full border border-[#46604f]/15 bg-white/70 px-3 py-1.5 text-[11px] font-bold uppercase tracking-[0.17em] text-[#48604f] shadow-sm">
              <Sprout size={14} /> Succulent Sphere · Order care
            </div>
            <h1 className="font-playfair text-4xl leading-tight text-[#202d25] sm:text-5xl lg:text-[3.5rem]">
              Your order, <span className="text-[#55745f]">in good hands.</span>
            </h1>
            <p className="mt-4 max-w-2xl text-sm leading-6 text-[#657168] sm:text-base">
              See the latest carrier scan, then verify your order to view the items, payment and delivery details saved for it.
            </p>
          </div>
          <div className="relative mt-8 flex flex-wrap gap-x-6 gap-y-3 border-t border-[#496253]/10 pt-5 text-xs font-medium text-[#58685d] sm:mt-9">
            <span className="inline-flex items-center gap-2"><Truck size={15} /> Carrier updates</span>
            <span className="inline-flex items-center gap-2"><ShieldCheck size={15} /> Private order lookup</span>
            <span className="inline-flex items-center gap-2"><Leaf size={15} /> Plant-safe delivery</span>
          </div>
        </header>

        <div className={`grid items-stretch gap-6 ${initialAwb ? "lg:grid-cols-[1.03fr_.97fr]" : "lg:grid-cols-[1fr_.82fr]"}`}>
          {initialAwb ? (
            <section className="relative overflow-hidden rounded-[1.75rem] border border-[#dce4db] bg-white/85 p-6 shadow-[0_24px_70px_-50px_rgba(36,58,44,0.65)] backdrop-blur-xl sm:p-8">
              <div className="absolute -right-12 -top-12 h-40 w-40 rounded-full bg-[#e8efe8]/70 blur-2xl" />
              <div className="relative">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <p className="inline-flex items-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em] text-[#758177]">
                      <Truck size={14} /> Delhivery shipment
                    </p>
                    <h2 className="mt-3 font-playfair text-2xl text-[#25352b] sm:text-3xl">Latest carrier scan</h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setAwbRefreshKey((key) => key + 1)}
                    disabled={awbLoading}
                    className="inline-flex items-center gap-2 rounded-xl border border-[#cbd7cc] bg-white px-4 py-2.5 text-sm font-semibold text-[#385443] shadow-sm transition hover:border-[#93aa98] hover:bg-[#f8faf7] disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {awbLoading ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
                    {awbLoading ? "Refreshing" : "Refresh status"}
                  </button>
                </div>

                <div className="mt-6 rounded-2xl border border-[#e5ebe4] bg-[linear-gradient(135deg,#f8faf7,#f2f5ef)] p-5 sm:p-6">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs font-bold uppercase tracking-[0.14em] text-[#78857b]">Air waybill number</span>
                    <span className="rounded-full bg-white px-3 py-1 text-[11px] font-semibold text-[#748078] shadow-sm">Carrier-reported</span>
                  </div>
                  <p className="mt-2 break-all font-mono text-xl font-bold tracking-wide text-[#25352b]">{initialAwb}</p>
                  <div className="mt-5 flex items-start gap-3 border-t border-[#dfe7de] pt-5">
                    <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${awbError ? "bg-red-50 text-red-600" : "bg-[#e1eee3] text-[#3c6a49]"}`}>
                      {awbLoading ? <Loader2 size={17} className="animate-spin" /> : awbError ? <CircleHelp size={17} /> : <Truck size={17} />}
                    </span>
                    <div className="min-w-0">
                      <p className="text-[11px] font-bold uppercase tracking-[0.13em] text-[#7d897f]">Delhivery status</p>
                      <p className="mt-1 text-lg font-semibold text-[#26382d]">
                        {awbLoading ? "Checking for a new scan…" : awbError ? "Status temporarily unavailable" : awbPresentation?.title || "No scan reported yet"}
                      </p>
                      <p className="mt-1.5 max-w-lg text-sm leading-6 text-[#68756b]">
                        {awbLoading
                          ? "We’re checking Delhivery for the latest update."
                          : awbError
                            ? awbError
                            : awbPresentation?.description || "Delhivery has not returned a scan for this AWB yet. Check again after the first carrier scan."}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="mt-5 flex items-start gap-3 rounded-xl border border-[#e9e7db] bg-[#fbfaf5] px-4 py-3.5 text-xs leading-5 text-[#747468]">
                  <Clock3 size={15} className="mt-0.5 shrink-0 text-[#8b8b73]" />
                  Carrier scans can appear after a pickup or facility scan. This panel shows the latest status returned by Delhivery; it does not estimate a delivery date.
                </div>
              </div>
            </section>
          ) : (
            <section className="rounded-[1.75rem] border border-[#dce4db] bg-white/80 p-6 shadow-[0_24px_70px_-50px_rgba(36,58,44,0.65)] sm:p-8">
              <div className="flex h-full flex-col justify-between">
                <div>
                  <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#e7f0e7] text-[#45624c]"><Search size={20} /></span>
                  <h2 className="mt-5 font-playfair text-2xl text-[#25352b]">Find your order</h2>
                  <p className="mt-2 max-w-md text-sm leading-6 text-[#68756b]">Enter the order number and the email used at checkout. We match both before showing your order details.</p>
                </div>
                <div className="mt-8 grid gap-3 sm:grid-cols-3 lg:grid-cols-1 xl:grid-cols-3">
                  {["Confirm your order", "See carrier progress", "Review what you ordered"].map((item, index) => (
                    <div key={item} className="flex items-center gap-2.5 rounded-xl bg-[#f6f8f4] px-3 py-3 text-xs font-semibold text-[#59695d]">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white text-[#507158] shadow-sm"><Check size={13} /></span>
                      {item}
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          <section className="rounded-[1.75rem] border border-[#dce4db] bg-white/90 p-6 shadow-[0_24px_70px_-50px_rgba(36,58,44,0.65)] backdrop-blur-xl sm:p-8">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#e7f0e7] text-[#45624c]"><LockKeyhole size={18} /></span>
              <div>
                <p className="text-[11px] font-bold uppercase tracking-[0.15em] text-[#78857b]">Private order lookup</p>
                <h2 className="mt-1 font-playfair text-2xl text-[#25352b]">See your full order</h2>
              </div>
            </div>
            <p className="mt-3 text-sm leading-6 text-[#68756b]">
              AWB links show carrier scans only. Verify your order below to see its products, payment summary and delivery address.
            </p>

            <form onSubmit={onSubmit} className="mt-6 space-y-4">
              <div>
                <label htmlFor="order-number" className="mb-1.5 block text-sm font-semibold text-[#334439]">Order number</label>
                <input
                  id="order-number"
                  type="text"
                  value={orderNumber}
                  onChange={(event) => {
                    setOrderNumber(event.target.value);
                    if (fieldErrors.orderNumber) setFieldErrors((previous) => ({ ...previous, orderNumber: undefined }));
                  }}
                  className="w-full rounded-xl border border-[#d7dfd6] bg-[#fbfcfa] px-4 py-3.5 text-sm text-[#26372c] outline-none transition placeholder:text-[#a0aaa1] focus:border-[#77917b] focus:ring-4 focus:ring-[#dfe9df]/70"
                  placeholder="e.g. 1001"
                  autoComplete="off"
                />
                {fieldErrors.orderNumber && <p className="mt-1.5 text-xs text-red-700">{fieldErrors.orderNumber}</p>}
              </div>

              <div>
                <label htmlFor="order-email" className="mb-1.5 block text-sm font-semibold text-[#334439]">Checkout email address</label>
                <input
                  id="order-email"
                  type="email"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (fieldErrors.email) setFieldErrors((previous) => ({ ...previous, email: undefined }));
                  }}
                  className="w-full rounded-xl border border-[#d7dfd6] bg-[#fbfcfa] px-4 py-3.5 text-sm text-[#26372c] outline-none transition placeholder:text-[#a0aaa1] focus:border-[#77917b] focus:ring-4 focus:ring-[#dfe9df]/70"
                  placeholder="you@example.com"
                  autoComplete="email"
                />
                {fieldErrors.email && <p className="mt-1.5 text-xs text-red-700">{fieldErrors.email}</p>}
              </div>

              <button
                type="submit"
                disabled={loading}
                className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#345246] px-5 py-3.5 text-sm font-bold text-white shadow-[0_12px_25px_-15px_rgba(44,75,57,0.9)] transition hover:bg-[#263f34] disabled:cursor-not-allowed disabled:opacity-70"
              >
                {loading ? <><Loader2 size={16} className="animate-spin" /> Finding your order…</> : <>Show order details <ArrowUpRight size={16} /></>}
              </button>
            </form>
          </section>
        </div>

        {serverError && (
          <div role="alert" className="mx-auto mt-6 max-w-4xl rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800">
            {serverError}
          </div>
        )}

        {result && <OrderDetails result={result} currentStep={safeStep} paymentText={paymentLabel(result)} />}
      </div>
    </section>
  );
}

function OrderDetails({ result, currentStep, paymentText }: { result: TrackResponse; currentStep: number; paymentText: string }) {
  const cancelled = /cancel/i.test(result.trackerStatus);
  const statusTone = cancelled
    ? "bg-red-50 text-red-700 ring-red-200"
    : result.trackerStatus === "Delivered"
      ? "bg-emerald-50 text-emerald-800 ring-emerald-200"
      : "bg-[#edf4ed] text-[#45634b] ring-[#d6e4d6]";
  const currency = result.total?.currencyCode || result.subtotal?.currencyCode || "INR";
  const address = result.shippingAddress;
  const addressLines = [address?.address, [address?.city, address?.state].filter(Boolean).join(", "), address?.pincode]
    .map((value) => String(value || "").trim())
    .filter(Boolean);

  return (
    <section className="fade-in mt-7 overflow-hidden rounded-[1.75rem] border border-[#dce4db] bg-white/90 shadow-[0_28px_80px_-55px_rgba(36,58,44,0.7)] backdrop-blur-xl" aria-live="polite">
      <div className="bg-[linear-gradient(120deg,#f0f5ee,#faf7f0)] px-6 py-6 sm:px-8 sm:py-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.15em] text-[#78857b]">Your order summary</p>
            <h2 className="mt-1 font-playfair text-3xl text-[#25352b]">Order {result.orderNumber}</h2>
            <p className="mt-2 inline-flex items-center gap-2 text-sm text-[#68756b]"><CalendarDays size={15} /> Placed {formatOrderDate(result.orderDate)}</p>
          </div>
          <span className={`inline-flex items-center gap-2 rounded-full px-3.5 py-2 text-sm font-bold ring-1 ${statusTone}`}>
            {cancelled ? <CircleHelp size={16} /> : <BadgeCheck size={16} />}
            {result.trackerStatus}
          </span>
        </div>

        {!cancelled && (
          <div className="mt-8 grid grid-cols-5 gap-1 sm:gap-3">
            {STEPS.map((step, index) => {
              const complete = index <= currentStep;
              const active = index === currentStep;
              const Icon = step.Icon;
              return (
                <div className="relative text-center" key={step.title}>
                  {index < STEPS.length - 1 && <span className={`absolute left-[58%] top-4 h-0.5 w-[84%] sm:top-5 ${index < currentStep ? "bg-[#52745b]" : "bg-[#dfe6de]"}`} />}
                  <span className={`relative mx-auto flex h-8 w-8 items-center justify-center rounded-full ring-4 ring-[#f4f6f0] sm:h-10 sm:w-10 ${complete ? "bg-[#345246] text-white" : "bg-white text-[#879287] ring-1 ring-[#dce4db]"} ${active ? "shadow-[0_0_0_3px_rgba(78,117,84,.18)]" : ""}`}>
                    <Icon size={16} />
                  </span>
                  <span className={`mx-auto mt-2 block max-w-24 text-[9px] leading-4 sm:text-[11px] ${active ? "font-bold text-[#345246]" : "font-medium text-[#7a867d]"}`}>{step.title}</span>
                </div>
              );
            })}
          </div>
        )}
        <p className="mt-5 text-sm leading-6 text-[#647168]">{result.trackerCaption}</p>
      </div>

      <div className="grid gap-5 p-5 sm:p-7 lg:grid-cols-[1.12fr_.88fr]">
        <div className="space-y-5">
          <section className="rounded-2xl border border-[#e4eae2] bg-white p-5">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#edf3ec] text-[#49664f]"><Truck size={17} /></span>
              <div>
                <h3 className="font-semibold text-[#2b3b30]">Shipment</h3>
                <p className="text-xs text-[#78847a]">Carrier and tracking reference saved for this order</p>
              </div>
            </div>
            {result.trackingNumber ? (
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <DetailTile label="Carrier" value={result.shippingCarrier || "Carrier not specified"} />
                <DetailTile label="AWB / tracking number" value={result.trackingNumber} mono />
              </div>
            ) : (
              <p className="mt-4 rounded-xl bg-[#f7f8f5] px-4 py-3 text-sm text-[#758077]">A carrier tracking number has not been added to this order yet.</p>
            )}
            {result.trackingUrl && (
              <a href={result.trackingUrl} target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-1.5 text-sm font-semibold text-[#3d6247] hover:text-[#284734]">
                Open carrier tracking <ArrowUpRight size={15} />
              </a>
            )}
          </section>

          <section className="rounded-2xl border border-[#e4eae2] bg-white p-5">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#f4efe5] text-[#826d45]"><MapPin size={17} /></span>
              <div>
                <h3 className="font-semibold text-[#2b3b30]">Delivery address</h3>
                <p className="text-xs text-[#78847a]">Address provided at checkout</p>
              </div>
            </div>
            {addressLines.length ? (
              <address className="mt-4 not-italic text-sm leading-6 text-[#56645a]">
                {address?.fullName && <span className="block font-semibold text-[#34453a]">{address.fullName}</span>}
                {addressLines.map((line, index) => <span className="block" key={`${index}-${line}`}>{line}</span>)}
                {address?.phone && <span className="mt-1 block text-xs text-[#7a867d]">{address.phone}</span>}
              </address>
            ) : (
              <p className="mt-4 text-sm text-[#758077]">No delivery address was saved with this order.</p>
            )}
          </section>
        </div>

        <section className="rounded-2xl border border-[#e4eae2] bg-[#fbfcfa] p-5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#eaf0f5] text-[#50677a]"><CreditCard size={17} /></span>
            <div>
              <h3 className="font-semibold text-[#2b3b30]">Payment summary</h3>
              <p className="text-xs text-[#78847a]">{paymentText}</p>
            </div>
          </div>
          <div className="mt-5 space-y-3 text-sm">
            <MoneyRow label="Items subtotal" value={formatMoney(result.subtotal)} />
            <MoneyRow label="Shipping" value={formatMoney(result.shipping)} />
            {result.discount > 0 && <MoneyRow label="Discount" value={`−${formatPlainAmount(result.discount, currency)}`} tone="positive" />}
            {result.codFee > 0 && <MoneyRow label="Cash-on-delivery fee" value={formatPlainAmount(result.codFee, currency)} />}
            <div className="border-t border-dashed border-[#dce4db] pt-3"><MoneyRow label="Order total" value={formatMoney(result.total)} strong /></div>
            {result.paymentReceived > 0 && <MoneyRow label="Paid so far" value={formatPlainAmount(result.paymentReceived, currency)} />}
            {result.codBalance > 0 && <MoneyRow label="Due on delivery" value={formatPlainAmount(result.codBalance, currency)} tone="due" />}
          </div>
          <div className="mt-5 flex items-start gap-2.5 rounded-xl bg-white px-3.5 py-3 text-xs leading-5 text-[#758077]">
            <ShieldCheck size={15} className="mt-0.5 shrink-0 text-[#64806a]" /> Amounts are shown from the order record. Contact support if your payment receipt differs.
          </div>
        </section>
      </div>

      <div className="border-t border-[#e7ebe4] px-5 py-6 sm:px-7">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-[0.15em] text-[#78857b]">Packed for your home</p>
            <h3 className="mt-1 font-playfair text-2xl text-[#25352b]">Items in this order</h3>
          </div>
          <span className="rounded-full bg-[#f1f5ef] px-3 py-1.5 text-xs font-semibold text-[#5d705f]">{result.lineItems.reduce((sum, item) => sum + Math.max(0, Number(item.quantity) || 0), 0)} items</span>
        </div>
        {result.lineItems.length ? (
          <div className="mt-3">
            <OrderLineItemsClient
              lineItems={result.lineItems}
              orderNumber={result.orderNumber.replace(/^#/, "")}
              canReview={false}
              showReviews={false}
            />
          </div>
        ) : (
          <p className="mt-4 rounded-xl bg-[#f7f8f5] px-4 py-3 text-sm text-[#758077]">This order record does not include item details.</p>
        )}
      </div>
    </section>
  );
}

function DetailTile({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0 rounded-xl bg-[#f7f9f6] px-3.5 py-3">
      <p className="text-[10px] font-bold uppercase tracking-[0.12em] text-[#859087]">{label}</p>
      <p className={`mt-1 break-all text-sm font-semibold text-[#304237] ${mono ? "font-mono" : ""}`}>{value}</p>
    </div>
  );
}

function MoneyRow({ label, value, strong = false, tone }: { label: string; value: string; strong?: boolean; tone?: "positive" | "due" }) {
  return (
    <div className={`flex items-center justify-between gap-4 ${strong ? "font-bold text-[#263a2e]" : "text-[#657168]"}`}>
      <span className={tone === "due" ? "font-semibold text-[#8a6330]" : tone === "positive" ? "font-medium text-[#4a7651]" : ""}>{label}</span>
      <span className={`shrink-0 tabular-nums ${tone === "due" ? "font-bold text-[#8a6330]" : tone === "positive" ? "font-semibold text-[#4a7651]" : ""}`}>{value}</span>
    </div>
  );
}
