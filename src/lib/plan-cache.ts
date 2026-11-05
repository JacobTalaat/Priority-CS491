import "server-only";
import { createHash } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/prisma";
import { env } from "@/lib/env";
import {
  planAssignment,
  type PlanInput,
  type PlanStep,
  type PlanResult,
} from "@/lib/plan-steps";

export type PlanStepList = PlanStep[];

// Everything the POST route needs to answer, plus whether the answer came from
// the cache or a fresh AI call.
export type CachedPlanResult =
  | { ok: true; steps: PlanStepList; totalMinutes: number; cached: boolean }
  | { ok: false; error: string; capReached: boolean };

export type SavedPlan = {
  steps: PlanStepList;
  totalMinutes: number;
  hoursAvailable: number | null;
};

// sha256 over one canonical JSON blob of every input the AI plan was made
// from. Any field changing — including hoursAvailable switching between null
// and a number — must change this value, or a changed assignment could be
// served a plan someone got for the old inputs.
export function planInputHash(input: PlanInput): string {
  const canonical = JSON.stringify({
    title: input.title,
    description: input.description,
    dueAt: input.dueAt === null ? null : input.dueAt.toISOString(),
    hasDueDate: input.hasDueDate,
    pointsPossible: input.pointsPossible,
    hoursAvailable: input.hoursAvailable,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

// The stored steps blob was written by this module, but the database is still
// not trusted for shape: a blob that does not parse back into steps reads as
// "no saved plan" so the caller re-plans instead of serving junk.
export function parseSavedSteps(value: unknown): PlanStepList | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const steps: PlanStepList = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      return null;
    }
    const record = entry as Record<string, unknown>;
    const title = record.title;
    const minutes = record.minutes;
    if (typeof title !== "string" || typeof minutes !== "number" || !Number.isInteger(minutes)) {
      return null;
    }
    steps.push({ title, minutes });
  }
  return steps;
}

// Enough margin over the AI timeout for the spend bookkeeping and the write
// that follow the provider call inside the same transaction, so the AI call is
// never the part that outlives the transaction.
const AI_TIMEOUT_MARGIN_MS = 30_000;

async function transactionOptions(): Promise<{ timeout: number }> {
  return { timeout: env.aiTimeoutMs + AI_TIMEOUT_MARGIN_MS };
}

export async function getOrCreatePlan(
  userId: string,
  assignmentId: string,
  input: PlanInput,
): Promise<CachedPlanResult> {
  const inputHash = planInputHash(input);
  return prisma.$transaction(
    async (tx) => {
      // A transaction-scoped advisory lock serialises concurrent requests for
      // this student's assignment: exactly one of them calls the AI and the
      // second finds the saved row after re-checking the cache below.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${userId}:${assignmentId}`}))`;

      const existing = await tx.assignmentPlan.findUnique({
        where: { userId_assignmentId: { userId, assignmentId } },
      });
      if (existing) {
        const steps = parseSavedSteps(existing.steps);
        if (steps !== null && existing.inputHash === inputHash) {
          return { ok: true, steps, totalMinutes: existing.totalMinutes, cached: true };
        }
      }

      const result: PlanResult = await planAssignment(input, userId);
      if (!result.ok) {
        // Nothing is written on failure, so a previously saved plan for this
        // assignment keeps its row and keeps feeding the ranking hours.
        return result;
      }

      const totalMinutes = result.steps.reduce((sum, step) => sum + step.minutes, 0);
      const row = {
        steps: result.steps as Prisma.InputJsonValue,
        totalMinutes,
        hoursAvailable: input.hoursAvailable,
        inputHash,
      };
      if (existing) {
        await tx.assignmentPlan.update({ where: { userId_assignmentId: { userId, assignmentId } }, data: row });
      } else {
        await tx.assignmentPlan.create({ data: { userId, assignmentId, ...row } });
      }
      return { ok: true, steps: result.steps, totalMinutes, cached: false };
    },
    await transactionOptions(),
  );
}

// The total the plan predicts is the hours the ranking divides each item's
// share by. One query for all of the student's plans; items without a plan
// stay absent from the map.
export async function savedPlanHours(userId: string): Promise<Map<string, number>> {
  const rows = await prisma.assignmentPlan.findMany({
    where: { userId },
    select: { assignmentId: true, totalMinutes: true },
  });
  return new Map(rows.map((row) => [row.assignmentId, row.totalMinutes / 60]));
}

export async function getSavedPlan(userId: string, assignmentId: string): Promise<SavedPlan | null> {
  const row = await prisma.assignmentPlan.findUnique({
    where: { userId_assignmentId: { userId, assignmentId } },
  });
  if (row === null) {
    return null;
  }
  const steps = parseSavedSteps(row.steps);
  if (steps === null) {
    return null;
  }
  return { steps, totalMinutes: row.totalMinutes, hoursAvailable: row.hoursAvailable };
}
