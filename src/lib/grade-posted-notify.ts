import { prisma } from "@/lib/prisma";
import { gradePostedMessage } from "@/lib/notification-messages";
import { sendToUser } from "@/lib/notify";
import {
  parseSavedSetup,
  withFinalExamCategory,
  type SavedGradeSetupRow,
} from "@/lib/grade-setup";
import { calculateCourseGrade } from "@/lib/grade-engine";
import { letterForGrade } from "@/lib/letter-grade";

// A grade older than this is history, not news: the sync that detected it ran
// long ago or it predates the feature, so it is claimed without a push.
export const GRADE_PUSH_FRESH_MS = 12 * 60 * 60 * 1000;
// A regrade burst must never fan out into an unbounded push storm.
export const GRADE_PUSH_MAX_PER_RUN = 3;

export type GradePostedEventRow = {
  id: string;
  score: number;
  postedAt: Date;
  assignment: {
    id: string;
    title: string;
    pointsPossible: number | null;
    course: { id: string; name: string };
  };
};

type LetterCourseRow = {
  id: string;
  gradeSetup: SavedGradeSetupRow;
  assignments: { id: string; pointsPossible: number; grade: { score: number | null } | null }[];
};

// The current letter of the course — computed twice against the stored
// grades, once as they stand and once with this event's assignment left
// ungraded — when the two differ, and null when they do not or when nothing
// can be trusted: a course without a saved setup, a stored score that no
// longer equals the event's score, or a grade the engines refuse or cannot
// compute (an unsupported rule, insufficient data). It answers with the same
// math the class page answers with (parseSavedSetup, withFinalExamCategory,
// the engine choice and the saved cutoffs), so a push can never disagree
// with it.
export function changedLetterForEvent(
  event: GradePostedEventRow,
  course: LetterCourseRow,
): string | null {
  const savedSetup = parseSavedSetup(course.gradeSetup);
  if (!savedSetup) {
    return null;
  }
  const setup = withFinalExamCategory(savedSetup);
  const assignments = course.assignments.map((assignment) => ({
    id: assignment.id,
    pointsPossible: assignment.pointsPossible,
    grade: assignment.grade,
  }));
  const graded = assignments.find((assignment) => assignment.id === event.assignment.id);
  if (!graded) {
    return null;
  }
  const stored = graded.grade?.score;
  if (typeof stored !== "number" || !Number.isFinite(stored) || stored !== event.score) {
    return null;
  }
  const nowLetter = letterForGrade(calculateCourseGrade(setup, assignments).grade, setup.cutoffs);
  if (nowLetter === null) {
    return null;
  }
  const without = assignments.map((assignment) =>
    assignment.id === event.assignment.id ? { ...assignment, grade: null } : assignment,
  );
  const withoutLetter = letterForGrade(calculateCourseGrade(setup, without).grade, setup.cutoffs);
  if (withoutLetter === null || withoutLetter === nowLetter) {
    return null;
  }
  return nowLetter;
}

// The letter clause per event, keyed by event id. One event failing to compute
// a letter leaves only its own clause out; the push still goes with today's body.
export function changedLettersForEvents(
  events: readonly GradePostedEventRow[],
  courses: readonly LetterCourseRow[],
): Map<string, string | null> {
  const coursesById = new Map(courses.map((course) => [course.id, course]));
  const letters = new Map<string, string | null>();
  for (const event of events) {
    const course = coursesById.get(event.assignment.course.id);
    if (!course) {
      continue;
    }
    try {
      letters.set(event.id, changedLetterForEvent(event, course));
    } catch {
      letters.set(event.id, null);
    }
  }
  return letters;
}

// One extra query loads everything the letter math needs about every course
// the events name, for the whole run at once, never one per event, and only
// for events that could actually be sent. The query races a timer that is
// always cleared, so a stalled query cannot hold the delivery up for long:
// past the bound the race rejects, which reads as no clause at all. A late
// result or a late rejection is ignored — Promise.race has already attached
// handlers to it, so it can never surface as an unhandled rejection.
const LETTER_QUERY_BOUND_MS = 2_000;

async function changedLetters(
  userId: string,
  events: readonly GradePostedEventRow[],
): Promise<Map<string, string | null>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const bound = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("letter query exceeded its bound")), LETTER_QUERY_BOUND_MS);
    });
    const courses = await Promise.race([
      prisma.course.findMany({
        where: {
          userId,
          isCurrent: true,
          id: { in: [...new Set(events.map((event) => event.assignment.course.id))] },
        },
        select: {
          id: true,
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
            select: { id: true, pointsPossible: true, grade: { select: { score: true } } },
            orderBy: [{ title: "asc" }, { id: "asc" }],
          },
        },
      }),
      bound,
    ]);
    return changedLettersForEvents(events, courses);
  } catch {
    return new Map();
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

// Delivery is at-most-once: a duplicate grade push would read as a wrong grade,
// a rare missed one just reads as no push. Everything pending is claimed before
// a single send, so two overlapping runs can never both push the same grade.
export async function deliverGradePostedNotifications(
  userId: string,
  now: Date = new Date(),
): Promise<{ attempted: number; suppressed: number }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { notifyGradePosted: true },
  });
  const allowed = user?.notifyGradePosted === true;
  const events = await prisma.gradePostedEvent.findMany({
    where: { userId, notifiedAt: null },
    orderBy: { postedAt: "desc" },
    select: {
      id: true,
      score: true,
      postedAt: true,
      assignment: {
        select: {
          id: true,
          title: true,
          pointsPossible: true,
          course: { select: { id: true, name: true } },
        },
      },
    },
  });
  // The letter work runs before anything is claimed: a claim marks an event
  // handled, so any await sitting between a claim and its send risks losing
  // the push to a process kill. Only the events that could be selected are
  // computed — fresh, newest first, up to the run limit — and the work is
  // bounded, so a stalled query cannot hold the claim loop hostage. If a
  // concurrent run claims one of them meanwhile, that event is not selected
  // here and a different one may take its place carrying no clause at all.
  const cutoff = now.getTime() - GRADE_PUSH_FRESH_MS;
  const candidates = (allowed ? events.filter((event) => event.postedAt.getTime() >= cutoff) : []).slice(
    0,
    GRADE_PUSH_MAX_PER_RUN,
  );
  const letters =
    candidates.length > 0
      ? await changedLetters(userId, candidates)
      : new Map<string, string | null>();
  const claimed: Array<(typeof events)[number]> = [];
  for (const event of events) {
    const claim = await prisma.gradePostedEvent.updateMany({
      where: { id: event.id, notifiedAt: null },
      data: { notifiedAt: now },
    });
    if (claim.count === 1) {
      claimed.push(event);
    }
  }
  const fresh = claimed.filter((event) => event.postedAt.getTime() >= cutoff);
  const selected = (allowed ? fresh : []).slice(0, GRADE_PUSH_MAX_PER_RUN);
  await Promise.all(
    selected.map((event) =>
      sendToUser(
        userId,
        gradePostedMessage({
          courseId: event.assignment.course.id,
          assignmentTitle: event.assignment.title,
          courseName: event.assignment.course.name,
          score: event.score,
          pointsPossible: event.assignment.pointsPossible,
          letter: letters.get(event.id) ?? null,
        }),
      ),
    ),
  );
  return { attempted: selected.length, suppressed: claimed.length - selected.length };
}
