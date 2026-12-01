// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";
import { act } from "react";

const { mockGetCourses, mockSaveGradeSetup, mockUploadProps } = vi.hoisted(() => ({
  mockGetCourses: vi.fn(),
  mockSaveGradeSetup: vi.fn(),
  mockUploadProps: vi.fn(),
}));

vi.mock("@/lib/grade-setup-client", () => ({
  getGradeSetupCourses: mockGetCourses,
  saveGradeSetup: mockSaveGradeSetup,
}));

// Captured rather than rendered so the tests can inspect and invoke the props WeightsSetup
// passes down, including onRead, without going through the file input.
vi.mock("@/components/syllabus/syllabus-upload", () => ({
  SyllabusUpload: (props: Record<string, unknown>) => {
    mockUploadProps(props);
    return null;
  },
}));

import type { GradeSetupCourse } from "@/lib/grade-setup-client";
import type { SyllabusSuggestions } from "@/lib/syllabus-client";
import { syllabusReadMessage } from "@/lib/weight-precedence";
import {
  applySyllabusRead,
  applySyllabusSuggestions,
  assignmentsMissingFromSetup,
  confirmProblems,
  detailsFilledByRead,
  pickCourse,
  WeightsSetup,
  type FormState,
} from "./weights-setup";

const course: GradeSetupCourse = {
  id: "c1",
  name: "Algorithms",
  courseCode: "CS-341",
  term: "Fall 2026",
  assignmentGroups: [],
  assignments: [
    { id: "a1", title: "Homework 1", assignmentGroup: { name: "Homework", groupWeight: null } },
    { id: "a2", title: "Project 1", assignmentGroup: { name: "Ghost", groupWeight: null } },
  ],
  gradeSetup: null,
};

const canvasCourse: GradeSetupCourse = {
  id: "c-canvas",
  name: "Databases",
  courseCode: "CS-331",
  term: "Fall 2026",
  assignmentGroups: [
    { name: "Homework", groupWeight: 40 },
    { name: "Projects", groupWeight: 60 },
  ],
  assignments: [
    { id: "a1", title: "Homework 1", assignmentGroup: { name: "Homework", groupWeight: 40 } },
    { id: "a2", title: "Project 1", assignmentGroup: { name: "Projects", groupWeight: 60 } },
  ],
  gradeSetup: null,
};

// Canvas reports 0 for the "Imported Assignments" group but its weights still total 100.
const completeZeroCanvasCourse: GradeSetupCourse = {
  id: "c-canvas-zero",
  name: "Networks",
  courseCode: "CS-352",
  term: "Fall 2026",
  assignmentGroups: [
    { name: "Homework", groupWeight: 40 },
    { name: "Imported Assignments", groupWeight: 0 },
    { name: "Projects", groupWeight: 60 },
  ],
  assignments: [
    { id: "a1", title: "Homework 1", assignmentGroup: { name: "Homework", groupWeight: 40 } },
    { id: "a2", title: "Imported file upload", assignmentGroup: { name: "Imported Assignments", groupWeight: 0 } },
    { id: "a3", title: "Project 1", assignmentGroup: { name: "Projects", groupWeight: 60 } },
  ],
  gradeSetup: null,
};

function renderWeightsSetup(courses: GradeSetupCourse[] = [course]): void {
  renderToStaticMarkup(<WeightsSetup initialCourses={courses} />);
}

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

