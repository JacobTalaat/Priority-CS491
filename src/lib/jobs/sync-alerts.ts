import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";

const WEBHOOK_TIMEOUT_MS = 5000;

export type AlertOutcome = "posted" | "logged" | "skipped";

// The message carries counts and kinds only: no user ids, emails, names, URLs
// or raw error text, so it is safe to post anywhere.
function summaryLine(
  day: string,
  usersTotal: number,
  usersFailed: number,
  failuresByKind: Record<string, number>
): string {
  const kinds = Object.entries(failuresByKind)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([kind, count]) => `${kind} ${count}`)
    .join(", ");
  return `Priority daily sync ${day}: ${usersFailed} of ${usersTotal} students failed (${kinds}). Details: GET /api/jobs/daily-sync/runs`;
}

// Sends one alert for a finished run: always one fixed console line, and a
// Discord post when SYNC_ALERT_WEBHOOK_URL is set. The alertedAt claim keeps
// overlapping ticks from posting twice. Never throws.
export async function alertFinishedRun(runId: string): Promise<AlertOutcome> {
  const run = await prisma.syncRun.findUnique({
    where: { id: runId },
    select: { day: true, finishedAt: true, usersTotal: true, usersFailed: true },
  });
  if (run === null || run.finishedAt === null || run.usersFailed === 0) {
    return "skipped";
  }
  const failures = await prisma.syncFailure.findMany({
    where: { runId },
    select: { kind: true },
  });
  const failuresByKind: Record<string, number> = {};
  for (const failure of failures) {
    failuresByKind[failure.kind] = (failuresByKind[failure.kind] ?? 0) + 1;
  }

  const claimed = await prisma.syncRun.updateMany({
    where: { id: runId, alertedAt: null },
    data: { alertedAt: new Date() },
  });
  if (claimed.count !== 1) {
    return "skipped";
  }

  const text = summaryLine(run.day, run.usersTotal, run.usersFailed, failuresByKind);
  // The summary always lands here too, so failures are readable in one place
  // even with no webhook configured.
  console.error(`daily-sync alert: ${text}`);

  const webhookUrl = env.syncAlertWebhookUrl;
  if (webhookUrl === null) {
    return "logged";
  }
  // Never logs the URL: the webhook link embeds a secret token.
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      redirect: "error",
    });
    if (response.ok) {
      return "posted";
    }
  } catch {
    // timeout, network error, redirect: the console line above covers it
  }
  console.error("daily-sync alert: webhook post failed");
  return "logged";
}
