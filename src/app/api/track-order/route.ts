import { NextResponse } from "next/server";
import { fetchOrderByEmailAndNumber } from "@/lib/commerce";
import { fetchDelhiveryTrackingEvent } from "@/lib/delhivery";

export const runtime = "nodejs";

export async function POST(request: Request) {
  try {
    const { email, orderNumber } = await request.json();
    const safeEmail = String(email || "").trim().toLowerCase();
    const safeNumber = String(orderNumber || "").replace(/^#/, "").trim();
    if (!/^\S+@\S+\.\S+$/.test(safeEmail) || !/^\d{1,12}$/.test(safeNumber)) {
      return NextResponse.json(
        { error: { code: "BAD_REQUEST", message: "Both a valid email and order number are required." } },
        { status: 400 },
      );
    }

    // Order details are returned only after both the order number and checkout
    // email match. AWB-only links expose carrier scans, not customer data.
    const order = await fetchOrderByEmailAndNumber(safeEmail, safeNumber);
    if (!order) {
      return NextResponse.json(
        { error: { code: "ORDER_NOT_FOUND", message: "Order not found." } },
        { status: 404 },
      );
    }

    const tracking = order.tracking?.[0];
    const event = tracking?.number
      ? await fetchDelhiveryTrackingEvent({ trackingNumber: tracking.number, company: tracking.company })
      : null;

    return NextResponse.json({
      order: {
        name: `#${order.orderNumber}`,
        processedAt: order.processedAt,
        fulfillmentStatus: order.fulfillmentStatus,
        financialStatus: order.financialStatus,
        paymentStatus: order.paymentStatus,
        paymentMode: order.paymentMode,
        paymentReceived: order.paymentReceived,
        codDepositAmount: order.codDepositAmount,
        codBalance: order.codBalance,
        codFee: order.codFee,
        subtotal: order.currentSubtotalPrice,
        shipping: order.currentTotalShippingPrice,
        discount: order.discount,
        total: order.currentTotalPrice || order.totalPrice,
        shippingAddress: order.shippingAddress,
        tracking: order.tracking || [],
        tags: order.tags || [],
        fulfillmentOrderStatuses: order.fulfillmentOrderStatuses || [],
        fulfillmentEvents: event ? [event] : order.fulfillmentEvents || [],
        lineItems: order.lineItems,
      },
    });
  } catch {
    return NextResponse.json(
      { error: { code: "INTERNAL_ERROR", message: "Unexpected error while tracking order." } },
      { status: 500 },
    );
  }
}
