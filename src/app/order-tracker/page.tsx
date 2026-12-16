import type { Metadata } from "next";
import OrderTrackerClient from "@/components/order-tracker/OrderTrackerClient";

export const metadata: Metadata = {
  title: "Track Your Order",
  description:
    "Track your Succulent Sphere order, view Delhivery shipment updates, and review your verified order details.",
  alternates: {
    canonical: "/order-tracker",
  },
};

type OrderTrackerPageProps = {
  searchParams?:
    | Promise<Record<string, string | string[] | undefined>>
    | Record<string, string | string[] | undefined>;
};

export default async function OrderTrackerPage({ searchParams }: OrderTrackerPageProps) {
  const params = await searchParams;
  const value = params?.awb;
  const candidate = String(Array.isArray(value) ? value[0] || "" : value || "").trim();
  const initialAwb = /^[A-Za-z0-9-]{8,30}$/.test(candidate) ? candidate : "";

  return <OrderTrackerClient initialAwb={initialAwb} />;
}

