import "server-only";
import crypto from "crypto";
import { getFirebaseDb } from "@/lib/firebase-admin";
import { invalidateProductCaches } from "@/lib/cache-invalidation";
import { calculateOrderPricing, MIN_ORDER_AMOUNT } from "@/lib/pricing";
import { COD_DEPOSIT_AMOUNT, COD_FEE_AMOUNT, COD_ORDER_LIMIT } from "@/lib/checkoutConfig";
import type { OrderConfirmationEmail } from "@/lib/order-email";
import { sendOrderConfirmationEmail } from "@/lib/order-email";
import { createAutomaticShipmentForOrder, type ShipmentCreationSummary } from "@/lib/shipping";
import { consumeWalletHoldForOrder, creditWalletCashback } from "@/lib/wallet";

export type CartItem = {
  id?: string;
  productId?: string;
  title?: string;
  price?: string;
  quantity?: number;
  handle?: string;
  variantId?: string;
  bundleId?: string;
  bundleTitle?: string;
  bundleDiscountRate?: number;
  isBundleHeader?: boolean;
  tags?: string[];
  itemCategory?: string;
  image?: string;
  imageAlt?: string;
  imageCandidates?: string[];
};
export type CustomerInfo = {
  fullName?: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  pincode?: string;
};
export type GatheringInfo = {
  deliverySlot?: string;
  giftWrap?: boolean;
  notes?: string;
  deliveryVerificationStatus?: "verified" | "manual_review";
};
export type PaymentMode = "prepaid" | "cod_deposit";
export type CheckoutSession = {
  version: 2;
  razorpayOrderId: string;
  receipt: string;
  paymentMode: PaymentMode;
  expectedAmountPaise: number;
  currency: "INR";
  siteOrigin?: string;
  subtotal: number;
  shipping: number;
  discount: number;
  total: number;
  codFee: number;
  totalWithCod: number;
  walletAmountApplied: number;
  walletHoldId?: string | null;
  payableAmount: number;
  cashbackBasisAmount: number;
  createdAt: string;
  updatedAt: string;
  status: string;
  paymentId?: string;
  paymentStatus?: string;
  firebaseOrderId?: string;
  orderNumber?: number;
  lastError?: string;
  items: CartItem[];
  customer: CustomerInfo;
  gathering: GatheringInfo;
  userId?: string | null;
};

const sessions = () => getFirebaseDb().collection("checkoutSessions");
const checkoutRecords = () => getFirebaseDb().collection("checkoutRecords");
const clean = (value: unknown) => String(value || "").trim();
const isFirestoreId = (value: string) => value.length > 0 && !value.includes("/") && !value.includes("\\");
const itemId = (item: CartItem) => clean(item.productId || item.id || item.variantId);

function buildCheckoutRecord(session: CheckoutSession) {
  return {
    checkoutId: session.razorpayOrderId,
    razorpayOrderId: session.razorpayOrderId,
    receipt: session.receipt,
    userId: session.userId || null,
    siteOrigin: session.siteOrigin || null,
    customer: session.customer,
    items: session.items,
    gathering: session.gathering,
    paymentMode: session.paymentMode,
    paymentModeLabel: session.paymentMode === "cod_deposit" ? "COD with deposit" : "Online payment",
    paymentStatus: "pending",
    checkoutStatus: "awaiting_payment",
    currency: session.currency,
    expectedAmountPaise: session.expectedAmountPaise,
    subtotal: session.subtotal,
    shipping: session.shipping,
    discount: session.discount,
    total: session.total,
    codFee: session.codFee,
    totalWithCod: session.totalWithCod,
    walletAmountApplied: session.walletAmountApplied,
    payableAmount: session.payableAmount,
    cashbackBasisAmount: session.cashbackBasisAmount,
    orderCreated: false,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    paymentAttempts: [],
  };
}

export function buildRazorpaySignature(orderId: string, paymentId: string, keySecret: string) {
  return crypto.createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex");
}

