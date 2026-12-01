import "server-only";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import type { DailyReserve } from "@/lib/ai-daily-limit";
import {
  PLAN_MAX_STEPS,
  PLAN_MAX_STEP_MINUTES,
  PLAN_MAX_TITLE_CHARS,
  PLAN_MIN_STEPS,
  PLAN_MIN_STEP_MINUTES,
  planAssignment,
  type PlanInput,
  type PlanStep,
  type PlanResult,
} from "@/lib/plan-steps";

// Bump to stamp a prompt or parsing change into the hash, so saved plans made
// by an older version stop counting instead of being served.
const PLAN_CACHE_VERSION = 1;

export type PlanStepList = PlanStep[];

// Everything the POST route needs to answer, plus whether the answer came from
// the cache or a fresh AI call. A daily-limit refusal fires only on the path
// that would have called the AI, so a cached plan is never counted against
// the quota.
export type CachedPlanResult =
  | { ok: true; steps: PlanStepList; totalMinutes: number; cached: boolean }
  | { ok: false; error: string; capReached: boolean }
  | { ok: false; dailyLimitReached: true; limit: number; retryAfterSeconds: number };

// Called once by the single-flight leader on a cache miss, right before the
// provider call; a refusal there stands in for the plan result so the AI is
// never asked. Followers reusing the in-flight promise never reserve.
export type BeforePlanAiCall = () => Promise<DailyReserve>;

export type SavedPlan = {
  steps: PlanStepList;
  totalMinutes: number;
  // The hash the plan was made from, so a caller can compare it against the
  // assignment as it is now (the comparison ranking-data.ts makes).
  inputHash: string;
};

export type SavedPlanHours = {
  totalMinutes: number;
  inputHash: string;
  // The stored steps when they still parse inside the plan bounds, else null:
  // the ranking bills the total while the hash matches, but only intact steps
  // can be spread across evenings.
  steps: PlanStepList | null;
};

