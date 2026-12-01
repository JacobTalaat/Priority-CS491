import { NextResponse } from "next/server";
import { runDailyTick } from "@/lib/jobs/daily-sync";
import { checkCronSecret } from "@/lib/jobs/cron-secret";
import { alertTickCrash } from "@/lib/jobs/sync-alerts";

export const dynamic = "force-dynamic";
// A tick must not be reaped by the host mid-run; the 40 s job budget and the
// awaited last user fit inside this window.
export const maxDuration = 60;

// Vercel Cron sends GET with `Authorization: Bearer <CRON_SECRET>`; POST is
// the same tick for curl-style schedulers.
async function tick(request: Request): Promise<NextResponse> {
  const check = checkCronSecret(request);
  if (!check.ok) {
    return check.response;
  }
  try {
    const result = await runDailyTick();
    return NextResponse.json(result);
  } catch {
    // Fixed line only, no error text: the secrets a stack trace can carry stay
    // off the logs' readers. The crash alert below is best effort.
    console.error("daily-sync alert: tick crashed");
    try {
      await alertTickCrash();
    } catch {
      // nothing else the route can do; 500 still goes out
    }
    return NextResponse.json({ error: "Daily sync failed" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  return tick(request);
}

export async function GET(request: Request) {
  return tick(request);
}
