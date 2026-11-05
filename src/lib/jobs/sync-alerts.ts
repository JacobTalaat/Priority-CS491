import { env } from "@/lib/env";
import { dayInNewYork } from "@/lib/jobs/day";
import { prisma } from "@/lib/prisma";

const WEBHOOK_TIMEOUT_MS = 5000;

export type AlertOutcome = "posted" | "logged" | "skipped";

type PostOutcome = "posted" | "logged" | "failed";

// Webhook messages carry counts and kinds only: no user ids, emails, names,
// URLs or raw error text, so they are safe to post anywhere.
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

async function postToWebhook(body: Record<string, unknown>): Promise<PostOutcome> {
  const webhookUrl = env.syncAlertWebhookUrl;
  if (webhookUrl === null) {
    return "logged";
  }
  // Never logs the URL: the webhook link embeds a secret token.
  try {
    const response = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      redirect: "error",
    });
    return response.ok ? "posted" : "failed";
  } catch {
    // timeout, network error, redirect: the console line covers it
    return "failed";
  }
}

// Sends one alert for a finished run: a Discord post when
// SYNC_ALERT_WEBHOOK_URL is set, and the same summary in the server logs either
// way. The alertedAt claim keeps overlapping ticks from posting twice; the
// counts and kinds are read after winning it, so what is posted is what was
// claimed. The webhook itself never throws (failures degrade to "logged").
export async function alertFinishedRun(runId: string): Promise<AlertOutcome> {
  const run = await prisma.syncRun.findUnique({
    where: { id: runId },
    select: { day: true, finishedAt: true, usersTotal: true, usersFailed: true },
  });
  if (run === null || run.finishedAt === null || run.usersFailed === 0) {
    return "skipped";
  }

  const claimed = await prisma.syncRun.updateMany({
    where: { id: runId, alertedAt: null },
    data: { alertedAt: new Date() },
  });
  if (claimed.count !== 1) {
    return "skipped";
  }

  // Loading failures after the claim: a second alert attempt can never run
  // between the claim and the read.
  const failures = await prisma.syncFailure.findMany({
    where: { runId },
    select: { kind: true },
  });
  const failuresByKind: Record<string, number> = {};
  for (const failure of failures) {
    failuresByKind[failure.kind] = (failuresByKind[failure.kind] ?? 0) + 1;
  }

  const text = summaryLine(run.day, run.usersTotal, run.usersFailed, failuresByKind);
  // The summary always lands here too, so failures are readable in one place
  // even with no webhook configured.
  console.error(`daily-sync alert: ${text}`);

  const posted = await postToWebhook({ content: text, allowed_mentions: { parse: [] } });
  if (posted === "failed") {
    console.error("daily-sync alert: webhook post failed");
    return "logged";
  }
  return posted;
}

// Alerts one tick crash, at most once per New York day: the fixed line stays in
// the server logs (the route prints it before calling here), and the same
// message goes to the webhook when one is configured. The crashAlertedAt claim
// dedupes overlapping crashing ticks; when the claim itself throws, posting is
// skipped and this returns without throwing of its own.
export async function alertTickCrash(now: () => Date = () => new Date()): Promise<AlertOutcome> {
  const day = dayInNewYork(now());
  try {
    await prisma.syncRun.upsert({
      where: { day },
      create: { day, usersTotal: 0, usersSucceeded: 0, usersFailed: 0, gradesPosted: 0 },
      update: {},
    });
    const claimed = await prisma.syncRun.updateMany({
      where: { day, crashAlertedAt: null },
      data: { crashAlertedAt: now() },
    });
    if (claimed.count !== 1) {
      return "skipped";
    }
  } catch {
    return "logged";
  }
  const text = `Priority daily sync ${day}: the sync job crashed. Check the server logs.`;
  const posted = await postToWebhook({ content: text, allowed_mentions: { parse: [] } });
  if (posted === "failed") {
    console.error("daily-sync alert: webhook post failed");
    return "logged";
  }
  return posted;
}
