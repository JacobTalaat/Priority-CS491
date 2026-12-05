import { NextResponse } from "next/server";
import { getUserFromRequest, unauthorized } from "@/lib/auth";
import { PLAN_MAX_HOURS, PLAN_MIN_HOURS } from "@/lib/plan-steps";
import { getOrCreatePlan, getSavedPlan, parseSavedSteps, planInputHash } from "@/lib/plan-cache";
import { NO_PLAN_ERROR } from "@/lib/plan-messages";
import { DAILY_LIMITS, dailyLimitMessage, dailyUseClaim } from "@/lib/ai-daily-limit";
import { prisma } from "@/lib/prisma";
import type { PlanInput, PlanStep } from "@/lib/plan-steps";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ assignmentId: string }> };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function loadAssignment(userId: string, assignmentId: string) {
  return prisma.assignment.findFirst({
    where: { id: assignmentId, course: { userId, isCurrent: true } },
    select: {
      title: true,
      description: true,
      dueAt: true,
      hasDueDate: true,
      pointsPossible: true,
    },
  });
}

function currentPlanHash(
  assignment: NonNullable<Awaited<ReturnType<typeof loadAssignment>>>,
): string {
  return planInputHash({
    title: assignment.title,
    description: assignment.description,
    dueAt: assignment.dueAt,
    hasDueDate: assignment.hasDueDate,
    pointsPossible: assignment.pointsPossible,
    hoursAvailable: null,
  });
}

// Tonight's part of the plan: steps in order while the running total fits the
// budget, always keeping the first step so there is somewhere to start
// tonight even when it alone overruns.
function sliceForTonight(steps: readonly PlanStep[], hoursAvailable: number): PlanStep[] {
  const budgetMinutes = hoursAvailable * 60;
  const tonight: PlanStep[] = [];
  let total = 0;
  for (const step of steps) {
    if (tonight.length > 0 && total + step.minutes > budgetMinutes) {
      break;
    }
    total += step.minutes;
    tonight.push(step);
  }
  return tonight;
}

export async function POST(request: Request, context: RouteContext) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return unauthorized();
  }

  // The body is optional: an empty body plans without a tonight-hours limit.
  let body: Record<string, unknown> = {};
  const raw = await request.text();
  if (raw.trim() !== "") {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }
    if (!isPlainObject(parsed)) {
      return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
    }
    body = parsed;
  }

  let hoursAvailable: number | null = null;
  const rawHours = body.hoursAvailable;
  if (rawHours !== undefined) {
    if (
      typeof rawHours !== "number" ||
      !Number.isFinite(rawHours) ||
      rawHours < PLAN_MIN_HOURS ||
      rawHours > PLAN_MAX_HOURS
    ) {
      return NextResponse.json(
        { error: "Send hoursAvailable as a number of hours between 0.5 and 12." },
        { status: 400 },
      );
    }
    hoursAvailable = rawHours;
  }

  const { assignmentId } = await context.params;
  const assignment = await loadAssignment(user.id, assignmentId);
  if (!assignment) {
    return NextResponse.json({ error: "Assignment not found." }, { status: 404 });
  }

  const input: PlanInput = {
    title: assignment.title,
    description: assignment.description,
    dueAt: assignment.dueAt,
    hasDueDate: assignment.hasDueDate,
    pointsPossible: assignment.pointsPossible,
    hoursAvailable,
  };

  // Only the request whose getOrCreatePlan actually reaches the AI reserves:
  // the callback runs after the cache miss, and only inside the single-flight
  // leader, so a cache hit and a follower ride along for free. Our own AI
  // failures hand the use back through the same claim.
  const claim = dailyUseClaim(user.id, "plan");
  const result = await getOrCreatePlan(user.id, assignmentId, input, claim.reserve);
  if (!result.ok) {
    // A used-up daily quota is the student's own meter (429); a used-up
    // monthly budget is an app state (503); every other AI failure is
    // upstream (502). Our failures (quota refusals excepted) are free.
    if ("dailyLimitReached" in result) {
      return NextResponse.json(
        { error: dailyLimitMessage("plan"), limit: DAILY_LIMITS.plan },
        { status: 429, headers: { "Retry-After": String(result.retryAfterSeconds) } },
      );
    }
    await claim.refund();
    return NextResponse.json({ error: result.error }, { status: result.capReached ? 503 : 502 });
  }

  // The saved plan covers the whole assignment; tonight's hours only slice it.
  const steps = hoursAvailable === null ? result.steps : sliceForTonight(result.steps, hoursAvailable);
  const totalMinutes = steps.reduce((sum, step) => sum + step.minutes, 0);
  return NextResponse.json({
    steps,
    totalMinutes,
    planTotalMinutes: result.totalMinutes,
    remainingSteps: result.steps.length - steps.length,
    cached: result.cached,
  });
}

export async function GET(request: Request, context: RouteContext) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return unauthorized();
  }

  const { assignmentId } = await context.params;
  const assignment = await loadAssignment(user.id, assignmentId);
  if (!assignment) {
    return NextResponse.json({ error: "Assignment not found." }, { status: 404 });
  }

  const saved = await getSavedPlan(user.id, assignmentId);
  if (!saved) {
    return NextResponse.json({ error: NO_PLAN_ERROR }, { status: 404 });
  }
  // The same comparison the ranking makes: the saved plan is only current
  // while its hash still matches the assignment as it stands now.
  const current = saved.inputHash === currentPlanHash(assignment);
  return NextResponse.json({
    steps: saved.steps,
    totalMinutes: saved.totalMinutes,
    cached: true,
    current,
  });
}

export async function PATCH(request: Request, context: RouteContext) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return unauthorized();
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }
  if (!isPlainObject(body) || !Array.isArray(body.steps)) {
    return NextResponse.json({ error: "Send steps as an array." }, { status: 400 });
  }
  const steps = parseSavedSteps(body.steps);
  if (steps === null) {
    return NextResponse.json({ error: "Plan steps must contain 3 to 7 valid steps." }, { status: 400 });
  }

  const { assignmentId } = await context.params;
  const assignment = await loadAssignment(user.id, assignmentId);
  if (!assignment) {
    return NextResponse.json({ error: "Assignment not found." }, { status: 404 });
  }
  const saved = await getSavedPlan(user.id, assignmentId);
  if (!saved) {
    return NextResponse.json({ error: NO_PLAN_ERROR }, { status: 404 });
  }

  const totalMinutes = steps.reduce((sum, step) => sum + step.minutes, 0);
  const updated = await prisma.assignmentPlan.updateMany({
    where: { userId: user.id, assignmentId },
    data: { steps, totalMinutes },
  });
  if (updated.count === 0) {
    return NextResponse.json({ error: NO_PLAN_ERROR }, { status: 404 });
  }

  return NextResponse.json({
    steps,
    totalMinutes,
    cached: true,
    current: saved.inputHash === currentPlanHash(assignment),
  });
}