function buttonNamed(container: HTMLElement, name: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find((item) => item.textContent === name);
  if (!button) {
    throw new Error(`No button named ${name}`);
  }
  return button;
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

function inputLabelled(container: HTMLElement, label: string): HTMLInputElement {
  const labelElement = [...container.querySelectorAll("label")].find((item) => item.textContent === label);
  const input = labelElement ? document.getElementById(labelElement.htmlFor) : null;
  if (!(input instanceof HTMLInputElement)) {
    throw new Error(`No input labelled ${label}`);
  }
  return input;
}

const confirmedCourse: GradeSetupCourse = {
  ...course,
  id: "c-confirmed",
  name: "Operating Systems",
  gradeSetup: {
    categories: [{ name: "Homework", weight: 100 }],
    assignmentMappings: [
      { assignmentId: "a1", category: "Homework" },
      { assignmentId: "a2", category: "Homework" },
    ],
    finalExamWeight: 0,
    cutoffs: { A: 90, B: 80 },
    classDetails: {
      instructor: "Dr. Ruiz",
      section: "002",
      credits: 3,
      officeHours: "Tue 2-3 pm",
      latePolicy: "Late work loses 2 points per day.",
      contacts: "Dr. Ruiz (Instructor) eruiz@njit.edu",
      finalExamAssignmentId: "a2",
    },
    confirmedAt: "2026-10-20T16:00:00.000Z",
    source: "student",
    unsupportedRules: [],
  },
};

const canvasConfirmedCourse: GradeSetupCourse = {
  ...confirmedCourse,
  id: "c-canvas-confirmed",
  name: "Data Structures",
  gradeSetup: {
    ...confirmedCourse.gradeSetup!,
    // Like the real thing: sync saves no grading scale and no class details.
    cutoffs: {},
    classDetails: {},
    confirmedAt: "2026-11-14T16:00:00.000Z",
    source: "canvas",
  },
};

function currentForm(): FormState {
  return {
    categories: [{ name: "Homework", weight: "100" }],
    assignmentMappings: { a1: "Homework" },
    finalExamWeight: "20",
    cutoffs: { A: "93", B: "80", C: "70", D: "60", F: "0" },
    instructor: "",
    section: "002",
    credits: "3",
    officeHours: "",
    latePolicy: "",
    contacts: "",
    finalExamAssignmentId: "",
  };
}

const fullSuggestions: SyllabusSuggestions = {
  categories: [
    { name: "Homework", weight: 30 },
    { name: "Midterm", weight: 30 },
    { name: "Problem Sets", weight: 20 },
  ],
  finalExamWeight: 20,
  cutoffs: { A: 93, B: 83 },
  latePolicy: "Late work loses 2 points per day.",
  officeHours: "Tue 2-3 pm",
  contacts: [{ name: "Dr. Ruiz", role: "Instructor", email: "eruiz@njit.edu" }],
  unsupportedRules: ["The lowest quiz score is dropped before averaging the quizzes."],
};

describe("applySyllabusSuggestions", () => {
  it("fills categories, final exam weight, and cutoffs so the weights total 100", () => {
    const next = applySyllabusSuggestions(currentForm(), fullSuggestions);
    expect(next.categories).toEqual([
      { name: "Homework", weight: "30" },
      { name: "Midterm", weight: "30" },
      { name: "Problem Sets", weight: "20" },
    ]);
    expect(next.finalExamWeight).toBe("20");
    expect(next.cutoffs).toEqual({ A: "93", B: "83", C: "70", D: "60", F: "0" });
    expect(
      next.categories.reduce((sum, category) => sum + Number(category.weight), 0) +
        Number(next.finalExamWeight)
    ).toBe(100);
  });

  it("merges suggested cutoffs over the current ones instead of wiping untouched labels", () => {
    const partial: SyllabusSuggestions = {
      ...fullSuggestions,
      cutoffs: { A: 93 },
      categories: [{ name: "Homework", weight: 100 }],
      finalExamWeight: 0,
    };
    const next = applySyllabusSuggestions(currentForm(), partial);
    expect(next.cutoffs).toEqual({ A: "93", B: "80", C: "70", D: "60", F: "0" });
  });

  it("keeps a cutoff the suggestion added that the form did not have yet", () => {
    const withAPlus: SyllabusSuggestions = { ...fullSuggestions, cutoffs: { "A+": 97 } };
    const next = applySyllabusSuggestions(currentForm(), withAPlus);
    expect(next.cutoffs["A+"]).toBe("97");
    expect(next.cutoffs.A).toBe("93");
  });

  it("leaves a suggested category weight empty when the AI could not read it", () => {
    const next = applySyllabusSuggestions(currentForm(), {
      ...fullSuggestions,
      categories: [{ name: "Homework", weight: null }],
    });
    expect(next.categories).toEqual([{ name: "Homework", weight: "" }]);
    // An empty weight is not a number to the form (its numberValue treats "" as NaN), so
    // confirming stays blocked until the student fills it.
    const weight = next.categories[0].weight;
    expect(weight === "" ? Number.NaN : Number(weight)).toBeNaN();
  });

  it("keeps the form's final exam weight and cutoffs when the syllabus did not state them", () => {
    const next = applySyllabusSuggestions(currentForm(), {
      ...fullSuggestions,
      finalExamWeight: null,
      cutoffs: {},
      categories: [{ name: "Homework", weight: 50 }],
    });
    expect(next.finalExamWeight).toBe("20");
    expect(next.cutoffs).toEqual({ A: "93", B: "80", C: "70", D: "60", F: "0" });
  });

  it("keeps a mapping whose suggested category exists and rewrites it to the exact name", () => {
    const before = {
      ...currentForm(),
      categories: [
        { name: "Homework", weight: "100" },
        { name: "Ghost", weight: "0" },
      ],
      assignmentMappings: { a1: "  homework ", a2: "Ghost" },
    };
    const next = applySyllabusSuggestions(before, fullSuggestions);
    expect(next.assignmentMappings).toEqual({ a1: "Homework" });
  });

  it("keeps every mapping untouched when the suggestion has no categories", () => {
    const before = {
      ...currentForm(),
      categories: [
        { name: "Homework", weight: "100" },
        { name: "Ghost", weight: "0" },
      ],
      assignmentMappings: { a1: "Homework", a2: "Ghost" },
    };
    const next = applySyllabusSuggestions(before, { ...fullSuggestions, categories: [] });
    expect(next.categories).toEqual(before.categories);
    expect(next.assignmentMappings).toEqual(before.assignmentMappings);
  });

  it("fills an empty instructor from an instructor contact and never overwrites a typed one", () => {
    const filled = applySyllabusSuggestions(currentForm(), fullSuggestions);
    expect(filled.instructor).toBe("Dr. Ruiz");

    const typed = applySyllabusSuggestions(
      { ...currentForm(), instructor: "Prof. Ortega" },
      fullSuggestions,
    );
    expect(typed.instructor).toBe("Prof. Ortega");

    const noContact = applySyllabusSuggestions(currentForm(), { ...fullSuggestions, contacts: [] });
    expect(noContact.instructor).toBe("");
  });

  it("does not touch section or credits", () => {
    const next = applySyllabusSuggestions(currentForm(), fullSuggestions);
    expect(next.section).toBe("002");
    expect(next.credits).toBe("3");
  });

  it("fills empty office hours, late policy, and contacts so they can be edited", () => {
    const next = applySyllabusSuggestions(currentForm(), fullSuggestions);
    expect(next.officeHours).toBe("Tue 2-3 pm");
    expect(next.latePolicy).toBe("Late work loses 2 points per day.");
    expect(next.contacts).toBe("Dr. Ruiz (Instructor) eruiz@njit.edu");
  });

  it("never overwrites class details the student already typed", () => {
    const typed = {
      ...currentForm(),
      officeHours: "Mon 10-11",
      latePolicy: "No late work.",
      contacts: "Prof. Ortega",
    };
    const next = applySyllabusSuggestions(typed, fullSuggestions);
    expect(next.officeHours).toBe("Mon 10-11");
    expect(next.latePolicy).toBe("No late work.");
    expect(next.contacts).toBe("Prof. Ortega");
  });

  it("leaves class details empty when the syllabus didn't state them", () => {
    const next = applySyllabusSuggestions(currentForm(), {
      ...fullSuggestions,
      latePolicy: null,
      officeHours: null,
      contacts: [],
    });
    expect(next.officeHours).toBe("");
    expect(next.latePolicy).toBe("");
    expect(next.contacts).toBe("");
  });
});

describe("final exam picker", () => {
  it("keeps the picked final exam when a syllabus is read", () => {
    const next = applySyllabusSuggestions({ ...currentForm(), finalExamAssignmentId: "a2" }, fullSuggestions);
    expect(next.finalExamAssignmentId).toBe("a2");
  });

  it("offers every assignment, plus none, and starts on none for a new setup", () => {
    const html = renderToStaticMarkup(<WeightsSetup initialCourses={[course]} />);
    expect(html).toMatch(/<label[^>]*for="final-exam-assignment"[^>]*>Final exam<\/label>/);
    expect(html).toContain('<option value="" selected="">Not on Canvas, or no final exam</option>');
    expect(html).toContain('<option value="a1">Homework 1</option>');
    expect(html).toContain('<option value="a2">Project 1</option>');
  });

  it("shows the saved final exam when editing, and none when that assignment no longer exists", async () => {
    const withFinal = (finalExamAssignmentId: string): GradeSetupCourse => ({
      ...confirmedCourse,
      gradeSetup: { ...confirmedCourse.gradeSetup!, classDetails: { finalExamAssignmentId } },
    });
    for (const [saved, expected] of [
      ["a2", "a2"],
      ["gone", ""],
    ] as const) {
      await withMounted(<WeightsSetup initialCourses={[withFinal(saved)]} />, async (container) => {
        await click(buttonNamed(container, "Edit setup"));
        expect((document.getElementById("final-exam-assignment") as HTMLSelectElement).value).toBe(expected);
      });
    }
  });
});

describe("confirmProblems", () => {
  const assignments = [{ id: "a1" }, { id: "a2" }];
  const valid = (): FormState => ({
    ...currentForm(),
    categories: [{ name: "Homework", weight: "80" }],
    finalExamWeight: "20",
    assignmentMappings: { a1: "Homework", a2: "Homework" },
    finalExamAssignmentId: "a2",
  });

  it("is empty for a complete setup", () => {
    expect(confirmProblems(valid(), assignments)).toEqual([]);
  });

  it("leaves extra credit out of the total", () => {
    expect(
      confirmProblems(
        { ...valid(), categories: [{ name: "Homework", weight: "80" }, { name: "Bonus", weight: "5", extraCredit: true }] },
        assignments,
      ),
    ).toEqual([]);
  });

  it("needs a category that isn't extra credit", () => {
    expect(
      confirmProblems(
        { ...valid(), categories: [{ name: "Homework", weight: "80", extraCredit: true }], assignmentMappings: { a1: "Homework", a2: "Homework" } },
        assignments,
      ),
    ).toContain("Add at least one category that isn't extra credit.");
  });

  it("explains a total that isn't 100", () => {
    expect(confirmProblems({ ...valid(), finalExamWeight: "15" }, assignments)).toEqual([
      "Weights add up to 95%. They need to total 100%.",
    ]);
  });

  it("says what to do when the final carries weight but none is picked", () => {
    expect(confirmProblems({ ...valid(), finalExamAssignmentId: "" }, assignments)).toEqual([
      "Your final isn't a Canvas assignment, so put its weight in a category (for example Final Exam) and set the final exam weight to 0.",
    ]);
  });

  it("does not ask for a final exam when the final exam weight is 0", () => {
    const noFinalWeight: FormState = {
      ...valid(),
      categories: [{ name: "Homework", weight: "100" }],
      finalExamWeight: "0",
      finalExamAssignmentId: "",
    };
    expect(confirmProblems(noFinalWeight, assignments)).toEqual([]);
  });

  it("counts unmapped assignments", () => {
    expect(confirmProblems({ ...valid(), assignmentMappings: { a1: "Homework" } }, assignments)).toEqual([
      "1 of 2 assignments still needs a category.",
    ]);
  });

  it("treats a mapping that differs only by spaces as mapped, like the save route", () => {
    const spaced = { ...valid(), categories: [{ name: "Homework ", weight: "80" }], assignmentMappings: { a1: "Homework ", a2: "Homework" } };
    expect(confirmProblems(spaced, assignments)).toEqual([]);
  });

  it("lists every problem at once, in form order", () => {
    const broken: FormState = {
      ...valid(),
      categories: [
        { name: "", weight: "50" },
        { name: "Exams", weight: "20" },
        { name: "exams", weight: "10" },
      ],
      finalExamWeight: "200",
      assignmentMappings: {},
      cutoffs: { A: "105" },
      credits: "-1",
    };
    expect(confirmProblems(broken, assignments)).toEqual([
      "Give every category a name and a weight from 0 to 100.",
      "Category names must be unique.",
      "The final exam weight must be from 0 to 100.",
      // The out-of-range final exam weight still counts toward the total it shows.
      "Weights add up to 280%. They need to total 100%.",
      "2 of 2 assignments still need a category.",
      "Enter grade cutoffs from 0 to 100.",
      "Credits must be zero or greater.",
    ]);
  });
});

describe("Confirm button", () => {
  it("is off and says why while an assignment is unmapped", () => {
    const partial: GradeSetupCourse = {
      ...course,
      assignmentGroups: [{ name: "Homework", groupWeight: 40 }],
    };
    const html = renderToStaticMarkup(<WeightsSetup initialCourses={[partial]} />);
    const button = html.match(/<button[^>]*>Confirm and save<\/button>/)?.[0] ?? "";
    expect(button).toContain('disabled=""');
    expect(button).toContain('aria-describedby="confirm-problems"');
    expect(html).toContain("Before you can confirm:");
    expect(html).toContain("1 of 2 assignments still needs a category.");
  });

  it("is on when the setup is complete", () => {
    const html = renderToStaticMarkup(<WeightsSetup initialCourses={[course]} />);
    expect(html).not.toContain("Before you can confirm:");
    const button = html.match(/<button[^>]*>Confirm and save<\/button>/)?.[0] ?? "";
    expect(button).toContain('type="submit"');
    expect(button).not.toContain("disabled");
  });
});

describe("detailsFilledByRead", () => {
  it("lists only the class details a read changed", () => {
    const before = { ...currentForm(), latePolicy: "No late work." };
    const after = applySyllabusSuggestions(before, fullSuggestions);
    expect(detailsFilledByRead(before, after)).toEqual(["instructor", "officeHours", "contacts"]);
  });
});

describe("applySyllabusRead", () => {
  it("returns null for a course that is no longer selected", () => {
    expect(applySyllabusRead("course-a", "course-b", currentForm(), fullSuggestions)).toBeNull();
    expect(applySyllabusRead("course-a", "course-a", currentForm(), fullSuggestions)).not.toBeNull();
    expect(applySyllabusRead("", "course-a", currentForm(), fullSuggestions)).toBeNull();
  });

  it("hands over the review-only parts of the read, including the instructor contact", () => {
    const read = applySyllabusRead("c1", "c1", currentForm(), fullSuggestions);
    expect(read).not.toBeNull();
    expect(read!.extras).toEqual({
      unsupportedRules: ["The lowest quiz score is dropped before averaging the quizzes."],
      latePolicy: "Late work loses 2 points per day.",
      officeHours: "Tue 2-3 pm",
      contacts: [{ name: "Dr. Ruiz", role: "Instructor", email: "eruiz@njit.edu" }],
    });
  });

  it("shows every suggested contact in the review list whether or not the instructor was typed", () => {
    const typed = { ...currentForm(), instructor: "Prof. Ortega" };
    const read = applySyllabusRead("c1", "c1", typed, fullSuggestions);
    expect(read!.extras?.contacts).toEqual(fullSuggestions.contacts);
    const empty = applySyllabusRead("c1", "c1", currentForm(), fullSuggestions);
    expect(empty!.extras?.contacts).toEqual(fullSuggestions.contacts);

    const silent = applySyllabusRead("c1", "c1", currentForm(), {
      ...fullSuggestions,
      unsupportedRules: [],
      latePolicy: null,
      officeHours: null,
      contacts: [],
    });
    expect(silent!.extras).toBeNull();
  });

  it("rebuilds a Canvas-weighted course's weights from Canvas and reports that Canvas was kept", () => {
    const canvasForm = {
      ...currentForm(),
      categories: [
        { name: "Homework", weight: "40" },
        { name: "Projects", weight: "60" },
      ],
      assignmentMappings: { a1: "Homework" },
      finalExamWeight: "0",
    };
    const read = applySyllabusRead(
      "c1",
      "c1",
      canvasForm,
      fullSuggestions,
      canvasCourse.assignmentGroups,
      canvasCourse.assignments.map((assignment) => ({
        id: assignment.id,
        groupName: assignment.assignmentGroup?.name ?? null,
      }))
    );
    // The applied weights are Canvas's own, whatever the form held before.
    expect(read!.form.categories).toEqual(canvasForm.categories);
    expect(read!.form.assignmentMappings).toEqual({ a1: "Homework", a2: "Projects" });
    // The final exam sits inside a Canvas group when the weights total 100.
    expect(read!.form.finalExamWeight).toBe("0");
    expect(read!.canvasKept).toBe(true);
    expect(syllabusReadMessage(read!.canvasKept)).toContain("Canvas weights were kept");
  });
});

describe("WeightsSetup class details", () => {
  it("shows saved office hours, late policy, and contacts as editable fields once editing", async () => {
    await withMounted(<WeightsSetup initialCourses={[confirmedCourse]} />, async (container) => {
      await click(buttonNamed(container, "Edit setup"));
      expect(inputLabelled(container, "Office hours").value).toBe("Tue 2-3 pm");
      const textareas = [...container.querySelectorAll("textarea")].map((textarea) => textarea.value);
      expect(textareas).toEqual(["Late work loses 2 points per day.", "Dr. Ruiz (Instructor) eruiz@njit.edu"]);
    });
  });
});

describe("WeightsSetup wiring to SyllabusUpload", () => {
  beforeEach(() => {
    mockGetCourses.mockReset();
    mockUploadProps.mockReset();
  });

  it("renders the AI panel with the selected course and an onRead handler that applies to the form", () => {
    renderWeightsSetup();
    expect(mockUploadProps).toHaveBeenCalled();
    const props = mockUploadProps.mock.calls[0][0] as Record<string, unknown>;
    expect(typeof props.onRead).toBe("function");
    expect(props.course).toBe(course);
    // Invoke the real handler: a read for a course that is no longer selected is dropped,
    // and the course that is selected passes through the full mapping. The state change
    // itself is assertable only through applySyllabusRead (no DOM in this test setup), but
    // running the handler end to end proves the wiring resolves.
    const onRead = props.onRead as (courseId: string, suggestions: SyllabusSuggestions) => void;
    expect(() => onRead("c-other", fullSuggestions)).not.toThrow();
    expect(() => onRead("c1", fullSuggestions)).not.toThrow();
    // The resulting state is asserted through the real DOM in the test below; here the
    // handler still runs end to end and drops a read for a course it does not belong to.
  });

  it("after a syllabus read the rendered form still shows the Canvas weights and says Canvas won", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => {
        root.render(<WeightsSetup initialCourses={[canvasCourse]} />);
      });
      const props = mockUploadProps.mock.calls[0][0] as Record<string, unknown>;
      const onRead = props.onRead as (courseId: string, suggestions: SyllabusSuggestions) => void;
      // The syllabus suggests Homework 30 with two categories Canvas does not weigh — it
      // wins only on a course without Canvas weights, so the read must not change anything
      // weighted here.
      await act(async () => {
        onRead("c-canvas", fullSuggestions);
      });
      const nameInputs = [
        ...container.querySelectorAll("input:not([type])"),
      ] as HTMLInputElement[];
      // The first two typeless inputs are the category names; instructor and section follow.
      expect(nameInputs.slice(0, 2).map((input) => input.value)).toEqual(["Homework", "Projects"]);
      const numberInputs = [
        ...container.querySelectorAll("input[type='number']"),
      ] as HTMLInputElement[];
      // Category weights stay Canvas's 40/60 and the final exam resets to 0 because the
      // Canvas weights already total 100; the old bug would have shown the syllabus's 30.
      expect(numberInputs.slice(0, 3).map((input) => input.value)).toEqual(["40", "60", "0"]);
      expect(
        (document.getElementById("assignment-a1") as HTMLSelectElement).value,
      ).toBe("Homework");
      expect(
        (document.getElementById("assignment-a2") as HTMLSelectElement).value,
      ).toBe("Projects");
      expect(container.textContent).toContain(
        "Your professor's Canvas weights were kept. The syllabus filled in the rest."
      );
    } finally {
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });

  it("after a read on a 40/0/60 Canvas course the form shows that shape exactly and stays confirmable", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
    try {
      await act(async () => {
        root.render(<WeightsSetup initialCourses={[completeZeroCanvasCourse]} />);
      });
      const props = mockUploadProps.mock.calls[0][0] as Record<string, unknown>;
      const onRead = props.onRead as (courseId: string, suggestions: SyllabusSuggestions) => void;
      // The syllabus suggests Homework 30, reweights "Imported Assignments" to 10 and puts
      // the final exam at 20: with Canvas complete (40 + 0 + 60 = 100) none of that applies.
      await act(async () => {
        onRead("c-canvas-zero", fullSuggestions);
      });
      const nameInputs = [
        ...container.querySelectorAll("input:not([type])"),
      ] as HTMLInputElement[];
      expect(nameInputs.slice(0, 3).map((input) => input.value)).toEqual([
        "Homework",
        "Imported Assignments",
        "Projects",
      ]);
      const numberInputs = [
        ...container.querySelectorAll("input[type='number']"),
      ] as HTMLInputElement[];
      // Every Canvas weight shows as stated (0 stays "0", never blank) and the final exam
      // field resets to 0.
      expect(numberInputs.slice(0, 4).map((input) => input.value)).toEqual(["40", "0", "60", "0"]);
      // No blank weight inputs, so buildPayload's per-field validation would accept it.
      expect(numberInputs.slice(0, 4).every((input) => input.value.trim() !== "")).toBe(true);
      expect(
        (document.getElementById("assignment-a2") as HTMLSelectElement).value,
      ).toBe("Imported Assignments");
      // The syllabus's final exam weight of 20 was overridden, which alone says Canvas won.
      expect(container.textContent).toContain(
        "Your professor's Canvas weights were kept. The syllabus filled in the rest."
      );
    } finally {
      actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});

describe("pickCourse", () => {
  it("opens the class named in the link, and the first class otherwise", () => {
    expect(pickCourse([course, confirmedCourse], "c-confirmed")).toBe(confirmedCourse);
    expect(pickCourse([course, confirmedCourse], "not-mine")).toBe(course);
    expect(pickCourse([course, confirmedCourse])).toBe(course);
    expect(pickCourse([], "c1")).toBeNull();
  });
});

describe("assignmentsMissingFromSetup", () => {
  it("counts assignments imported after the setup was confirmed", () => {
    expect(assignmentsMissingFromSetup(confirmedCourse)).toBe(0);
    const withNewAssignment: GradeSetupCourse = {
      ...confirmedCourse,
      assignments: [...confirmedCourse.assignments, { id: "a3", title: "Quiz 1", assignmentGroup: null }],
    };
    expect(assignmentsMissingFromSetup(withNewAssignment)).toBe(1);
    expect(assignmentsMissingFromSetup(course)).toBe(0);
  });
});

describe("editing a confirmed setup", () => {
  beforeEach(() => {
    mockSaveGradeSetup.mockReset();
    mockUploadProps.mockReset();
  });

  it("opens a confirmed class as a summary with an Edit button instead of the form", () => {
    const html = renderToStaticMarkup(<WeightsSetup initialCourses={[course, confirmedCourse]} initialCourseId="c-confirmed" />);
    expect(html).toContain('<option value="c-confirmed" selected="">Operating Systems (CS-341)</option>');
    expect(html).toMatch(/<h2[^>]*>Confirmed setup<\/h2>/);
    expect(html).toContain("Confirmed Oct 20, 2026.");
    expect(html).toMatch(/<li><span>Homework<\/span><span>100%<\/span><\/li>/);
    expect(html).toContain("Cutoffs: A 90 · B 80");
    expect(html).toMatch(/<button[^>]*>Edit setup<\/button>/);
    expect(html).not.toContain("<form");
  });

  it("a student-confirmed summary shows no Canvas label", () => {
    const html = renderToStaticMarkup(<WeightsSetup initialCourses={[confirmedCourse]} />);
    expect(html).toContain("Confirmed Oct 20, 2026.");
    expect(html).not.toContain("From Canvas, edit anytime");
    expect(html).not.toContain("Imported from Canvas");
  });

  it("a Canvas-confirmed summary shows the From Canvas label and description", () => {
    const html = renderToStaticMarkup(<WeightsSetup initialCourses={[canvasConfirmedCourse]} />);
    expect(html).toContain("From Canvas, edit anytime");
    expect(html).toContain("Imported from Canvas Nov 14, 2026. Your grade for this class uses them.");
    expect(html).not.toContain("Confirmed Nov 14, 2026.");
    // The auto setup asserts no grading scale, so the summary shows no cutoffs line.
    expect(html).not.toContain("Cutoffs:");
    expect(html).toMatch(/<h2[^>]*>Confirmed setup<\/h2>/);
    expect(html).toMatch(/<button[^>]*>Edit setup<\/button>/);
  });

  it("editing a Canvas setup with no saved cutoffs starts from the default grading scale", async () => {
    await withMounted(<WeightsSetup initialCourses={[canvasConfirmedCourse]} />, async (container) => {
      await click(buttonNamed(container, "Edit setup"));
      expect(inputLabelled(container, "A").value).toBe("90");
      expect(inputLabelled(container, "B").value).toBe("80");
      expect(inputLabelled(container, "F").value).toBe("0");
    });
  });

  it("the ownership note shows only while editing a Canvas setup", async () => {
    await withMounted(<WeightsSetup initialCourses={[canvasConfirmedCourse]} />, async (container) => {
      expect(container.textContent).not.toContain("Saving makes this your own setup.");
      await click(buttonNamed(container, "Edit setup"));
      expect(container.textContent).toContain(
        "Saving makes this your own setup. Canvas changes won't update it after that."
      );
    });
    await withMounted(<WeightsSetup initialCourses={[confirmedCourse]} />, async (container) => {
      await click(buttonNamed(container, "Edit setup"));
      expect(container.textContent).not.toContain("Saving makes this your own setup.");
    });
    await withMounted(<WeightsSetup initialCourses={[course]} />, async (container) => {
      expect(container.textContent).not.toContain("Saving makes this your own setup.");
    });
  });

  it("editing a Canvas-confirmed setup saves it as the student's own", async () => {
    mockSaveGradeSetup.mockResolvedValue({
      ok: true,
      status: 200,
      data: { confirmed: true, courseId: "c-canvas-confirmed", confirmedAt: "2026-11-15T16:00:00.000Z" },
    });
    await withMounted(<WeightsSetup initialCourses={[canvasConfirmedCourse]} />, async (container) => {
      await click(buttonNamed(container, "Edit setup"));
      await click(buttonNamed(container, "Save changes"));
      expect(container.textContent).not.toContain("From Canvas, edit anytime");
      expect(container.textContent).toContain("Confirmed Nov 15, 2026.");
    });
  });

  it("warns when assignments were added after confirming", () => {
    const withNewAssignment: GradeSetupCourse = {
      ...confirmedCourse,
      assignments: [...confirmedCourse.assignments, { id: "a3", title: "Quiz 1", assignmentGroup: null }],
    };
    const html = renderToStaticMarkup(<WeightsSetup initialCourses={[withNewAssignment]} />);
    expect(html).toContain("1 assignment was added since you confirmed and isn’t in a category yet.");
  });

  it("Edit opens the form on the saved setup with Save changes and Cancel", async () => {
    await withMounted(<WeightsSetup initialCourses={[confirmedCourse]} />, async (container) => {
      await click(buttonNamed(container, "Edit setup"));
      expect(container.querySelector("h2")?.textContent).toBe("Edit confirmed setup");
      expect(inputLabelled(container, "Category 1").value).toBe("Homework");
      expect(inputLabelled(container, "Weight (%)").value).toBe("100");
      expect(buttonNamed(container, "Save changes").disabled).toBe(false);
      expect(buttonNamed(container, "Cancel")).toBeTruthy();
    });
  });

  it("applies the same confirm rules while editing", async () => {
    await withMounted(<WeightsSetup initialCourses={[confirmedCourse]} />, async (container) => {
      await click(buttonNamed(container, "Edit setup"));
      await typeInto(inputLabelled(container, "Weight (%)"), "95");
      const save = buttonNamed(container, "Save changes");
      expect(save.disabled).toBe(true);
      expect(save.getAttribute("aria-describedby")).toBe("confirm-problems");
      const problems = document.getElementById("confirm-problems");
      expect(problems?.textContent).toContain("Before you can save:");
      expect(problems?.textContent).toContain("Weights add up to 95%. They need to total 100%.");
      expect(mockSaveGradeSetup).not.toHaveBeenCalled();
    });
  });

  it("Cancel throws the changes away and shows the saved setup again", async () => {
    await withMounted(<WeightsSetup initialCourses={[confirmedCourse]} />, async (container) => {
      await click(buttonNamed(container, "Edit setup"));
      await typeInto(inputLabelled(container, "Weight (%)"), "95");
      await click(buttonNamed(container, "Cancel"));
      expect(container.querySelector("form")).toBeNull();
      expect(container.textContent).toContain("Confirmed setup");
      await click(buttonNamed(container, "Edit setup"));
      expect(inputLabelled(container, "Weight (%)").value).toBe("100");
    });
  });

  it("saving an edit keeps the syllabus's grading notes", async () => {
    mockSaveGradeSetup.mockResolvedValue({
      ok: true,
      status: 200,
      data: { confirmed: true, courseId: "c-confirmed", confirmedAt: "2026-10-22T16:00:00.000Z" },
    });
    const notes = "Each absence drops one percentage point.\nExtra credit up to 5%.";
    const withNotes: GradeSetupCourse = {
      ...confirmedCourse,
      gradeSetup: {
        ...confirmedCourse.gradeSetup!,
        source: "syllabus",
        classDetails: { ...confirmedCourse.gradeSetup!.classDetails, gradingNotes: notes },
      },
    };
    await withMounted(<WeightsSetup initialCourses={[withNotes]} />, async (container) => {
      expect(container.textContent).toContain("Each absence drops one percentage point.");
      await click(buttonNamed(container, "Edit setup"));
      await typeInto(inputLabelled(container, "A"), "92");
      await click(buttonNamed(container, "Save changes"));
      const [, payload] = mockSaveGradeSetup.mock.calls[0] as [string, { classDetails: Record<string, unknown> }];
      expect(payload.classDetails.gradingNotes).toBe(notes);
      expect(container.textContent).toContain("Each absence drops one percentage point.");
    });
  });

  it("saving an edit sends the changed setup and returns to the summary", async () => {
    mockSaveGradeSetup.mockResolvedValue({
      ok: true,
      status: 200,
      data: { confirmed: true, courseId: "c-confirmed", confirmedAt: "2026-10-22T16:00:00.000Z" },
    });
    await withMounted(<WeightsSetup initialCourses={[confirmedCourse]} />, async (container) => {
      await click(buttonNamed(container, "Edit setup"));
      await typeInto(inputLabelled(container, "A"), "92");
      await click(buttonNamed(container, "Save changes"));
      expect(mockSaveGradeSetup).toHaveBeenCalledTimes(1);
      const [courseId, payload] = mockSaveGradeSetup.mock.calls[0] as [string, { cutoffs: Record<string, number> }];
      expect(courseId).toBe("c-confirmed");
      expect(payload.cutoffs.A).toBe(92);
      expect(container.querySelector("form")).toBeNull();
      expect(container.textContent).toContain("Your changes are saved.");
      expect(container.textContent).toContain("Cutoffs: A 92 · B 80");
      expect(container.textContent).toContain("Confirmed Oct 22, 2026.");
    });
  });

  it("keeps editing and shows the error when the save is refused", async () => {
    mockSaveGradeSetup.mockResolvedValue({ ok: false, status: 400, error: "Weights must total 100." });
    await withMounted(<WeightsSetup initialCourses={[confirmedCourse]} />, async (container) => {
      await click(buttonNamed(container, "Edit setup"));
      await click(buttonNamed(container, "Save changes"));
      expect(container.querySelector("form")).not.toBeNull();
      expect(container.textContent).toContain("Weights must total 100.");
    });
  });
});

describe("notification offer after confirming", () => {
  const savedOk = {
    ok: true,
    status: 200,
    data: { confirmed: true, courseId: "c-canvas", confirmedAt: "2026-11-16T16:00:00.000Z" },
  };

  function setPermission(permission: NotificationPermission) {
    window.Notification = { permission, requestPermission: vi.fn() } as unknown as typeof Notification;
    window.PushManager = class {} as unknown as typeof PushManager;
    Object.defineProperty(window.navigator, "serviceWorker", {
      configurable: true,
      value: { getRegistration: vi.fn().mockResolvedValue(undefined) },
    });
  }

  beforeEach(() => {
    mockSaveGradeSetup.mockReset();
    mockUploadProps.mockReset();
    window.localStorage.clear();
    setPermission("default");
  });

  async function confirmCanvasCourse(container: HTMLElement) {
    await click(buttonNamed(container, "Enter weights manually"));
    await click(buttonNamed(container, "Confirm and save"));
  }

  it("does not offer notifications before any class is confirmed", async () => {
    await withMounted(<WeightsSetup initialCourses={[canvasCourse]} />, async (container) => {
      expect(container.textContent).not.toContain("Get a reminder before work is due?");
    });
  });

  it("offers notifications right after the first confirm", async () => {
    mockSaveGradeSetup.mockResolvedValue(savedOk);
    await withMounted(<WeightsSetup initialCourses={[canvasCourse]} />, async (container) => {
      await confirmCanvasCourse(container);
      expect(container.textContent).toContain("Get a reminder before work is due?");
      expect(buttonNamed(container, "Turn on notifications")).toBeTruthy();
      // The browser's own prompt waits for the student's click.
      expect(window.Notification.requestPermission).not.toHaveBeenCalled();
    });
  });

  it("Not now hides the offer and remembers it", async () => {
    mockSaveGradeSetup.mockResolvedValue(savedOk);
    await withMounted(<WeightsSetup initialCourses={[canvasCourse]} />, async (container) => {
      await confirmCanvasCourse(container);
      await click(buttonNamed(container, "Not now"));
      expect(container.textContent).not.toContain("Get a reminder before work is due?");
      expect(window.localStorage.getItem("priority-notification-prompt-dismissed")).toBe("1");
    });
  });

  it("does not offer after a dismissal, an edit, or once permission was answered", async () => {
    mockSaveGradeSetup.mockResolvedValue(savedOk);
    window.localStorage.setItem("priority-notification-prompt-dismissed", "1");
    await withMounted(<WeightsSetup initialCourses={[canvasCourse]} />, async (container) => {
      await confirmCanvasCourse(container);
      expect(container.textContent).not.toContain("Get a reminder before work is due?");
    });

    window.localStorage.clear();
    setPermission("denied");
    await withMounted(<WeightsSetup initialCourses={[canvasCourse]} />, async (container) => {
      await confirmCanvasCourse(container);
      expect(container.textContent).not.toContain("Get a reminder before work is due?");
    });

    setPermission("default");
    await withMounted(<WeightsSetup initialCourses={[confirmedCourse]} />, async (container) => {
      await click(buttonNamed(container, "Edit setup"));
      await click(buttonNamed(container, "Save changes"));
      expect(container.textContent).not.toContain("Get a reminder before work is due?");
    });
  });
});
