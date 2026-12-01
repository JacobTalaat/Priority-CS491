import { describe, expect, it } from "vitest";
import {
  REMAINING_WORK_ASSUMPTIONS,
  categoryLine,
  dueText,
  finalExamOutOfReachNotice,
  finalExamRows,
  finalsStripLine,
  formatPercent,
  gradeSummary,
  remainingWorkCountLine,
  remainingWorkMissingLine,
  remainingWorkOutOfReachNotice,
  remainingWorkRows,
  scoreText,
  shareText,
  progressSummary,
  termEndText,
  weightedNote,
} from "./class-page";
import { solveFinalExam } from "./final-exam-solver";
import { calculateCourseGrade } from "./grade-engine";
import { buildRemainingWorkCourse } from "./remaining-work-solver";

describe("weightedNote", () => {
  it("says whose weights grade the class", () => {
    expect(weightedNote("syllabus")).toBe("Weights read from your Canvas syllabus. Check they match.");
    expect(weightedNote("canvas")).toBe("Weighted by your professor's Canvas weights.");
    expect(weightedNote("student")).toBe("Weighted by the grade setup you confirmed.");
    expect(weightedNote(null)).toBe("Weighted by the grade setup you confirmed.");
  });
});

describe("gradeSummary", () => {
  it("shows the percentage rounded to one decimal", () => {
    expect(gradeSummary({ status: "calculated", percentage: 87.456 })).toEqual({ headline: "87.5%", detail: null });
  });

  it("explains a class with nothing graded instead of showing 0%", () => {
    expect(gradeSummary({ status: "insufficient-data" })).toEqual({
      headline: "No grade yet",
      detail: "Nothing in this class is graded enough to work out a grade.",
    });
  });

  it("says why a grade can't be worked out", () => {
    expect(gradeSummary({ status: "unsupported", reason: "negative-score" })).toEqual({
      headline: "Can't work out a grade",
      detail: "A grade below zero is stored for this class.",
    });
  });
});

describe("categoryLine", () => {
  const base = { category: "Homework", weight: 40, pointsEarned: 81, pointsPossible: 100, gradedCount: 2 };

  it("shows the percentage, the points, and what's left", () => {
    expect(categoryLine({ ...base, percentage: 81, ungradedCount: 1 })).toBe("81% · 81 of 100 points · 2 graded, 1 to go");
    expect(categoryLine({ ...base, percentage: 81, ungradedCount: 0 })).toBe("81% · 81 of 100 points · 2 graded");
  });

  it("tells nothing graded apart from an empty category", () => {
    const empty = { ...base, percentage: null, pointsEarned: 0, pointsPossible: 0, gradedCount: 0 };
    expect(categoryLine({ ...empty, ungradedCount: 3 })).toBe("Nothing graded yet · 3 to go");
    expect(categoryLine({ ...empty, ungradedCount: 0 })).toBe("No assignments in this category");
  });

  it("shows bonus points earned in a category with no points possible", () => {
    const bonus = { ...base, percentage: null, pointsEarned: 5, pointsPossible: 0, gradedCount: 1 };
    expect(categoryLine({ ...bonus, ungradedCount: 0 })).toBe("5 bonus points · 1 graded");
    expect(categoryLine({ ...bonus, ungradedCount: 2 })).toBe("5 bonus points · 1 graded, 2 to go");
  });
});

describe("scoreText", () => {
  it("shows the score out of the points possible", () => {
    expect(scoreText({ score: 18 }, 20)).toBe("18 / 20");
    expect(scoreText({ score: 17.5 }, 20)).toBe("17.5 / 20");
  });

  it("shows plain points when the assignment has no points possible", () => {
    expect(scoreText({ score: 2 }, 0)).toBe("2 pts");
  });

  it("says not graded when there is no score, including a real 0 not being hidden", () => {
    expect(scoreText(null, 20)).toBe("Not graded");
    expect(scoreText({ score: null }, 20)).toBe("Not graded");
    expect(scoreText({ score: 0 }, 20)).toBe("0 / 20");
  });
});

describe("dueText", () => {
  it("reads the due date in campus time", () => {
    // 03:59 UTC on Oct 12 is 11:59 pm on Oct 11 in New York.
    expect(dueText("2026-10-12T03:59:00Z", true)).toBe("Due Sun, Oct 11");
  });

  it("handles assignments without a due date", () => {
    expect(dueText(null, false)).toBe("No due date");
    expect(dueText("2026-10-12T03:59:00Z", false)).toBe("No due date");
    expect(dueText("not a date", true)).toBe("No due date");
  });
});

