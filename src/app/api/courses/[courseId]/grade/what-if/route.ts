import { NextResponse } from "next/server";
import { getUserFromRequest, unauthorized } from "@/lib/auth";
import { loadCourseGradeContext } from "@/lib/course-grade-context";
import { computeWhatIfGrade, describeWhatIfRefusal, type WhatIfRefusalReason } from "@/lib/grade-what-if";
import type { LetterTier } from "@/lib/letter-grade";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ courseId: string }> };

type WhatIfResponse = {
  percentage: number;
  letter: string | null;
  letterTier: LetterTier | null;
  otherWorkPending: boolean;
};

type WhatIfErrorResponse = { error: string; reason?: WhatIfRefusalReason };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type WhatIfBodyInput = { assignmentId: string; score: number };

function parseWhatIfBody(body: unknown): { ok: true; data: WhatIfBodyInput } | { ok: false; error: string } {
  if (!isRecord(body)) {
    return { ok: false, error: "Send the what-if as JSON with an assignment and a score." };
  }
  if (typeof body.assignmentId !== "string" || body.assignmentId.length === 0) {
    return { ok: false, error: "Choose the assignment to try a score on." };
  }
  if (typeof body.score !== "number" || !Number.isFinite(body.score)) {
    return { ok: false, error: "Enter a score as a number." };
  }
  return { ok: true, data: { assignmentId: body.assignmentId, score: body.score } };
}

// A stateless what-if: the hypothetical score is substituted in memory and the
// course is only ever read, never written. The saved grade the student already
// has is left entirely to the manual grades route.
export async function POST(
  request: Request,
  context: RouteContext
): Promise<NextResponse<WhatIfResponse | WhatIfErrorResponse>> {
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
  const parsed = parseWhatIfBody(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  const { courseId } = await context.params;
  const loaded = await loadCourseGradeContext(user.id, courseId);
  if (!loaded) {
    return NextResponse.json({ error: "Current course not found." }, { status: 404 });
  }
  const target = loaded.assignments.find((assignment) => assignment.id === parsed.data.assignmentId);
  if (!target) {
    return NextResponse.json({ error: "Assignment not found in this course." }, { status: 404 });
  }

  // The 0-to-pointsPossible range is only checkable when points are gradable;
  // an assignment with no gradable points is refused by the engine below
  // (409 not-gradable), whatever score came in.
  if (
    Number.isFinite(target.pointsPossible) &&
    target.pointsPossible > 0 &&
    (parsed.data.score < 0 || parsed.data.score > target.pointsPossible)
  ) {
    return NextResponse.json(
      { error: `Enter a score from 0 to ${target.pointsPossible}.` },
      { status: 400 },
    );
  }

  const outcome = computeWhatIfGrade({
    setup: loaded.setup,
    assignments: loaded.assignments,
    target,
    score: parsed.data.score,
    cutoffs: loaded.setup?.cutoffs ?? {},
  });
  if (outcome.status === "refused") {
    return NextResponse.json(
      { error: describeWhatIfRefusal(outcome.reason), reason: outcome.reason },
      { status: 409 },
    );
  }

  return NextResponse.json({
    percentage: outcome.percentage,
    letter: outcome.letter,
    letterTier: outcome.letterTier,
    otherWorkPending: outcome.otherWorkPending,
  });
}
