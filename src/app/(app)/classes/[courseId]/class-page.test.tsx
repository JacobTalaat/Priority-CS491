// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CourseDetailsResponse, CourseGradeResponse } from "@/lib/course-client";

const { mockUseShowGrades, mockGetCourseWhatIf } = vi.hoisted(() => ({
  mockUseShowGrades: vi.fn(),
  mockGetCourseWhatIf: vi.fn(),
}));

vi.mock("@/lib/grades-visibility", () => ({
  useShowGrades: mockUseShowGrades,
}));

vi.mock("@/lib/course-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/course-client")>()),
  getCourseWhatIf: mockGetCourseWhatIf,
}));

import { ClassPageView } from "./class-page";

// Mounts into a real DOM so a test can click and type, and always unmounts afterwards.
async function withMounted(element: React.ReactElement, test: (container: HTMLElement) => Promise<void>) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    await act(async () => {
      root.render(element);
    });
    await test(container);
  } finally {
    await act(async () => {
      root.unmount();
    });
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
    container.remove();
  }
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

// Sets a controlled input's value the way typing does, so React's onChange fires.
async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function buttonNamed(container: HTMLElement, name: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!button) {
    throw new Error(`No button named ${name}`);
  }
  return button;
}

function inputLabelled(container: HTMLElement, label: string): HTMLInputElement {
  const labelElement = [...container.querySelectorAll("label")].find((item) => item.textContent === label);
  const input = labelElement ? document.getElementById(labelElement.htmlFor) : null;
  if (!(input instanceof HTMLInputElement)) {
    throw new Error(`No input labelled ${label}`);
  }
  return input;
}

// The What if section's markup, so assertions read only what the tool rendered.
function whatIfSection(html: string): string {
  const start = html.indexOf('aria-labelledby="class-what-if"');
  const end = html.indexOf('aria-labelledby="class-assignments"');
  if (start === -1 || end === -1) {
    throw new Error("No What if section in the markup");
  }
  return html.slice(start, end);
}

const details: CourseDetailsResponse = {
  course: { id: "c1", name: "Algorithms", courseCode: "CS 341", term: "Fall 2026", termEndsAt: null },
  details: {
    instructor: "Dr. Ruiz",
    section: null,
    credits: 3,
    officeHours: "Tue 2-3 pm",
    latePolicy: null,
    contacts: "Sam Lee (TA) slee@njit.edu",
    confirmedAt: "2026-10-20T12:00:00.000Z",
  },
  assignments: [
    {
      id: "hw-1",
      title: "Homework 1",
      dueAt: "2026-10-12T03:59:00Z",
      hasDueDate: true,
      pointsPossible: 20,
      htmlUrl: null,
      assignmentGroup: { name: "Assignments" },
      grade: { score: 18, gradedAt: "2026-10-13T12:00:00.000Z" },
    },
    {
      id: "exam-1",
      title: "Midterm",
      dueAt: null,
      hasDueDate: false,
      pointsPossible: 100,
      htmlUrl: null,
      assignmentGroup: null,
      grade: null,
    },
  ],
};

const weightedGrade: CourseGradeResponse = {
  setupConfirmed: true,
  setupSource: "student",
  engine: "weighted",
  letter: null,
  grade: { status: "calculated", percentage: 90 },
  breakdown: [
    { category: "Homework", weight: 40, percentage: 90, pointsEarned: 18, pointsPossible: 20, gradedCount: 1, ungradedCount: 0 },
    { category: "Exams", weight: 60, percentage: null, pointsEarned: 0, pointsPossible: 0, gradedCount: 0, ungradedCount: 1 },
  ],
  finalExam: { status: "no-final" },
  shares: [
    { assignmentId: "hw-1", share: 40, category: "Homework" },
    { assignmentId: "exam-1", share: 60, category: "Exams" },
  ],
};

