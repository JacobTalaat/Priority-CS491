import { prisma } from "@/lib/prisma";
import { assignmentShares } from "@/lib/grade-share";
import { parseSavedSetup, withFinalExamCategory, type GradeSetupPayload } from "@/lib/grade-setup";
import { calculateCourseGrade } from "@/lib/grade-engine";
import { BOUNDARY_TOLERANCE, letterBoundary, type LetterBoundary } from "@/lib/letter-boundary";
import { nyDayOf } from "@/lib/ny-day";
import { rankOpenWork, type OpenWorkItem, type RankedItem } from "@/lib/ranking";
import { planInputHash, savedPlanHours, type SavedPlanHours } from "@/lib/plan-cache";

// A saved plan's total is the work estimate for its assignment — but only
// while the row's hash still matches the assignment's current inputs. A plan
// whose hash does not match (Canvas changed the title, description or points
// and no new AI call has been made) is not the assignment's plan, so the
// item lives on honest defaults until a new plan replaces it.

const openWorkCourseSelect = {
  id: true,
  name: true,
  gradeSetup: {
    select: {
      categories: true,
      assignmentMappings: true,
      finalExamWeight: true,
      cutoffs: true,
      classDetails: true,
      unsupportedRules: true,
    },
  },
  assignments: {
    select: {
      id: true,
      title: true,
      description: true,
      htmlUrl: true,
      dueAt: true,
      hasDueDate: true,
      pointsPossible: true,
      grade: { select: { score: true, submittedAt: true, excused: true } },
    },
  },
} as const;

export async function loadOpenWork(userId: string, now: Date): Promise<RankedItem[]> {
  const courses = await prisma.course.findMany({
    where: { userId, isCurrent: true },
    select: openWorkCourseSelect,
  });

  const assignmentIds = courses.flatMap((course) => course.assignments.map((assignment) => assignment.id));
  const nyToday = nyDayOf(now);
  // Only current assignments can affect Today. Done stays done until undone;
  // a skip only hides the item for the New York day it was skipped on.
  const states =
    assignmentIds.length === 0
      ? []
      : await prisma.itemState.findMany({
          where: {
            userId,
            assignmentId: { in: assignmentIds },
            OR: [{ status: "done" }, { status: "skipped", skippedDay: nyToday }],
          },
          select: { assignmentId: true, status: true, skippedDay: true },
        });
  // One more whole-state query, never one per item. A failing plan query must
  // not take Today down with it: the list still ranks on its other signals.
  let plansByAssignmentId: Map<string, SavedPlanHours>;
  try {
    plansByAssignmentId = await savedPlanHours(userId, assignmentIds);
  } catch {
    console.error("ranking: saved plan hours unavailable");
    plansByAssignmentId = new Map();
  }
  const doneIds = new Set<string>();
  const skippedTodayIds = new Set<string>();
  for (const state of states) {
    if (state.status === "done") {
      doneIds.add(state.assignmentId);
    } else if (state.status === "skipped" && state.skippedDay === nyToday) {
      skippedTodayIds.add(state.assignmentId);
    }
  }

  const items: OpenWorkItem[] = [];
  const boundariesByAssignmentId = new Map<string, LetterBoundary | null>();
  for (const course of courses) {
    const savedSetup = parseSavedSetup(course.gradeSetup);
    // The grade route folds a picked final's weight into its own category, and
    // the ranking must read the same normalized setup or its shares would mark
    // the counted final as unknown and its boundary check would bail early.
    const setup = savedSetup ? withFinalExamCategory(savedSetup) : null;
    const assignments = course.assignments.map((assignment) => ({
      id: assignment.id,
      pointsPossible: assignment.pointsPossible,
      grade: assignment.grade,
    }));
    const shares = new Map(
      assignmentShares(setup, assignments).map((entry) => [entry.assignmentId, entry.share]),
    );
    const candidateAssignmentIds = new Set<string>();

    for (const assignment of course.assignments) {
      const score = assignment.grade?.score;
      const graded = typeof score === "number" && Number.isFinite(score);
      // A graded assignment is done, but so is one the student already handed
      // in and is waiting on, or one the teacher excused: none of those is
      // something the student can act on.
      const handedIn = Boolean(assignment.grade?.submittedAt);
      const excused = assignment.grade?.excused === true;
      if (graded || handedIn || excused) {
        continue;
      }
      if (doneIds.has(assignment.id) || skippedTodayIds.has(assignment.id)) {
        continue;
      }
      // The equal hash the plan route would compute for this assignment right
      // now decides whether the saved plan still describes it.
      const plan = plansByAssignmentId.get(assignment.id);
      const currentHash = planInputHash({
        title: assignment.title,
        description: assignment.description ?? null,
        dueAt: assignment.dueAt,
        hasDueDate: assignment.hasDueDate,
        pointsPossible: assignment.pointsPossible,
        hoursAvailable: null,
      });
      const hours =
        plan !== undefined && plan.inputHash === currentHash ? plan.totalMinutes / 60 : null;
      items.push({
        assignmentId: assignment.id,
        courseId: course.id,
        courseName: course.name,
        title: assignment.title,
        htmlUrl: assignment.htmlUrl,
        dueAt: assignment.hasDueDate && assignment.dueAt ? assignment.dueAt : null,
        share: shares.get(assignment.id) ?? null,
        hours,
        graded,
      });
      candidateAssignmentIds.add(assignment.id);
    }
    collectBoundaries(setup, assignments, shares, boundariesByAssignmentId, candidateAssignmentIds);
  }

  // The flag is merged after ranking: it describes risk, not urgency, so it
  // must not be able to bend the order or the score.
  const ranked = rankOpenWork(items, now);
  return ranked.map((entry) => ({
    ...entry,
    boundary:
      entry.share !== null && Number.isFinite(entry.share) && entry.share > 0
        ? (boundariesByAssignmentId.get(entry.assignmentId) ?? null)
        : null,
  }));
}

