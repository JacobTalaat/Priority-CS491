import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import { sendApplePush } from "@/lib/apple-push";
import { sendPush, type PushMessage, type PushSendOptions } from "@/lib/web-push";

export type SendCounts = { sent: number; failed: number; removed: number };
export type SendChannel = "ios" | "web" | "none";
export type SendResult = SendCounts & { channel: SendChannel };

function isApnsConfigured(): boolean {
  try {
    return env.apns !== null;
  } catch {
    // A half-set or malformed APNS_* bundle throws the getter. Delivery still
    // falls back to the website, with a fixed log line since the config is the
    // operator's to fix and the error text may name the malformed key.
    console.error("Apple push is misconfigured; using web push.");
    return false;
  }
}

export async function sendToUser(
  userId: string,
  message: PushMessage,
  options?: PushSendOptions,
): Promise<SendResult> {
  const [subscriptions, devices] = await Promise.all([
    prisma.pushSubscription.findMany({
      where: { userId },
      select: { id: true, endpoint: true, p256dh: true, auth: true },
    }),
    prisma.deviceToken.findMany({
      where: { userId },
      select: { id: true, token: true },
    }),
  ]);
  const counts: SendCounts = { sent: 0, failed: 0, removed: 0 };
  if (isApnsConfigured() && devices.length > 0) {
    const outcomes = await Promise.all(
      devices.map(async (device) => {
        try {
          return await sendApplePush({ id: device.id, token: device.token }, message, ...(options ? [options] : []));
        } catch {
          console.error("Apple push send failed.");
          return "failed" as const;
        }
      }),
    );
    for (const outcome of outcomes) {
      counts[outcome] += 1;
    }
    // Web is only a fallback: a transient Apple failure stays off it because
    // a timed-out push may still have delivered, so a web copy could arrive
    // twice. Only dead-device outcomes prove no Apple send can ever succeed.
    if (!outcomes.every((outcome) => outcome === "removed")) {
      return { ...counts, channel: "ios" };
    }
  }
  if (subscriptions.length === 0) {
    return { ...counts, channel: "none" };
  }
  const outcomes = await Promise.all(
    subscriptions.map(async (subscription) => {
      try {
        return await sendPush(subscription, message, ...(options ? [options] : []));
      } catch {
        console.error("Web push send failed.");
        return "failed" as const;
      }
    }),
  );
  for (const outcome of outcomes) {
    counts[outcome] += 1;
  }
  return { ...counts, channel: "web" };
}