describe("ClassPageView", () => {
  beforeEach(() => {
    mockUseShowGrades.mockReset().mockReturnValue([true, () => {}]);
    mockGetCourseWhatIf.mockReset();
  });

  it("shows the grade and the breakdown by category", () => {
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: weightedGrade }} />);
    expect(html).toMatch(/<h1[^>]*>Algorithms<\/h1>/);
    expect(html).toContain("CS 341 · Fall 2026");
    expect(html).toContain("90%");
    expect(html).toContain("Weighted by the grade setup you confirmed.");
    expect(html).toContain('aria-label="Grade by category"');
    expect(html).toContain("90% · 18 of 20 points · 1 graded");
    expect(html).toContain("Nothing graded yet · 1 to go");
    expect(html).toContain("60% of grade");
  });

  it("lists assignments with their grades, using the confirmed category and share", () => {
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: weightedGrade }} />);
    expect(html).toContain("Due Sun, Oct 11 · Homework · Worth 40% of your grade");
    expect(html).toContain("18 / 20");
    expect(html).toContain("No due date · Exams · Worth 60% of your grade");
    expect(html).toContain("Not graded");
  });

  it("shows office hours, late policy, and contacts, marking what's missing", () => {
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: weightedGrade }} />);
    expect(html).toContain("Tue 2-3 pm");
    expect(html).toContain("Sam Lee (TA) slee@njit.edu");
    expect(html).toMatch(/Late policy<\/dt><dd[^>]*>Not added yet<\/dd>/);
    expect(html).toContain("Dr. Ruiz");
    expect(html).not.toContain("Section");
    expect(html).toContain('href="/weights?course=c1"');
  });

  it("asks for a confirmed setup instead of a breakdown on total points", () => {
    const pointsGrade: CourseGradeResponse = {
      ...weightedGrade,
      setupConfirmed: false,
      setupSource: null,
      engine: "points",
      breakdown: [],
      shares: [
        { assignmentId: "hw-1", share: 16.6667, category: null },
        { assignmentId: "exam-1", share: 83.3333, category: null },
      ],
    };
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: pointsGrade }} />);
    expect(html).toContain("Based on total points until you confirm a grade setup.");
    expect(html).toContain("to see your grade broken down by category.");
    expect(html).not.toContain('aria-label="Grade by category"');
    // Without a confirmed category, the Canvas group still labels the assignment.
    expect(html).toContain("Due Sun, Oct 11 · Assignments · Worth 16.7% of your grade");
  });

  it("keeps the assignments and details when the grade can't be loaded", () => {
    const html = renderToStaticMarkup(
      <ClassPageView details={details} grade={{ ok: false, message: "Something went wrong (500). Try again." }} />,
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("Something went wrong (500). Try again.");
    expect(html).toContain("Homework 1");
    expect(html).toContain("Due Sun, Oct 11 · Assignments");
    expect(html).toContain("Tue 2-3 pm");
  });

  it("shows what's needed on the final for each letter", () => {
    const solved: CourseGradeResponse = {
      ...weightedGrade,
      finalExam: {
        status: "solved",
        otherWorkPending: true,
        results: [
          { letter: "A", status: "needed", score: 92, percent: 92 },
          { letter: "B", status: "needed", score: 71.5, percent: 71.5 },
          { letter: "C", status: "secured" },
        ],
      },
    };
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: solved }} />);
    expect(html).toMatch(/<h2[^>]*>Final exam<\/h2>/);
    expect(html).toContain('aria-label="What you need on the final"');
    expect(html).toContain("You need 92% on the final for an A if your other grades stay where they are.");
    expect(html).toContain("Need 71.5%");
    expect(html).toContain("Secured");
    expect(html).toContain("these numbers can move as those grades come in");
    expect(html).not.toContain("is out of reach");
  });

  it("warns clearly when an A is out of reach", () => {
    const outOfReach: CourseGradeResponse = {
      ...weightedGrade,
      finalExam: {
        status: "solved",
        otherWorkPending: false,
        results: [
          { letter: "A", status: "out-of-reach", best: 86.4 },
          { letter: "B", status: "needed", score: 55, percent: 55 },
        ],
      },
    };
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: outOfReach }} />);
    expect(html).toMatch(
      /role="status"[^>]*>.*An A is out of reach: a perfect final brings you to 86.4%. You need 55% on the final for a B./,
    );
    expect(html).toContain("Out of reach");
  });

  it("explains how to get the tool when no final is picked, with a link to the setup", () => {
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: weightedGrade }} />);
    expect(html).toContain("If your final is a Canvas assignment, pick it in the grade setup to see the score you need on it.");
    expect(html).toMatch(/<a[^>]*href="\/weights\?course=c1"[^>]*>Open the grade setup<\/a>/);
  });

  it("leaves the final exam section out when the grade can't load", () => {
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: false, message: "Boom" }} />);
    expect(html).not.toContain(">Final exam</h2>");
  });

  it("shows the letter next to the overall percentage when the grade carries one", () => {
    const html = renderToStaticMarkup(
      <ClassPageView details={details} grade={{ ok: true, data: { ...weightedGrade, letter: "A-" } }} />,
    );
    expect(html).toContain(">90%</span>");
    expect(html).toContain(">A-</span>");
  });

  it("hides every grade figure while grades are hidden, keeping the weights", () => {
    mockUseShowGrades.mockReturnValue([false, () => {}]);
    const solved: CourseGradeResponse = {
      ...weightedGrade,
      letter: "A-",
      finalExam: {
        status: "solved",
        otherWorkPending: true,
        results: [{ letter: "A", status: "needed", score: 92, percent: 92 }],
      },
    };
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: solved }} />);
    expect(html).toContain("Grade hidden");
    // The placeholder reads as a note at text size, not as the big headline number.
    expect(html).toMatch(/gradeHidden[^"]*">Grade hidden</);
    expect(html).not.toMatch(/_grade_[0-9a-f]+">Grade hidden</);
    // The figures: the overall percentage and letter, the per-category numbers,
    // the needed final scores and each assignment's score.
    expect(html).not.toContain("90%");
    expect(html).not.toContain("A-");
    expect(html).not.toContain("90% · 18 of 20 points");
    expect(html).not.toContain("You need 92% on the final");
    expect(html).not.toContain("18 / 20");
    // Weights and shares are setup, not grades, so they stay.
    expect(html).toContain("60% of grade");
    expect(html).toContain("Worth 40% of your grade");
    // The toggle is offered in the header, next to Grade setup, pressed while hidden.
    expect(html).toContain("Show grades");
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('href="/weights?course=c1"');
  });
});