// An item can only carry a letter flag when the course's grade is a real
// "calculated" number from the same calculation the grade route makes, and
// when the setup has nothing that would make the percentage provisional. An
// unsupported rule refuses the grade outright, so no flag can be trusted.
// A final exam weight held outside the categories means a chunk of the grade is
// still ungraded, so no cutoff flag can be trusted yet; a setup without cutoffs
// gives letterBoundary nothing to work with either way.
function collectBoundaries(
  setup: GradeSetupPayload | null,
  assignments: readonly { id: string; pointsPossible: number; grade: { score: number | null } | null }[],
  sharesById: Map<string, number | null>,
  out: Map<string, LetterBoundary | null>,
  candidateAssignmentIds: ReadonlySet<string>,
): void {
  if (candidateAssignmentIds.size === 0) {
    return;
  }
  const gradeOf = (rows: typeof assignments) => calculateCourseGrade(setup, rows).grade;
  const grade = gradeOf(assignments);
  if (grade.status !== "calculated" || !setup || setup.finalExamWeight > 0 || !setup.cutoffs) {
    return;
  }
  // What the grade would be if this one item were scored, asked of the same engine:
  // the course being near a cutoff does not mean this item can carry it across.
  const gradeIfScored = (assignmentId: string, score: (pointsPossible: number) => number): number | null => {
    const rows = assignments.map((row) =>
      row.id === assignmentId ? { ...row, grade: { score: score(row.pointsPossible) } } : row,
    );
    const result = gradeOf(rows);
    return result.status === "calculated" ? result.percentage : null;
  };
  for (const [assignmentId, share] of sharesById) {
    if (
      !candidateAssignmentIds.has(assignmentId) ||
      typeof share !== "number" ||
      !Number.isFinite(share) ||
      share <= 0
    ) {
      continue;
    }
    const boundary = letterBoundary(grade.percentage, setup.cutoffs);
    if (!boundary) {
      continue;
    }
    // Flag only what is true of this item: at-risk if a zero on it would fall below
    // the cutoff, within-reach if full marks on it would reach the next one.
    const outcome =
      boundary.direction === "at-risk"
        ? gradeIfScored(assignmentId, () => 0)
        : gradeIfScored(assignmentId, (pointsPossible) => pointsPossible);
    const crosses =
      outcome !== null &&
      (boundary.direction === "at-risk"
        ? outcome < boundary.cutoff - BOUNDARY_TOLERANCE
        : outcome >= boundary.cutoff - BOUNDARY_TOLERANCE);
    if (crosses) {
      out.set(assignmentId, boundary);
    }
  }
}