export function isValidRazorpaySignature(input: { orderId: string; paymentId: string; signature: string; keySecret: string }) {
  return crypto.timingSafeEqual(
    Buffer.from(buildRazorpaySignature(input.orderId, input.paymentId, input.keySecret)),
    Buffer.from(input.signature),
  );
}

export async function fetchRazorpayPayment(paymentId: string, keyId: string, keySecret: string) {
  const response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
    },
    cache: "no-store",
  });

  const data = await response.json();
  if (!response.ok) throw new Error(data?.error?.description || "Unable to verify payment status with Razorpay.");
  return data;
}

export async function fetchRazorpayPaymentsForOrder(orderId: string, keyId: string, keySecret: string) {
  const response = await fetch(`https://api.razorpay.com/v1/orders/${encodeURIComponent(orderId)}/payments?count=100`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
    },
    cache: "no-store",
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data?.error?.description || "Unable to fetch payments for this Razorpay order.");
  return Array.isArray(data?.items) ? data.items : [];
}

export async function priceCartItems(items: CartItem[]) {
  if (!Array.isArray(items) || !items.length) throw new Error("Cart is empty.");

  const db = getFirebaseDb();
  const out: CartItem[] = [];

  for (const item of items) {
    const requestedId = itemId(item);
    const handle = clean(item.handle);
    if (!requestedId && !handle) throw new Error("A cart item is missing its product id.");

    let doc = null;
    if (requestedId && isFirestoreId(requestedId)) {
      doc = await db.collection("products").doc(requestedId).get();
    }

    if ((!doc || !doc.exists) && handle) {
      const match = await db.collection("products").where("handle", "==", handle).limit(1).get();
      doc = match.empty ? null : match.docs[0]!;
    }

    if (!doc?.exists) {
      if (requestedId && !isFirestoreId(requestedId)) {
        throw new Error("A product in your cart has an invalid identifier. Please remove it and add it again.");
      }
      throw new Error("A product in your cart is no longer available. Please remove it and add it again.");
    }

    const product = doc.data() || {};
    const quantity = Math.max(1, Math.floor(Number(item.quantity || 1)));
    const inventory = Number(product.inventoryQuantity ?? product.quantity ?? product.totalInventory ?? 0);
    if (product.available === false || inventory < quantity) throw new Error(`${clean(product.title) || "Product"} does not have enough stock.`);

    out.push({
      id: doc.id,
      productId: doc.id,
      title: clean(product.title),
      handle: clean(product.handle),
      price: Number(product.price || 0).toFixed(2),
      quantity,
      tags: Array.isArray(product.tags) ? product.tags.map(String) : [],
      itemCategory: clean(product.productType || product.type),
      image: clean(product.image),
      imageAlt: clean(product.imageAlt),
      imageCandidates: Array.isArray(product.images)
        ? product.images.map((value: unknown) => clean(value)).filter(Boolean)
        : [],
    });
  }

  return out;
}

export function getCheckoutAmounts(items: CartItem[], paymentMode: PaymentMode, walletAmountApplied = 0) {
  const subtotal = items.reduce((sum, item) => sum + Number(item.price || 0) * Math.max(1, Number(item.quantity || 1)), 0);
  if (subtotal < MIN_ORDER_AMOUNT) throw new Error(`Minimum order is INR ${MIN_ORDER_AMOUNT}.`);

  const pricing = calculateOrderPricing(subtotal, items);
  if (paymentMode === "cod_deposit" && pricing.total >= COD_ORDER_LIMIT) throw new Error(`Cash on Delivery is reserved for orders below INR ${COD_ORDER_LIMIT}.`);

  const codFee = paymentMode === "cod_deposit" ? COD_FEE_AMOUNT : 0;
  const totalWithCod = Number((pricing.total + codFee).toFixed(2));
  const safeWalletAmount = Math.min(Math.max(0, Number(walletAmountApplied || 0)), totalWithCod);
  const orderTotalAfterWallet = Number(Math.max(0, totalWithCod - safeWalletAmount).toFixed(2));
  const payableAmount = paymentMode === "cod_deposit" ? COD_DEPOSIT_AMOUNT : orderTotalAfterWallet;
  const cashbackBasisAmount = Number(Math.max(0, pricing.total - safeWalletAmount).toFixed(2));

  return {
    subtotal,
    pricing,
    codFee,
    totalWithCod,
    walletAmountApplied: safeWalletAmount,
    orderTotalAfterWallet,
    payableAmount,
    cashbackBasisAmount,
    expectedAmountPaise: Math.round(payableAmount * 100),
  };
}

