import { prisma } from "@/lib/prisma";
import { sendApplePush } from "@/lib/apple-push";
import { sendPush, type PushMessage, type PushSendOptions } from "@/lib/web-push";

export type SendCounts = { sent: number; failed: number; removed: number };

export async function sendToUser(
  userId: string,
  message: PushMessage,
  options?: PushSendOptions,
): Promise<SendCounts> {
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
  // For now a student registered on both channels gets both; a later ticket
  // picks one channel per user. The batch finishes in one parallel round, and
  // a send that explodes on its own still lets every other one be counted.
  const outcomes = await Promise.all([
    ...subscriptions.map(async (subscription) => {
      try {
        return await sendPush(subscription, message, ...(options ? [options] : []));
      } catch {
        console.error("Web push send failed.");
        return "failed" as const;
      }
    }),
    ...devices.map(async (device) => {
      try {
        return await sendApplePush({ id: device.id, token: device.token }, message, ...(options ? [options] : []));
      } catch {
        console.error("Apple push send failed.");
        return "failed" as const;
      }
    }),
  ]);
  const counts: SendCounts = { sent: 0, failed: 0, removed: 0 };
  for (const outcome of outcomes) {
    counts[outcome] += 1;
  }
  return counts;
}
