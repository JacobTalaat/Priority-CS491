import { NextResponse } from "next/server";
import { getUserFromRequest, unauthorized } from "@/lib/auth";
import { sendApplePush } from "@/lib/apple-push";
import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";
import {
  checkAndReserveTestSend,
  refundTestSend,
} from "@/lib/push-test-limit";

export const dynamic = "force-dynamic";

const TEST_MESSAGE = {
  title: "Priority",
  body: "Notifications are on.",
  url: "/today",
} as const;

export async function POST(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return unauthorized();
  }
  // Reservation happens in the same synchronous step as the check, so two
  // requests racing for the last slot cannot both get through.
  const limit = checkAndReserveTestSend(user.id);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: "Too many test notifications. Try again later." },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } }
    );
  }
  // Reading the getter once puts every branch below on the same config view.
  const apns = env.apns;
  if (!apns) {
    // Nothing was sent, so the reserved slot goes back to the window.
    refundTestSend(user.id);
    return NextResponse.json(
      { error: "Apple push is not set up on this server." },
      { status: 503 }
    );
  }
  const devices = await prisma.deviceToken.findMany({
    where: { userId: user.id },
    orderBy: { updatedAt: "desc" },
    select: { id: true, token: true },
  });
  if (devices.length === 0) {
    refundTestSend(user.id);
    return NextResponse.json(
      { error: "No registered iPhone. Open the app and allow notifications first." },
      { status: 404 }
    );
  }

  // Exactly one push, to the device that re-registered most recently.
  const [newest] = devices;
  let outcome: "sent" | "failed" | "removed";
  try {
    outcome = await sendApplePush(newest, TEST_MESSAGE);
  } catch {
    // sendApplePush is hardened, but a stray throw must not turn into a 500.
    console.error("Apple push send failed.");
    outcome = "failed";
  }
  const counts = { sent: 0, failed: 0, removed: 0 };
  counts[outcome] += 1;
  return NextResponse.json(counts);
}