// sha256 over one canonical JSON blob of the cache version plus every input
// the AI plan was made from. Tonight's hours are deliberately absent: the
// plan is the full assignment estimate, so changing the hours budget must
// never throw away a paid-for plan. Any field changing — or a prompt bump —
// changes this value, and a row whose hash no longer matches is ignored.
export function planInputHash(input: PlanInput): string {
  const canonical = JSON.stringify({
    version: PLAN_CACHE_VERSION,
    title: input.title,
    description: input.description,
    dueAt: input.dueAt === null ? null : input.dueAt.toISOString(),
    hasDueDate: input.hasDueDate,
    pointsPossible: input.pointsPossible,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

// The stored steps blob was written by this module, but the database is still
// not trusted for shape: a blob that breaks the same bounds parsePlanSteps
// enforces, or a totalMinutes that disagrees with the steps, reads as "no
// saved plan" so the caller re-plans and ranking ignores the estimate.
export function parseSavedSteps(value: unknown, expectedTotalMinutes?: number): PlanStepList | null {
  if (!Array.isArray(value) || value.length < PLAN_MIN_STEPS || value.length > PLAN_MAX_STEPS) {
    return null;
  }
  const steps: PlanStepList = [];
  let totalMinutes = 0;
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
    const trimmed = title.trim();
    if (trimmed === "" || trimmed.length > PLAN_MAX_TITLE_CHARS) {
      return null;
    }
    if (minutes < PLAN_MIN_STEP_MINUTES || minutes > PLAN_MAX_STEP_MINUTES) {
      return null;
    }
    totalMinutes += minutes;
    steps.push({ title: trimmed, minutes });
  }
  if (expectedTotalMinutes !== undefined && totalMinutes !== expectedTotalMinutes) {
    return null;
  }
  return steps;
}

// One AI call per in-process event loop: a double-click or two parallel
// requests from the same server share the in-flight plan keyed by student,
// assignment and the exact inputs. Cross-instance duplicates are rare and
// accepted — the last write wins, and both students get their own valid plan.
const inflightPlans = new Map<string, Promise<CachedPlanResult>>();

export async function getOrCreatePlan(
  userId: string,
  assignmentId: string,
  input: PlanInput,
  beforeAiCall?: BeforePlanAiCall,
): Promise<CachedPlanResult> {
  const key = `${userId}:${assignmentId}:${planInputHash(input)}`;
  const shared = inflightPlans.get(key);
  if (shared) {
    return shared;
  }
  const promise = buildPlan(userId, assignmentId, input, beforeAiCall);
  inflightPlans.set(key, promise);
  // Both settlers are handled, so a buildPlan rejection (say, the cache read
  // throwing) releases the key without a rejected stray promise lingering:
  // `.finally` would fan the rejection out into one nobody awaits.
  const release = (): void => {
    if (inflightPlans.get(key) === promise) {
      inflightPlans.delete(key);
    }
  };
  promise.then(release, release);
  return promise;
}

// The plan cache read, the AI call and the write are three separate plain
// queries: no transaction or lock is ever held across the provider call, so
// ten concurrent plans cannot starve the database pool.
async function buildPlan(
  userId: string,
  assignmentId: string,
  input: PlanInput,
  beforeAiCall?: BeforePlanAiCall,
): Promise<CachedPlanResult> {
  const inputHash = planInputHash(input);

  const existing = await prisma.assignmentPlan.findUnique({
    where: { userId_assignmentId: { userId, assignmentId } },
  });
  if (existing) {
    const steps = parseSavedSteps(existing.steps, existing.totalMinutes);
    if (steps !== null && existing.inputHash === inputHash) {
      return { ok: true, steps, totalMinutes: existing.totalMinutes, cached: true };
    }
  }

  if (beforeAiCall) {
    const reserve = await beforeAiCall();
    if (!reserve.allowed) {
      return {
        ok: false,
        dailyLimitReached: true,
        limit: reserve.limit,
        retryAfterSeconds: reserve.retryAfterSeconds,
      };
    }
  }

  // hoursAvailable is forced null: the plan is a full assignment estimate;
  // tonight's budget is sliced off the answer downstream.
  const result: PlanResult = await planAssignment(
    { ...input, hoursAvailable: null },
    userId,
  );
  if (!result.ok) {
    // Nothing is written on failure, so a previously saved plan for this
    // assignment keeps its row and keeps feeding the ranking hours.
    return result;
  }

  const totalMinutes = result.steps.reduce((sum, step) => sum + step.minutes, 0);
  try {
    await prisma.assignmentPlan.upsert({
      where: { userId_assignmentId: { userId, assignmentId } },
      create: { userId, assignmentId, steps: result.steps, totalMinutes, inputHash },
      update: { steps: result.steps, totalMinutes, inputHash },
    });
  } catch {
    // A paid-for answer is never thrown away because the save failed.
    console.error("plan-cache: could not save a plan");
  }
  return { ok: true, steps: result.steps, totalMinutes, cached: false };
}

// The total the plan predicts is the hours the ranking divides each item's
// share by, and the steps are what "Spread it out" packs into evenings. One
// query for all of the student's plans; a row is only a valid estimate while
// its hash still matches the assignment, which the loader checks against its
// own input hash. Items without a matching plan stay absent or untrusted in
// the map, and a steps blob that no longer parses keeps the estimate but
// carries no steps.
export async function savedPlanHours(userId: string): Promise<Map<string, SavedPlanHours>> {
  const rows = await prisma.assignmentPlan.findMany({
    where: { userId },
    select: { assignmentId: true, totalMinutes: true, inputHash: true, steps: true },
  });
  return new Map(
    rows.map((row) => [
      row.assignmentId,
      { totalMinutes: row.totalMinutes, inputHash: row.inputHash, steps: parseSavedSteps(row.steps, row.totalMinutes) },
    ]),
  );
}

export async function getSavedPlan(userId: string, assignmentId: string): Promise<SavedPlan | null> {
  const row = await prisma.assignmentPlan.findUnique({
    where: { userId_assignmentId: { userId, assignmentId } },
  });
  if (row === null) {
    return null;
  }
  const steps = parseSavedSteps(row.steps, row.totalMinutes);
  if (steps === null) {
    return null;
  }
  return { steps, totalMinutes: row.totalMinutes, inputHash: row.inputHash };
}
