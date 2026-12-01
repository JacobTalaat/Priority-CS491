import { describeFinalExamResult, type FinalExamLetterResult, type FinalExamResult } from "./final-exam-solver";
import {
  describeRemainingWorkResult,
  type RemainingWorkLetterResult,
  type RemainingWorkResult,
} from "./remaining-work-solver";
import type { CategoryBreakdown } from "./grade-engine";
import type { UnsupportedReason, WeightedGradeResult } from "./weighted-grade";

// The student is at NJIT, so due dates read in campus time.
const dueFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  month: "short",
  day: "numeric",
});

// A term's end reads as a short campus date without the weekday, e.g. "Dec 18".
const termEndFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
});

const percentFormatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const pointsFormatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });

export function formatPercent(value: number): string {
  return `${percentFormatter.format(value)}%`;
}

const UNSUPPORTED_REASONS: Record<UnsupportedReason, string> = {
  "unsupported-rule": "This class has a grading rule (like a dropped score, curve, or late penalty) that Priority can't grade yet.",
  "negative-score": "A grade below zero is stored for this class.",
  "non-finite-result": "The grade math didn't produce a usable number.",
};

// The big number at the top of the class page, plus a sentence when there is no number.
export function gradeSummary(grade: WeightedGradeResult): { headline: string; detail: string | null } {
  if (grade.status === "calculated") {
    return { headline: formatPercent(grade.percentage), detail: null };
  }
  if (grade.status === "insufficient-data") {
    return { headline: "No grade yet", detail: "Nothing in this class is graded enough to work out a grade." };
  }
  return {
    headline: "Can't work out a grade",
    detail: UNSUPPORTED_REASONS[grade.reason] ?? "This class uses a grading rule Priority can't calculate.",
  };
}

// The context under the grade while part of the course is still to be graded,
// e.g. "27.3 of 100 points earned so far", "64% of the course graded so far",
// "Best you can still finish with: 63.3% (D)". Null once everything is graded,
// when the earned grade and the average are the same.
export function progressSummary(progress: {
  earned: number;
  graded: number;
  best: number;
  bestLetter: string | null;
}): {
  graded: number;
  earnedLine: string;
  gradedLine: string;
  bestLine: string;
  bestText: string;
  bestLetter: string | null;
} | null {
  if (progress.graded >= 100) {
    return null;
  }
  const best = `Best you can still finish with: ${formatPercent(progress.best)}`;
  return {
    graded: progress.graded,
    earnedLine: `${pointsFormatter.format(progress.earned)} of 100 points earned so far`,
    gradedLine: `${formatPercent(progress.graded)} of the course graded so far`,
    bestLine: progress.bestLetter ? `${best} (${progress.bestLetter})` : best,
    // The same line in parts, so the page can color the letter.
    bestText: best,
    bestLetter: progress.bestLetter,
  };
}

// One category line in the breakdown, e.g. "81% · 81 of 100 points · 2 graded, 1 to go".
// A null percentage means no graded points to divide by, but bonus points can
// still have been earned there.
// Under a weighted grade: whose weights these are. A syllabus read is asked
// to be checked, since the AI read it and nobody confirmed it by hand.
export function weightedNote(source: "student" | "canvas" | "syllabus" | null): string {
  if (source === "syllabus") {
    return "Weights read from your Canvas syllabus. Check they match.";
  }
  if (source === "canvas") {
    return "Weighted by your professor's Canvas weights.";
  }
  return "Weighted by the grade setup you confirmed.";
}

export function categoryLine(category: CategoryBreakdown): string {
  if (category.percentage === null) {
    if (category.pointsEarned > 0) {
      const parts = [
        `${pointsFormatter.format(category.pointsEarned)} bonus points`,
        category.ungradedCount > 0
          ? `${category.gradedCount} graded, ${category.ungradedCount} to go`
          : `${category.gradedCount} graded`,
      ];
      return parts.join(" · ");
    }
    return category.ungradedCount > 0
      ? `Nothing graded yet · ${category.ungradedCount} to go`
      : "No assignments in this category";
  }
  const parts = [
    formatPercent(category.percentage),
    `${pointsFormatter.format(category.pointsEarned)} of ${pointsFormatter.format(category.pointsPossible)} points`,
  ];
  parts.push(category.ungradedCount > 0 ? `${category.gradedCount} graded, ${category.ungradedCount} to go` : `${category.gradedCount} graded`);
  return parts.join(" · ");
}