describe("shareText and formatPercent", () => {
  it("states an assignment's share of the grade", () => {
    expect(shareText(20)).toBe("Worth 20% of your grade");
    expect(shareText(6.6667)).toBe("Worth 6.7% of your grade");
    expect(shareText(0)).toBe("Worth 0% of your grade");
  });

  it("says nothing for assignments outside the grading math", () => {
    expect(shareText(null)).toBeNull();
    expect(shareText(undefined)).toBeNull();
  });

  it("drops trailing zeros", () => {
    expect(formatPercent(80)).toBe("80%");
  });
});

describe("finalExamRows", () => {
  it("gives one row per letter with the solver's sentence and a short badge", () => {
    expect(
      finalExamRows({
        status: "solved",
        otherWorkPending: false,
        results: [
          { letter: "A", status: "needed", score: 78.5, percent: 78.5 },
          { letter: "B", status: "secured" },
          { letter: "C", status: "unknown" },
        ],
      }),
    ).toEqual([
      { letter: "A", sentence: "You need 78.5% on the final for an A.", badge: "Need 78.5%" },
      { letter: "B", sentence: "You have a B secured even with a 0 on the final.", badge: "Secured" },
      { letter: "C", sentence: "We can't tell yet what you would need on the final for a C.", badge: "Can't tell yet" },
    ]);
  });

  it("is empty when there is nothing solved", () => {
    expect(finalExamRows({ status: "no-final" })).toEqual([]);
    expect(finalExamRows({ status: "already-graded" })).toEqual([]);
  });
});

describe("finalExamOutOfReachNotice", () => {
  it("says an A is out of reach and points at the best letter still possible", () => {
    expect(
      finalExamOutOfReachNotice({
        status: "solved",
        otherWorkPending: true,
        results: [
          { letter: "A", status: "out-of-reach", best: 87.36 },
          { letter: "B", status: "needed", score: 64, percent: 64 },
          { letter: "C", status: "secured" },
        ],
      }),
    ).toBe(
      "An A is out of reach if your other grades stay where they are: a perfect final brings you to 87.3%. " +
        "You need 64% on the final for a B if your other grades stay where they are.",
    );
  });

  it("works for a setup whose A family only has A-", () => {
    expect(
      finalExamOutOfReachNotice({
        status: "solved",
        otherWorkPending: false,
        results: [{ letter: "A-", status: "out-of-reach", best: 85 }],
      }),
    ).toBe("An A- is out of reach: a perfect final brings you to 85%.");
  });

  it("stays quiet while an A is still possible", () => {
    expect(
      finalExamOutOfReachNotice({
        status: "solved",
        otherWorkPending: false,
        results: [
          { letter: "A", status: "needed", score: 95, percent: 95 },
          { letter: "B", status: "secured" },
        ],
      }),
    ).toBeNull();
    expect(finalExamOutOfReachNotice({ status: "no-final" })).toBeNull();
  });
});

describe("progressSummary", () => {
  it("describes a course still being graded: earned so far, share graded, and the best case", () => {
    expect(progressSummary({ earned: 27.32, graded: 64, best: 63.32, bestLetter: "D" })).toEqual({
      graded: 64,
      earnedLine: "27.32 of 100 points earned so far",
      gradedLine: "64% of the course graded so far",
      bestLine: "Best you can still finish with: 63.3% (D)",
      bestText: "Best you can still finish with: 63.3%",
      bestLetter: "D",
    });
  });

  it("leaves the letter out when the class has no scale", () => {
    expect(progressSummary({ earned: 45, graded: 50, best: 95, bestLetter: null })?.bestLine).toBe(
      "Best you can still finish with: 95%",
    );
  });

  it("is null once everything is graded", () => {
    expect(progressSummary({ earned: 88, graded: 100, best: 88, bestLetter: "B" })).toBeNull();
  });
});

describe("remainingWorkRows", () => {
  it("gives one row per letter with the solver's sentence and a short badge", () => {
    expect(
      remainingWorkRows({
        status: "solved",
        results: [
          { letter: "A", status: "needed", percent: 78.5 },
          { letter: "B", status: "secured" },
          { letter: "C", status: "unknown" },
        ],
        count: 2,
        singleTitle: null,
        missingCategories: [],
      }),
    ).toEqual([
      { letter: "A", sentence: "You need to average 78.5% on the rest for an A.", badge: "Need 78.5%" },
      {
        letter: "B",
        sentence: "You keep a B even with a 0 average on everything left so far.",
        badge: "Secured so far",
      },
      { letter: "C", sentence: "We can't tell yet what you would need to average for a C.", badge: "Can't tell yet" },
    ]);
  });

  it("is empty when there is nothing solved", () => {
    expect(remainingWorkRows({ status: "no-remaining" })).toEqual([]);
    expect(remainingWorkRows({ status: "no-cutoffs" })).toEqual([]);
  });
});

