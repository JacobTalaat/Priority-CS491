import { NextResponse } from "next/server";
import { checkCronSecret } from "@/lib/jobs/cron-secret";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const check = checkCronSecret(request);
  if (!check.ok) {
    return check.response;
  }
  try {
    const runs = await prisma.syncRun.findMany({
      orderBy: { startedAt: "desc" },
      take: 7,
    });
    // One grouped query for all returned runs, not one failure query per run.
    const failureGroups = await prisma.syncFailure.groupBy({
      by: ["runId", "kind"],
      where: { runId: { in: runs.map((run) => run.id) } },
      _count: { _all: true },
    });
    const failuresByRun = new Map<string, Record<string, number>>();
    for (const group of failureGroups) {
      const counts = failuresByRun.get(group.runId) ?? {};
      counts[group.kind] = group._count._all;
      failuresByRun.set(group.runId, counts);
    }
    return NextResponse.json({
      runs: runs.map((run) => ({
        runId: run.id,
        day: run.day,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
        usersTotal: run.usersTotal,
        usersSucceeded: run.usersSucceeded,
        usersFailed: run.usersFailed,
        gradesPosted: run.gradesPosted,
        failuresByKind: failuresByRun.get(run.id) ?? {},
        alertedAt: run.alertedAt,
        crashAlertedAt: run.crashAlertedAt,
      })),
    });
  } catch {
    // A failed read answers with JSON like the tick route, instead of an
    // empty 500 with an unhandled stack.
    return NextResponse.json({ error: "Could not load sync runs" }, { status: 500 });
  }
}
