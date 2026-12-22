import { NextResponse } from "next/server";
import { getFirebaseDb } from "@/lib/firebase-admin";
import { invalidateAdminScopes } from "@/lib/admin-cache";
import { runDelhiveryTrackingJob } from "@/lib/delhivery-tracking-job";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const LEASE_MS = 6 * 60 * 1000;

function istDateKey(date = new Date()) {
  const fields = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const values = Object.fromEntries(fields.map((field) => [field.type, field.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export async function GET(request: Request) {
  const secret = String(process.env.CRON_SECRET || "").trim();
  const authorization = String(request.headers.get("authorization") || "").trim();
  if (!secret || authorization !== `Bearer ${secret}`) {
    return NextResponse.json({ ok: false, error: "Unauthorized." }, { status: 401 });
  }

  const db = getFirebaseDb();
  const jobRef = db.collection("systemJobs").doc("delhiveryTrackingDaily");
  const today = istDateKey();
  const now = Date.now();
  const lock = await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(jobRef);
    const current = snapshot.data() || {};
    if (String(current.lastSuccessfulLocalDate || "") === today) return "already_completed";
    const leaseUntil = Date.parse(String(current.leaseUntil || ""));
    if (Number.isFinite(leaseUntil) && leaseUntil > now) return "already_running";
    transaction.set(jobRef, {
      state: "running",
      startedAt: new Date(now).toISOString(),
      localDate: today,
      leaseUntil: new Date(now + LEASE_MS).toISOString(),
      updatedAt: new Date(now).toISOString(),
    }, { merge: true });
    return "acquired";
  });
  if (lock === "already_completed") return NextResponse.json({ ok: true, skipped: "already_completed_today", localDate: today });
  if (lock === "already_running") return NextResponse.json({ ok: true, skipped: "another_run_is_active", localDate: today }, { status: 202 });

  try {
    const result = await runDelhiveryTrackingJob();
    const partial = result.lookupErrors > 0 || result.missingAtCarrier > 0 || result.emailFailed > 0;
    await jobRef.set({
      state: partial ? "partial" : "completed",
      lastRunAt: result.completedAt,
      lastRunLocalDate: today,
      ...(partial ? {} : { lastSuccessfulLocalDate: today }),
      lastRunSummary: result,
      leaseUntil: "",
      updatedAt: new Date().toISOString(),
    }, { merge: true });
    invalidateAdminScopes("orders");
    return NextResponse.json({ ok: true, ...result, partial });
  } catch (error) {
    await jobRef.set({
      state: "failed",
      lastRunAt: new Date().toISOString(),
      lastError: String((error as Error).message || error).slice(0, 500),
      leaseUntil: "",
      updatedAt: new Date().toISOString(),
    }, { merge: true });
    console.error("[delhivery-tracking] scheduled job failed:", error);
    return NextResponse.json({ ok: false, error: "Delhivery tracking sync failed." }, { status: 500 });
  }
}