describe("remainingWorkOutOfReachNotice", () => {
  it("says an A is out of reach and points at the best letter still possible", () => {
    expect(
      remainingWorkOutOfReachNotice({
        status: "solved",
        results: [
          { letter: "A", status: "out-of-reach", best: 87.36 },
          { letter: "B", status: "needed", percent: 64 },
          { letter: "C", status: "secured" },
        ],
        count: 2,
        singleTitle: null,
        missingCategories: [],
      }),
    ).toBe(
      "An A is out of reach: a perfect average on the rest brings you to 87.3%. " +
        "You need to average 64% on the rest for a B.",
    );
  });

  it("stays quiet while an A is still possible", () => {
    expect(
      remainingWorkOutOfReachNotice({
        status: "solved",
        results: [
          { letter: "A", status: "needed", percent: 95 },
          { letter: "B", status: "secured" },
        ],
        count: 2,
        singleTitle: null,
        missingCategories: [],
      }),
    ).toBeNull();
    expect(remainingWorkOutOfReachNotice({ status: "no-answer" })).toBeNull();
  });
});

describe("remainingWorkCountLine", () => {
  it("names the only assignment left by its title", () => {
    expect(
      remainingWorkCountLine({
        status: "solved",
        results: [{ letter: "B", status: "needed", percent: 80 }],
        count: 1,
        singleTitle: "Midterm 2",
        missingCategories: [],
      }),
    ).toBe("Midterm 2 is the only ungraded assignment left.");
  });

  it("counts the assignments left, overdue ones included", () => {
    expect(
      remainingWorkCountLine({
        status: "solved",
        results: [{ letter: "B", status: "needed", percent: 71.4 }],
        count: 5,
        singleTitle: null,
        missingCategories: [],
      }),
    ).toBe("5 ungraded assignments left.");
  });

  it("reads correctly when only missing categories remain", () => {
    expect(
      remainingWorkCountLine({
        status: "solved",
        results: [{ letter: "B", status: "needed", percent: 75 }],
        count: 0,
        singleTitle: null,
        missingCategories: ["Final"],
      }),
    ).toBe("No ungraded assignments are counted yet.");
  });

  it("is null when there is nothing solved", () => {
    expect(remainingWorkCountLine({ status: "no-remaining" })).toBeNull();
  });

  it("names missing categories and says they are counted at the same average", () => {
    expect(
      remainingWorkMissingLine({
        status: "solved",
        results: [{ letter: "B", status: "needed", percent: 85.8 }],
        count: 1,
        singleTitle: "Homework 2",
        missingCategories: ["Final"],
      }),
    ).toBe("Final has no assignments counted yet; it's counted at the same average.");
    expect(
      remainingWorkMissingLine({
        status: "solved",
        results: [{ letter: "B", status: "needed", percent: 75 }],
        count: 1,
        singleTitle: "Homework 2",
        missingCategories: ["Final", "Labs"],
      }),
    ).toBe("Final and Labs have no assignments counted yet; they're counted at the same average.");
    expect(
      remainingWorkMissingLine({
        status: "solved",
        results: [],
        count: 0,
        singleTitle: null,
        missingCategories: ["Final", "Labs", "Participation"],
      }),
    ).toBe("Final, Labs and Participation have no assignments counted yet; they're counted at the same average.");
    expect(remainingWorkMissingLine({ status: "no-remaining" })).toBeNull();
    expect(
      remainingWorkMissingLine({
        status: "solved",
        results: [],
        count: 1,
        singleTitle: null,
        missingCategories: [],
      }),
    ).toBeNull();
  });
});

describe("REMAINING_WORK_ASSUMPTIONS", () => {
  it("states the assumptions in one short line", () => {
    expect(REMAINING_WORK_ASSUMPTIONS).toBe(
      "Assumes the same average on everything left; assignments not posted yet inside a posted category aren't counted; extra credit is left out.",
    );
  });
});