describe("ClassPageView what-if", () => {
  beforeEach(() => {
    mockUseShowGrades.mockReset().mockReturnValue([true, () => {}]);
    mockGetCourseWhatIf.mockReset();
  });

  it("offers the what-if tool with the ungraded counted assignment preselected", () => {
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: weightedGrade }} />);
    expect(html).toMatch(/<h2[^>]*>What if<\/h2>/);
    expect(html).toContain('id="what-if-assignment"');
    expect(html).toMatch(/<option[^>]*value="exam-1"[^>]*>Midterm<\/option>/);
    expect(html).toContain("Score (out of 100)");
    expect(html).toContain("Other ungraded work is left out of this number");
    expect(html).toContain("See the grade");
  });

  it("leaves the what-if section out when the grade can't load", () => {
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: false, message: "Boom" }} />);
    expect(html).not.toContain(">What if</h2>");
  });

  it("shows the empty state when every counted assignment already has a grade", () => {
    const graded: CourseDetailsResponse = {
      ...details,
      assignments: details.assignments.map((assignment) => ({
        ...assignment,
        grade: { score: 90, gradedAt: "2026-10-13T12:00:00.000Z" },
      })),
    };
    const html = renderToStaticMarkup(<ClassPageView details={graded} grade={{ ok: true, data: weightedGrade }} />);
    expect(html).toContain(
      "Every assignment that counts toward your grade already has a grade, so there is nothing to try.",
    );
    expect(html).not.toContain('id="what-if-assignment"');
  });

  it("says the rule makes a what-if unavailable when the grade itself is refused", () => {
    const unsupported: CourseGradeResponse = {
      ...weightedGrade,
      grade: { status: "unsupported", reason: "unsupported-rule" },
      shares: weightedGrade.shares.map((share) => ({ ...share, share: null })),
    };
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: unsupported }} />);
    const section = whatIfSection(html);
    // Static markup escapes the apostrophes.
    expect(section.replace(/&#x27;/g, "'")).toContain(
      "This class has a grading rule (like a dropped score, curve, or late penalty) that Priority can't grade yet.",
    );
    expect(section).not.toContain("nothing to try");
    expect(section).not.toContain("Open the grade setup");
    expect(section).not.toContain('id="what-if-assignment"');
  });

  it("says nothing has been imported when the class has no assignments", () => {
    const html = renderToStaticMarkup(
      <ClassPageView details={{ ...details, assignments: [] }} grade={{ ok: true, data: weightedGrade }} />,
    );
    expect(html).toContain("No assignments imported for this class yet.");
    expect(html).not.toContain('id="what-if-assignment"');
  });

  it("points at the grade setup when no ungraded assignment counts toward the grade", () => {
    const outside: CourseGradeResponse = {
      ...weightedGrade,
      shares: weightedGrade.shares.map((share) => ({ ...share, share: null })),
    };
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: outside }} />);
    const section = whatIfSection(html);
    expect(section).toContain("No ungraded assignment counts toward your grade yet.");
    expect(section).toMatch(/href="\/weights\?course=c1"[^>]*>Open the grade setup<\/a>/);
    expect(section).not.toContain("nothing to try");
    expect(section).not.toContain('id="what-if-assignment"');
  });

  it("goes quiet like the other grade figures while grades are hidden", () => {
    mockUseShowGrades.mockReturnValue([false, () => {}]);
    const html = renderToStaticMarkup(<ClassPageView details={details} grade={{ ok: true, data: weightedGrade }} />);
    expect(html).toMatch(/<h2[^>]*>What if<\/h2>/);
    expect(html).not.toContain('id="what-if-assignment"');
    expect(html).not.toContain("Other ungraded work is left out");
    expect(html).not.toContain("Hypothetical");
  });

  it("answers beside the current grade and discards the answer when the score changes", async () => {
    mockGetCourseWhatIf.mockResolvedValue({
      ok: true,
      status: 200,
      data: { percentage: 84, letter: "B", letterTier: "good", otherWorkPending: false },
    });
    await withMounted(
      <ClassPageView details={details} grade={{ ok: true, data: weightedGrade }} />,
      async (container) => {
        const input = inputLabelled(container, "Score (out of 100)");
        await typeInto(input, "45");
        await click(buttonNamed(container, "See the grade"));
        expect(mockGetCourseWhatIf).toHaveBeenCalledWith("c1", "exam-1", 45);
        expect(container.textContent).toContain("Hypothetical: 84% (B) with a 45 on Midterm.");
        expect(container.textContent).toContain("Right now: 90%.");
        // Changing the input discards the stale answer immediately.
        await typeInto(input, "40");
        expect(container.textContent).not.toContain("Hypothetical:");
      },
    );
  });

  it("surfaces a refusal as an error, never a number", async () => {
    mockGetCourseWhatIf.mockResolvedValue({
      ok: false,
      status: 409,
      error: "This assignment is already graded, so there is nothing to try.",
    });
    await withMounted(
      <ClassPageView details={details} grade={{ ok: true, data: weightedGrade }} />,
      async (container) => {
        await typeInto(inputLabelled(container, "Score (out of 100)"), "45");
        await click(buttonNamed(container, "See the grade"));
        expect(container.querySelector('[role="alert"]')?.textContent).toContain("already graded");
        expect(container.textContent).not.toContain("Hypothetical:");
      },
    );
  });

  it("drops an in-flight success once the inputs change, leaving nothing shown", async () => {
    const pending = deferred();
    mockGetCourseWhatIf.mockImplementation(() => pending.promise);
    await withMounted(
      <ClassPageView details={details} grade={{ ok: true, data: weightedGrade }} />,
      async (container) => {
        const input = inputLabelled(container, "Score (out of 100)");
        await typeInto(input, "45");
        const button = buttonNamed(container, "See the grade");
        await click(button);
        // The request is in flight and the button is held for it.
        expect(button.disabled).toBe(true);
        // Changing the input invalidates it at once and frees the button.
        await typeInto(input, "40");
        expect(buttonNamed(container, "See the grade").disabled).toBe(false);
        await act(async () => {
          pending.resolve({
            ok: true,
            status: 200,
            data: { percentage: 84, letter: "B", letterTier: "good", otherWorkPending: false },
          });
        });
        expect(container.textContent).not.toContain("Hypothetical:");
        expect(container.textContent).not.toContain("84%");
      },
    );
  });

  it("drops an in-flight failure once the inputs change, leaving nothing shown", async () => {
    const pending = deferred();
    mockGetCourseWhatIf.mockImplementation(() => pending.promise);
    await withMounted(
      <ClassPageView details={details} grade={{ ok: true, data: weightedGrade }} />,
      async (container) => {
        const input = inputLabelled(container, "Score (out of 100)");
        await typeInto(input, "45");
        await click(buttonNamed(container, "See the grade"));
        await typeInto(input, "40");
        await act(async () => {
          pending.resolve({ ok: false, status: 409, error: "This assignment is already graded, so there is nothing to try." });
        });
        expect(container.querySelector('[role="alert"]')).toBeNull();
        expect(container.textContent).not.toContain("Hypothetical:");
      },
    );
  });

  it("shows nothing after changing away and back until a new request", async () => {
    const pending = deferred();
    mockGetCourseWhatIf.mockImplementation(() => pending.promise);
    await withMounted(
      <ClassPageView details={details} grade={{ ok: true, data: weightedGrade }} />,
      async (container) => {
        const input = inputLabelled(container, "Score (out of 100)");
        await typeInto(input, "45");
        await click(buttonNamed(container, "See the grade"));
        await typeInto(input, "40");
        await typeInto(input, "45");
        const button = buttonNamed(container, "See the grade");
        expect(button.disabled).toBe(false);
        await act(async () => {
          pending.resolve({
            ok: true,
            status: 200,
            data: { percentage: 90, letter: "A", letterTier: "top", otherWorkPending: false },
          });
        });
        expect(container.textContent).not.toContain("Hypothetical:");
        expect(container.textContent).not.toContain("90% (A)");
      },
    );
  });
});

// A request the test holds back, so invalidation can happen while it is in flight.
function deferred(): { promise: Promise<unknown>; resolve: (value: unknown) => void } {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