export function validateCheckoutPayload(input: { items: CartItem[]; customer: CustomerInfo; paymentMode: PaymentMode }) {
  const c = input.customer;
  if (
    !clean(c.fullName) ||
    !/^\S+@\S+\.\S+$/.test(clean(c.email)) ||
    !/^\+?\d{10,15}$/.test(clean(c.phone).replace(/[^\d+]/g, "")) ||
    !clean(c.address) ||
    !clean(c.city) ||
    !clean(c.state) ||
    !/^\d{6}$/.test(clean(c.pincode))
  ) {
    throw new Error("Please provide complete, valid delivery information.");
  }

  return getCheckoutAmounts(input.items, input.paymentMode);
}

export async function createCheckoutSession(input: Omit<CheckoutSession, "version" | "status" | "createdAt" | "updatedAt">) {
  const now = new Date().toISOString();
  const session: CheckoutSession = {
    ...input,
    version: 2,
    status: "created",
    createdAt: now,
    updatedAt: now,
  };

  const db = getFirebaseDb();
  const batch = db.batch();
  batch.set(sessions().doc(session.razorpayOrderId), session);
  batch.set(checkoutRecords().doc(session.razorpayOrderId), buildCheckoutRecord(session));
  await batch.commit();
  return session;
}

export async function getCheckoutSessionByOrderId(orderId: string) {
  const doc = await sessions().doc(orderId).get();
  return doc.exists ? (doc.data() as CheckoutSession) : null;
}

export async function getCheckoutSessionByPaymentId(paymentId: string) {
  const snapshot = await sessions().where("paymentId", "==", paymentId).limit(1).get();
  return snapshot.empty ? null : (snapshot.docs[0]!.data() as CheckoutSession);
}

export async function noteCheckoutSessionError(orderId: string, errorMessage: string) {
  const now = new Date().toISOString();
  const db = getFirebaseDb();
  const batch = db.batch();
  batch.set(sessions().doc(orderId), { lastError: errorMessage, updatedAt: now }, { merge: true });
  batch.set(checkoutRecords().doc(orderId), { lastError: errorMessage, updatedAt: now }, { merge: true });
  await batch.commit();
}