describe("termEndText", () => {
  it("reads a term end as a campus date in New York time", () => {
    // Midnight EST reads as its own calendar day there.
    expect(termEndText("2026-12-22T05:00:00.000Z")).toBe("Dec 22");
    // An afternoon end does too.
    expect(termEndText("2026-12-18T20:00:00.000Z")).toBe("Dec 18");
  });

  it("answers nothing without a readable date", () => {
    expect(termEndText(null)).toBe("");
    expect(termEndText("not a date")).toBe("");
  });
});

describe("finalsStripLine", () => {
  it("names the highest letter still needed, with the condition when other work is pending", () => {
    expect(
      finalsStripLine({
        status: "solved",
        results: [
          { letter: "A", status: "out-of-reach", best: 83.29 },
          { letter: "B", status: "needed", score: 57.15, percent: 71.4 },
          { letter: "C", status: "needed", score: 35.35, percent: 35.4 },
        ],
        otherWorkPending: false,
      }),
    ).toEqual({ sentence: "You need 71.4% on the final for a B.", fixInSetup: false });

    expect(
      finalsStripLine({
        status: "solved",
        results: [{ letter: "B", status: "needed", score: 57.15, percent: 71.4 }],
        otherWorkPending: true,
      }),
    ).toEqual({
      sentence: "You need 71.4% on the final for a B if your other grades stay where they are.",
      fixInSetup: false,
    });
  });

  it("names a lower secured letter beside the needed one, with the condition said once", () => {
    expect(
      finalsStripLine({
        status: "solved",
        results: [
          { letter: "A", status: "needed", score: 99.9, percent: 99.9 },
          { letter: "B", status: "secured" },
          { letter: "C", status: "secured" },
        ],
        otherWorkPending: false,
      }),
    ).toEqual({ sentence: "You need 99.9% on the final for an A. B is already secured.", fixInSetup: false });

    expect(
      finalsStripLine({
        status: "solved",
        results: [
          { letter: "A", status: "needed", score: 99.9, percent: 99.9 },
          { letter: "B", status: "secured" },
          { letter: "C", status: "secured" },
        ],
        otherWorkPending: true,
      }),
    ).toEqual({
      sentence:
        "You need 99.9% on the final for an A if your other grades stay where they are. B is already secured.",
      fixInSetup: false,
    });

    // Only a letter below the needed one counts: a secured A with a needed B
    // is just the best secured letter.
    expect(
      finalsStripLine({
        status: "solved",
        results: [
          { letter: "A", status: "secured" },
          { letter: "B", status: "needed", score: 57.15, percent: 71.4 },
        ],
        otherWorkPending: false,
      }),
    ).toEqual({ sentence: "You need 71.4% on the final for a B.", fixInSetup: false });
  });

  it("names the best secured letter when nothing is needed", () => {
    expect(
      finalsStripLine({
        status: "solved",
        results: [
          { letter: "A", status: "out-of-reach", best: 83.29 },
          { letter: "B", status: "secured" },
          { letter: "C", status: "secured" },
        ],
        otherWorkPending: true,
      }),
    ).toEqual({
      sentence: "You have a B secured even with a 0 on the final if your other grades stay where they are.",
      fixInSetup: false,
    });
  });

  it("gives the lowest letter's out-of-reach sentence when everything is out of reach", () => {
    expect(
      finalsStripLine({
        status: "solved",
        results: [
          { letter: "A", status: "out-of-reach", best: 83.29 },
          { letter: "B", status: "out-of-reach", best: 71.29 },
        ],
        otherWorkPending: false,
      }),
    ).toEqual({ sentence: "A B is out of reach: a perfect final brings you to 71.2%.", fixInSetup: false });
  });

  it("answers with the solver's sentence when it cannot tell", () => {
    expect(
      finalsStripLine({
        status: "solved",
        results: [
          { letter: "A", status: "unknown" },
          { letter: "B", status: "unknown" },
        ],
        otherWorkPending: false,
      }),
    ).toEqual({
      sentence: "We can't tell yet what you would need on the final for a B.",
      fixInSetup: false,
    });
  });

  it("shows the setup link only for the refusals a grade setup fixes", () => {
    expect(finalsStripLine({ status: "no-final" })).toEqual({
      sentence: "If your final is a Canvas assignment, pick it in the grade setup to see the score you need on it.",
      fixInSetup: true,
    });
    expect(finalsStripLine({ status: "final-not-counted" })).toEqual({
      sentence:
        "Your final exam isn't counted in your grade setup yet. Give it its own category with its weight to see what you need on it.",
      fixInSetup: true,
    });
    expect(finalsStripLine({ status: "already-graded" }).fixInSetup).toBe(false);
    expect(finalsStripLine({ status: "final-not-gradable" }).fixInSetup).toBe(false);
    expect(finalsStripLine({ status: "unsupported" }).fixInSetup).toBe(false);
    expect(finalsStripLine({ status: "solved", results: [], otherWorkPending: false }).fixInSetup).toBe(false);
  });

  it("passes the refusals through in the solver's own words", () => {
    expect(finalsStripLine({ status: "already-graded" })).toEqual({
      sentence: "Your final exam is already graded, so there is nothing left to aim for on it.",
      fixInSetup: false,
    });
    expect(finalsStripLine({ status: "final-not-gradable" })).toEqual({
      sentence: "The final exam has no points to grade against, so we can't tell what you would need.",
      fixInSetup: false,
    });
    expect(finalsStripLine({ status: "unsupported" })).toEqual({
      sentence: "This class has a grading rule (like a dropped score, curve, or late penalty) that Priority can't grade yet.",
      fixInSetup: false,
    });
    expect(finalsStripLine({ status: "solved", results: [], otherWorkPending: false })).toEqual({
      sentence: "No letter grades are set up for this class, so there is nothing to aim for yet.",
      fixInSetup: false,
    });
  });
});

