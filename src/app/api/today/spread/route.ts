import { NextResponse } from "next/server";
import { getUserFromRequest, unauthorized } from "@/lib/auth";
import { nyDayOf } from "@/lib/ny-day";
import { loadOpenWork } from "@/lib/ranking-data";
import { spreadAcrossEvenings } from "@/lib/spread";

export const dynamic = "force-dynamic";

// The same evening budget the Today route accepts: half an hour to a full
// day's worth of work; anything else is not a plan.
const MIN_HOURS = 0.5;
const MAX_HOURS = 12;

const BAD_HOURS_MESSAGE = "Hours filter must be a number between 0.5 and 12.";

// Packs the saved plans' steps into the evenings left before each item is
// due. A read-only view: it never calls the AI and writes nothing, so
// spreading the work can never change it.
export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return unauthorized();
  }

  const values = new URL(request.url).searchParams.getAll("hours");
  if (values.length !== 1) {
    return NextResponse.json({ error: BAD_HOURS_MESSAGE }, { status: 400 });
  }
  const hours = Number(values[0]);
  if (!Number.isFinite(hours) || hours < MIN_HOURS || hours > MAX_HOURS) {
    return NextResponse.json({ error: BAD_HOURS_MESSAGE }, { status: 400 });
  }

  const now = new Date();
  // loadOpenWork already fetched the saved plans in its one plan query and
  // attached each item's current steps under the same hash currency as the
  // ranking's hours, so nothing here re-reads the database.
  const ranked = await loadOpenWork(user.id, now);
  // The budget is never rounded up: 0.509 hours is 30 whole minutes per
  // evening, not 31.
  const plan = spreadAcrossEvenings(ranked, nyDayOf(now), Math.floor(hours * 60));

  return NextResponse.json({ generatedAt: now.toISOString(), ...plan });
}
