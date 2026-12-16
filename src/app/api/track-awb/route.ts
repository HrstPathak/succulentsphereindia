import { NextResponse } from "next/server";
import { fetchDelhiveryTrackingEvent } from "@/lib/delhivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const awb = String(body?.awb || "").trim();
    if (!/^[A-Za-z0-9-]{8,30}$/.test(awb)) {
      return NextResponse.json({ error: "Enter a valid tracking number." }, { status: 400 });
    }

    const status = await fetchDelhiveryTrackingEvent({
      trackingNumber: awb,
      company: "Delhivery",
    });

    return NextResponse.json(
      { awb, status },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Unable to load this shipment's tracking right now." },
      { status: 500 },
    );
  }
}