export async function recordPaymentAgainstSession(input: { razorpayOrderId: string; paymentId: string; paymentStatus: string; amountPaise: number; currency: string; method?: string; failureReason?: string }) {
  const nextStatus = String(input.paymentStatus || "").toLowerCase();
  if (!String(input.paymentId || "").trim() || !["captured", "authorized", "failed"].includes(nextStatus)) {
    throw new Error("Invalid Razorpay payment event.");
  }
  const db = getFirebaseDb();
  const sessionRef = sessions().doc(input.razorpayOrderId);
  const recordRef = checkoutRecords().doc(input.razorpayOrderId);
  const now = new Date().toISOString();
  await db.runTransaction(async (tx) => {
    const [sessionSnap, recordSnap] = await Promise.all([tx.get(sessionRef), tx.get(recordRef)]);
    if (!sessionSnap.exists) throw new Error("Checkout session not found.");
    const session = sessionSnap.data() as CheckoutSession;
    if (input.amountPaise !== session.expectedAmountPaise || input.currency !== session.currency) throw new Error("Payment amount does not match checkout session.");

    const currentStatus = String(session.paymentStatus || "").toLowerCase();
    const capturedAlready = currentStatus === "captured";
    const authorizationAlreadyExists = currentStatus === "authorized" && nextStatus === "failed";
    const paymentAttempts = Array.isArray(recordSnap.get("paymentAttempts"))
      ? recordSnap.get("paymentAttempts") as Array<Record<string, unknown>>
      : [];
    if (!paymentAttempts.some((attempt) => attempt.paymentId === input.paymentId && attempt.status === nextStatus)) {
      paymentAttempts.push({ paymentId: input.paymentId, status: nextStatus, method: input.method || null, failureReason: input.failureReason || null, updatedAt: now });
    }
    const normalizedAttempts = paymentAttempts.slice(-20);
    const keepCaptured = capturedAlready && nextStatus !== "captured";
    const statusToStore = keepCaptured
      ? "captured"
      : authorizationAlreadyExists
        ? "authorized"
        : nextStatus;
    const checkoutStatus = statusToStore === "captured"
      ? (session.firebaseOrderId ? "order_created" : "payment_captured")
      : statusToStore === "authorized" ? "payment_authorized"
      : statusToStore === "failed" ? "payment_failed"
      : "awaiting_payment";
    const paymentPatch = {
      paymentId: keepCaptured || authorizationAlreadyExists ? session.paymentId : input.paymentId,
      paymentStatus: statusToStore,
      status: statusToStore === "captured" ? "payment_captured" : `payment_${statusToStore}`,
      updatedAt: now,
    };
    tx.set(sessionRef, paymentPatch, { merge: true });
    tx.set(recordRef, {
      ...(!recordSnap.exists ? buildCheckoutRecord(session) : {}),
      ...paymentPatch,
      checkoutStatus,
      ...(input.method && !keepCaptured && !authorizationAlreadyExists ? { gatewayPaymentMethod: input.method } : {}),
      paymentAttempts: normalizedAttempts,
      paymentFailureReason: statusToStore === "failed" ? (input.failureReason || "Payment was declined or cancelled by the payment provider.") : null,
      updatedAt: now,
    }, { merge: true });
  });
}