export function scoreText(grade: { score: number | null } | null, pointsPossible: number): string {
  if (!grade || grade.score === null) {
    return "Not graded";
  }
  const score = pointsFormatter.format(grade.score);
  return pointsPossible > 0 ? `${score} / ${pointsFormatter.format(pointsPossible)}` : `${score} pts`;
}

export function dueText(dueAt: string | null, hasDueDate: boolean): string {
  if (!hasDueDate || !dueAt) {
    return "No due date";
  }
  const date = new Date(dueAt);
  return Number.isNaN(date.getTime()) ? "No due date" : `Due ${dueFormatter.format(date)}`;
}

// The campus day a class's term ends on, e.g. "Dec 18"; empty without a date.
export function termEndText(termEndsAt: string | null): string {
  if (!termEndsAt) {
    return "";
  }
  const date = new Date(termEndsAt);
  return Number.isNaN(date.getTime()) ? "" : termEndFormatter.format(date);
}

// "Worth 20% of your grade"; nothing when the assignment sits outside the grading math.
export function shareText(share: number | null | undefined): string | null {
  if (share === null || share === undefined) {
    return null;
  }
  return `Worth ${formatPercent(share)} of your grade`;
}

export type FinalExamRow = { letter: string; sentence: string; badge: string };

// One row per letter the solver answered, worded by the solver itself so the page and any
// other client say exactly the same thing.
export function finalExamRows(finalExam: FinalExamResult): FinalExamRow[] {
  if (finalExam.status !== "solved") {
    return [];
  }
  return finalExam.results.map((result) => ({
    letter: result.letter,
    sentence: describeFinalExamResult(result, finalExam.otherWorkPending),
    badge: finalExamBadge(result),
  }));
}

function finalExamBadge(result: FinalExamLetterResult): string {
  switch (result.status) {
    case "needed":
      return `Need ${formatPercent(result.percent)}`;
    case "secured":
      return "Secured";
    case "out-of-reach":
      return "Out of reach";
    case "unknown":
      return "Can't tell yet";
  }
}

// When an A (or the lowest A the setup has, like A-) can't be reached, say so up front and
// point at the best letter that still can be, so the news comes with something to aim for.
export function finalExamOutOfReachNotice(finalExam: FinalExamResult): string | null {
  if (finalExam.status !== "solved") {
    return null;
  }
  const a = finalExam.results.find((result) => /^A/.test(result.letter));
  if (!a || a.status !== "out-of-reach") {
    return null;
  }
  const headline = describeFinalExamResult(a, finalExam.otherWorkPending);
  const reachable = finalExam.results.find((result) => result.status === "needed" || result.status === "secured");
  return reachable ? `${headline} ${describeFinalExamResult(reachable, finalExam.otherWorkPending)}` : headline;
}

// The one line the finals strip shows for a class, worded by the solver itself
// so it can never say a number the class page wouldn't. A weighted category
// with weight but no assignment with points mapped into it stands for grade
// math that can still move a lot, so the line reports that instead of any
// figure. Otherwise: the highest letter still needed (A before B before C),
// else the best secured one, else the lowest letter's out-of-reach sentence,
// else the unknown one — with a lower secured letter named alongside a needed
// one, since the needed score is only worth chasing for the letters above it.
// A refused question shows the solver's own explanation; fixInSetup marks the
// refusals that picking or counting the final on the grade setup page would
// fix.
export type FinalsStripLine = { sentence: string; fixInSetup: boolean };