describe("finalsStripLine with missing categories", () => {
  // Homework 40 with one 95/100 graded assignment, Final 40 with the picked
  // final, Project 20 with no assignment mapped into it, A at 90.
  const setup = {
    categories: [
      { name: "Homework", weight: 40 },
      { name: "Final", weight: 40 },
      { name: "Project", weight: 20 },
    ],
    assignmentMappings: [
      { assignmentId: "hw-1", category: "Homework" },
      { assignmentId: "final-1", category: "Final" },
    ],
    finalExamWeight: 0,
    cutoffs: { A: 90 },
    classDetails: { finalExamAssignmentId: "final-1" },
    unsupportedRules: [],
  };
  const assignments = [
    { id: "hw-1", title: "Homework 1", pointsPossible: 100, grade: { score: 95, excused: false } },
    { id: "final-1", title: "Final exam", pointsPossible: 100, grade: { score: null, excused: false } },
  ];

  it("shows no figure at all while a weighted category has no assignments counted", () => {
    const { choice } = calculateCourseGrade(setup, assignments);
    const finalExam = solveFinalExam({
      choice,
      assignments,
      finalAssignmentId: "final-1",
      cutoffs: setup.cutoffs,
      finalExamWeight: setup.finalExamWeight,
      unsupportedRules: setup.unsupportedRules,
    });
    const missingCategories = buildRemainingWorkCourse(choice, assignments).missingCategories;

    // The Project category's weight is carried by no assignment, so its math
    // is unmeasured and no needed score may be shown.
    expect(finalExam.status).toBe("solved");
    expect(missingCategories).toEqual(["Project"]);
    const line = finalsStripLine(finalExam, missingCategories);
    expect(line).toEqual({
      sentence: "Project has no assignments counted yet, so there's no reliable number for the final.",
      fixInSetup: false,
    });
    expect(line.sentence).not.toMatch(/\d+(\.\d+)?%/);
  });

  it("verbs the sentence for one category or several", () => {
    expect(finalsStripLine({ status: "solved", results: [], otherWorkPending: false }, ["Project"]).sentence).toBe(
      "Project has no assignments counted yet, so there's no reliable number for the final.",
    );
    expect(finalsStripLine({ status: "solved", results: [], otherWorkPending: false }, ["Labs", "Final"]).sentence).toBe(
      "Labs and Final have no assignments counted yet, so there's no reliable number for the final.",
    );
  });

  it("shows only the solver's sentence for a refused question, whatever is missing", () => {
    expect(finalsStripLine({ status: "no-final" }, ["Project"])).toEqual({
      sentence: "If your final is a Canvas assignment, pick it in the grade setup to see the score you need on it.",
      fixInSetup: true,
    });
    expect(finalsStripLine({ status: "unsupported" }, ["Labs", "Final"]).fixInSetup).toBe(false);
  });
});

describe("finalsStripLine with no missing categories", () => {
  it("answers with the solved line when every weighted category has assignments counted", () => {
    expect(finalsStripLine({ status: "solved", results: [], otherWorkPending: false }, [])).toEqual({
      sentence: "No letter grades are set up for this class, so there is nothing to aim for yet.",
      fixInSetup: false,
    });
  });
});