export async function ensureFirebaseOrderForPayment(input: { razorpayOrderId: string; paymentId: string; paymentStatus: string; amountPaise: number; currency: string; waitForLockMs?: number; adminConfirmPayment?: boolean }) {
  const db = getFirebaseDb();
  const sessionRef = sessions().doc(input.razorpayOrderId);
  const checkoutRecordRef = checkoutRecords().doc(input.razorpayOrderId);
  let stockChanges: { id: string; handle: string; before: number; after: number }[] = [];
  let effectivePaymentStatus = input.paymentStatus;
  let effectivePaymentId = input.paymentId;
  let result: { firebaseOrderId?: string; orderNumber?: number; alreadyCreated: boolean; processing: boolean; email?: OrderConfirmationEmail; shipment?: ShipmentCreationSummary } = {
    alreadyCreated: false,
    processing: false,
  };

  await db.runTransaction(async (tx) => {
    stockChanges = [];
    const [snap, checkoutRecordSnap] = await Promise.all([tx.get(sessionRef), tx.get(checkoutRecordRef)]);
    if (!snap.exists) throw new Error("Checkout session not found.");

    const session = snap.data() as CheckoutSession;
    if (input.amountPaise !== session.expectedAmountPaise || input.currency !== session.currency) throw new Error("Payment amount does not match checkout session.");
    // A delayed authorized/failed event must not downgrade a captured payment.
    effectivePaymentStatus = String(session.paymentStatus || "").toLowerCase() === "captured"
      ? "captured"
      : input.paymentStatus;
    effectivePaymentId = effectivePaymentStatus === "captured" && session.paymentId
      ? session.paymentId
      : input.paymentId;
    const checkoutRecordDefaults = checkoutRecordSnap.exists ? {} : buildCheckoutRecord(session);
    if (session.firebaseOrderId) {
      result = {
        firebaseOrderId: session.firebaseOrderId,
        orderNumber: session.orderNumber,
        alreadyCreated: true,
        processing: false,
      };
      if (effectivePaymentStatus === "captured") {
        const paymentReceived = Number(input.amountPaise) / 100;
        const codDepositAmount =
          session.paymentMode === "cod_deposit" ? session.payableAmount : 0;
        const walletAmountApplied = Math.max(
          0,
          Number(session.walletAmountApplied) || 0,
        );
        const codBalance =
          session.paymentMode === "cod_deposit"
            ? Number(
                Math.max(
                  0,
                  session.totalWithCod - codDepositAmount - walletAmountApplied,
                ).toFixed(2),
              )
            : 0;
        tx.set(
          db.collection("orders").doc(session.firebaseOrderId),
          {
            paymentStatus: "captured",
            razorpayPaymentId: effectivePaymentId,
            paymentReceived,
            codDepositAmount,
            cod_balance: codBalance,
            codBalance,
            financialStatus:
              session.paymentMode === "cod_deposit"
                ? "DEPOSIT_PAID"
                : "PAID",
            updatedAt: new Date().toISOString(),
          },
          { merge: true },
        );
        tx.set(
          sessionRef,
          {
            paymentId: effectivePaymentId,
            paymentStatus: "captured",
            status: "order_created",
            updatedAt: new Date().toISOString(),
          },
          { merge: true },
        );
        tx.set(
          checkoutRecordRef,
          {
            ...checkoutRecordDefaults,
            paymentId: effectivePaymentId,
            paymentStatus: "captured",
            checkoutStatus: "order_created",
            firebaseOrderId: session.firebaseOrderId,
            orderNumber: session.orderNumber,
            orderCreated: true,
            updatedAt: new Date().toISOString(),
          },
          { merge: true },
        );
      } else {
        tx.set(
          checkoutRecordRef,
          {
            ...checkoutRecordDefaults,
            paymentId: effectivePaymentId,
            paymentStatus: effectivePaymentStatus,
            checkoutStatus: "order_created",
            firebaseOrderId: session.firebaseOrderId,
            orderNumber: session.orderNumber,
            orderCreated: true,
            updatedAt: new Date().toISOString(),
          },
          { merge: true },
        );
      }
      return;
    }

    const productRefs = session.items.map((item) => {
      const id = itemId(item);
      if (!isFirestoreId(id)) {
        throw new Error("Order item has an invalid product reference. Please contact support.");
      }
      return db.collection("products").doc(id);
    });

    const products = await Promise.all(productRefs.map((ref) => tx.get(ref)));
    products.forEach((product, index) => {
      const available = Number(product.get("inventoryQuantity") ?? product.get("quantity") ?? product.get("totalInventory") ?? 0);
      if (!product.exists || product.get("available") === false || available < Number(session.items[index]?.quantity || 1)) {
        throw new Error("One or more items are now out of stock.");
      }
    });
    stockChanges = products.map((product, index) => {
      const data = product.data() || {};
      const before = Number(product.get("inventoryQuantity") ?? product.get("quantity") ?? 0);
      return {
        id: product.id,
        handle: clean(data.handle),
        before,
        after: before - Number(session.items[index]?.quantity || 1),
      };
    });

    const counterRef = db.collection("system").doc("counters");
    const counter = await tx.get(counterRef);
    const orderNumber = Number(counter.get("orderNumber") || 1000) + 1;
    const orderRef = db.collection("orders").doc();

    const paymentReceived = effectivePaymentStatus === "captured" ? Number(input.amountPaise) / 100 : 0;
    const codDepositAmount =
      session.paymentMode === "cod_deposit" ? session.payableAmount : 0;
    const walletAmountApplied = Math.max(0, Number(session.walletAmountApplied) || 0);
    const codBalance =
      session.paymentMode === "cod_deposit"
        ? Number(
            Math.max(
              0,
              session.totalWithCod - codDepositAmount - walletAmountApplied,
            ).toFixed(2),
          )
        : 0;
    const paymentAttributes = [
      { key: "payment_mode", value: session.paymentMode },
      { key: "payment_received", value: paymentReceived.toFixed(2) },
      ...(session.paymentMode === "cod_deposit"
        ? [
            { key: "cod_deposit", value: codDepositAmount.toFixed(2) },
            { key: "cod_balance", value: codBalance.toFixed(2) },
          ]
        : []),
    ];
    const orderItems = session.items.map((item, index) => {
      const data = products[index]!.data() || {};
      return {
        id: itemId(item),
        productId: itemId(item),
        productHandle: clean(data.handle),
        title: clean(data.title),
        quantity: Number(item.quantity || 1),
        image: clean(data.image),
        imageAlt: clean(data.imageAlt),
        price: { amount: String(item.price), currencyCode: "INR" },
        originalTotalPrice: { amount: (Number(item.price) * Number(item.quantity || 1)).toFixed(2), currencyCode: "INR" },
        discountedTotalPrice: { amount: (Number(item.price) * Number(item.quantity || 1)).toFixed(2), currencyCode: "INR" },
        customAttributes: index === 0 ? paymentAttributes : [],
      };
    });

    const walletAmountUsed = session.userId
      ? await consumeWalletHoldForOrder(tx, {
          uid: session.userId,
          holdId: session.walletHoldId,
          amount: session.walletAmountApplied || 0,
          orderId: orderRef.id,
        })
      : 0;
    const walletCashbackEarned = creditWalletCashback(tx, {
      uid: session.userId,
      orderId: orderRef.id,
      orderTotal: session.cashbackBasisAmount,
    });

    tx.set(counterRef, { orderNumber }, { merge: true });
    tx.set(orderRef, {
      orderNumber,
      userId: session.userId || null,
      emailLower: clean(session.customer.email).toLowerCase(),
      customer: session.customer,
      gathering: session.gathering,
      lineItems: orderItems,
      subtotal: session.subtotal,
      shipping: session.shipping,
      discount: session.discount,
      walletAmountUsed,
      payableAmount: session.payableAmount,
      paymentReceived,
      codDepositAmount,
      cod_balance: codBalance,
      codBalance,
      codFee: session.codFee,
      walletCashbackEarned,
      walletCashbackBasisAmount: session.cashbackBasisAmount,
      walletCashbackReversed: false,
      walletRefunded: false,
      total: session.totalWithCod,
      currency: "INR",
      totalPrice: { amount: String(session.totalWithCod), currencyCode: "INR" },
      currentSubtotalPrice: { amount: String(session.subtotal), currencyCode: "INR" },
      currentTotalShippingPrice: { amount: String(session.shipping), currencyCode: "INR" },
      currentTotalPrice: { amount: String(session.totalWithCod), currencyCode: "INR" },
      paymentMode: session.paymentMode,
      paymentStatus: effectivePaymentStatus,
      ...(input.adminConfirmPayment ? {
        paymentConfirmationSource: "admin_checkout_action",
        paymentConfirmedAt: new Date().toISOString(),
      } : {}),
      razorpayOrderId: input.razorpayOrderId,
      razorpayPaymentId: effectivePaymentId,
      financialStatus: session.paymentMode === "cod_deposit" ? (effectivePaymentStatus === "captured" ? "DEPOSIT_PAID" : "PENDING") : (effectivePaymentStatus === "captured" ? "PAID" : "PENDING"),
      fulfillmentStatus: "UNFULFILLED",
      processedAt: new Date().toISOString(),
      createdAt: new Date().toISOString(),
      tracking: [],
      emailStatus: "pending",
    });

    productRefs.forEach((ref, index) =>
      tx.update(ref, {
        inventoryQuantity: stockChanges[index]!.after,
        updatedAt: new Date().toISOString(),
      }),
    );

    tx.set(
      sessionRef,
      {
        paymentId: effectivePaymentId,
        paymentStatus: effectivePaymentStatus,
        status: "order_created",
        ...(input.adminConfirmPayment ? {
          paymentConfirmationSource: "admin_checkout_action",
          paymentConfirmedAt: new Date().toISOString(),
        } : {}),
        firebaseOrderId: orderRef.id,
        orderNumber,
        updatedAt: new Date().toISOString(),
      },
      { merge: true },
    );
    tx.set(
      checkoutRecordRef,
      {
        ...checkoutRecordDefaults,
        paymentId: effectivePaymentId,
        paymentStatus: effectivePaymentStatus,
        checkoutStatus: "order_created",
        ...(input.adminConfirmPayment ? {
          paymentConfirmationSource: "admin_checkout_action",
          paymentConfirmedAt: new Date().toISOString(),
        } : {}),
        firebaseOrderId: orderRef.id,
        orderNumber,
        orderCreated: true,
        updatedAt: new Date().toISOString(),
      },
      { merge: true },
    );

    result = {
      firebaseOrderId: orderRef.id,
      orderNumber,
      alreadyCreated: false,
      processing: false,
      email: {
        orderId: orderRef.id,
        orderNumber,
        customerName: clean(session.customer.fullName),
        customerEmail: clean(session.customer.email),
        items: orderItems.map((item, index) => ({
          title: item.title,
          quantity: item.quantity,
          price: item.price.amount,
          image: item.image,
          imageAlt: item.imageAlt,
          imageCandidates: Array.isArray(products[index]?.data()?.images)
            ? products[index]!.data()!.images.map((value: unknown) => clean(value)).filter(Boolean)
            : [],
        })),
        total: session.totalWithCod,
        paymentMode: session.paymentMode,
        address: session.customer.address,
        city: session.customer.city,
        state: session.customer.state,
        pincode: session.customer.pincode,
        phone: session.customer.phone,
        shipping: session.shipping,
        discount: session.discount,
        codFee: session.codFee,
        paymentReceived,
        codDepositAmount,
        codBalance,
        walletAmountUsed,
        cashbackEarned: walletCashbackEarned,
        payableAmount: session.payableAmount,
      },
    };
  });

  const soldOutProducts = !result.alreadyCreated
    ? stockChanges.filter((product) => product.before > 0 && product.after <= 0)
    : [];
  if (soldOutProducts.length) {
    try {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          invalidateProductCaches({
            ids: soldOutProducts.map((product) => product.id),
            handles: soldOutProducts.map((product) => product.handle),
            scope: "stock",
          }),
          new Promise<void>((resolve) => {
            timeout = setTimeout(resolve, 3000);
          }),
        ]);
      } finally {
        if (timeout) clearTimeout(timeout);
      }
    } catch {
      /* never fail the order */
    }
  }

  // Captured payments, including payment confirmations made by the admin
  // checkout action, create a shipment. Other callbacks wait for capture.
  if (result.firebaseOrderId && effectivePaymentStatus === "captured") {
    try {
      result.shipment = await createAutomaticShipmentForOrder(result.firebaseOrderId, {
        orderNumber: result.orderNumber,
      });
      if (!result.shipment.ok) {
        console.warn("Automatic Delhivery shipment not completed", result.shipment.error);
      }
    } catch (error) {
      result.shipment = {
        ok: false,
        skipped: false,
        status: "failed",
        error: String((error as Error).message || error),
        waybills: [],
        trackingNumber: "",
        trackingUrl: "",
      };
      console.warn("Failed to auto-create Delhivery shipment", result.shipment.error);
    }
  }

  // After transaction completes, attempt to send the order confirmation email.
  // Return includes a flag so callers don't double-send.
  if (result.email) {
    try {
      await sendOrderConfirmationEmail(result.email);
      // annotate that email was sent so callers can avoid re-sending
      (result as any).emailSent = true;
    } catch (err) {
      // sendOrderConfirmationEmail already records failures to Firestore; swallow here
      (result as any).emailSent = false;
    }
  }

  return result;
}