export function finalsStripLine(finalExam: FinalExamResult, missingCategories: string[] = []): FinalsStripLine {
  if (finalExam.status !== "solved") {
    return {
      sentence: describeFinalExamResult(finalExam),
      fixInSetup: finalExam.status === "no-final" || finalExam.status === "final-not-counted",
    };
  }
  if (missingCategories.length > 0) {
    const names =
      missingCategories.length === 1
        ? missingCategories[0]
        : `${missingCategories.slice(0, -1).join(", ")} and ${missingCategories[missingCategories.length - 1]}`;
    return {
      sentence: `${names} ${missingCategories.length === 1 ? "has" : "have"} no assignments counted yet, so there's no reliable number for the final.`,
      fixInSetup: false,
    };
  }
  if (finalExam.results.length === 0) {
    return { sentence: describeFinalExamResult(finalExam), fixInSetup: false };
  }
  const needed = finalExam.results.find((result) => result.status === "needed");
  if (needed) {
    // A secured letter below the needed one rides along: its sentence's own
    // condition is already said once, so the clause stays bare.
    const securedBelow = finalExam.results
      .slice(finalExam.results.indexOf(needed) + 1)
      .find((result) => result.status === "secured");
    return {
      sentence:
        describeFinalExamResult(needed, finalExam.otherWorkPending) +
        (securedBelow ? ` ${securedBelow.letter} is already secured.` : ""),
      fixInSetup: false,
    };
  }
  const secured = finalExam.results.find((result) => result.status === "secured");
  if (secured) {
    return { sentence: describeFinalExamResult(secured, finalExam.otherWorkPending), fixInSetup: false };
  }
  // The lowest letter with the bad news is the last in the A, B, C order.
  const outOfReach = finalExam.results.filter((result) => result.status === "out-of-reach");
  if (outOfReach.length > 0) {
    const lowest = outOfReach[outOfReach.length - 1];
    return { sentence: describeFinalExamResult(lowest, finalExam.otherWorkPending), fixInSetup: false };
  }
  const unknown = finalExam.results[finalExam.results.length - 1];
  return { sentence: describeFinalExamResult(unknown), fixInSetup: false };
}

export type RemainingWorkRow = { letter: string; sentence: string; badge: string };

// One row per letter the remaining-work solver answered, worded by the solver
// itself so the page and any other client say exactly the same thing.
export function remainingWorkRows(remainingWork: RemainingWorkResult): RemainingWorkRow[] {
  if (remainingWork.status !== "solved") {
    return [];
  }
  return remainingWork.results.map((result) => ({
    letter: result.letter,
    sentence: describeRemainingWorkResult(result),
    badge: remainingWorkBadge(result),
  }));
}

function remainingWorkBadge(result: RemainingWorkLetterResult): string {
  switch (result.status) {
    case "needed":
      return `Need ${formatPercent(result.percent)}`;
    case "secured":
      return "Secured so far";
    case "out-of-reach":
      return "Out of reach";
    case "unknown":
      return "Can't tell yet";
  }
}

// When an A (or the lowest A the setup has, like A-) can't be reached, say so up front and
// point at the best letter that still can be, so the news comes with something to aim for.
export function remainingWorkOutOfReachNotice(remainingWork: RemainingWorkResult): string | null {
  if (remainingWork.status !== "solved") {
    return null;
  }
  const a = remainingWork.results.find((result) => /^A/.test(result.letter));
  if (!a || a.status !== "out-of-reach") {
    return null;
  }
  const headline = describeRemainingWorkResult(a);
  const reachable = remainingWork.results.find((result) => result.status === "needed" || result.status === "secured");
  return reachable ? `${headline} ${describeRemainingWorkResult(reachable)}` : headline;
}

// Names what the average applies to: the one assignment left by its title,
// otherwise the count. Work that is past due but ungraded is still in here,
// so it reads "ungraded", never "upcoming".
export function remainingWorkCountLine(remainingWork: RemainingWorkResult): string | null {
  if (remainingWork.status !== "solved") {
    return null;
  }
  if (remainingWork.count === 1 && remainingWork.singleTitle) {
    return `${remainingWork.singleTitle} is the only ungraded assignment left.`;
  }
  if (remainingWork.count === 0) {
    return "No ungraded assignments are counted yet.";
  }
  return `${remainingWork.count} ungraded assignments left.`;
}

// Says which categories hold weight no counted assignment carries yet, so the
// average is read as covering them too.
export function remainingWorkMissingLine(remainingWork: RemainingWorkResult): string | null {
  if (remainingWork.status !== "solved" || remainingWork.missingCategories.length === 0) {
    return null;
  }
  const names = remainingWork.missingCategories;
  if (names.length === 1) {
    return `${names[0]} has no assignments counted yet; it's counted at the same average.`;
  }
  const joined =
    names.length === 2
      ? `${names[0]} and ${names[1]}`
      : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${joined} have no assignments counted yet; they're counted at the same average.`;
}

// The one-line statement of what the answer assumes, kept beside the numbers.
export const REMAINING_WORK_ASSUMPTIONS =
  "Assumes the same average on everything left; assignments not posted yet inside a posted category aren't counted; extra credit is left out.";
