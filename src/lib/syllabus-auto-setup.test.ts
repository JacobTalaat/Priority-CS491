import { describe, expect, it } from "vitest";
import type { SyllabusSuggestions } from "@/lib/syllabus-reader";
import { buildSyllabusSetup, type SyllabusSetupInput } from "./syllabus-auto-setup";

function suggestions(overrides: Partial<SyllabusSuggestions> = {}): SyllabusSuggestions {
  return {
    categories: [
      { name: "Homework", weight: 30 },
      { name: "Quizzes", weight: 20 },
      { name: "Exams", weight: 50 },
    ],
    finalExamWeight: null,
    cutoffs: { A: 90, B: 80 },
    latePolicy: "10% off per day",
    officeHours: "Tue 2-3pm",
    contacts: [{ name: "Dr. Ruiz", role: "Instructor", email: "ruiz@example.edu" }],
    unsupportedRules: [],
    ...overrides,
  } as SyllabusSuggestions;
}

function input(overrides: Partial<SyllabusSetupInput> = {}): SyllabusSetupInput {
  return {
    suggestions: suggestions(),
    groups: [{ name: "Assignments", hasDropRules: false }],
    assignments: [
      { id: "a1", title: "Homework 1", pointsPossible: 10, groupName: "Assignments" },
      { id: "a2", title: "Quiz 3", pointsPossible: 5, groupName: "Assignments" },
      { id: "a3", title: "Midterm Exam", pointsPossible: 100, groupName: "Assignments" },
    ],
    ...overrides,
  };
}

describe("buildSyllabusSetup", () => {
  it("maps assignments by title when the Canvas group doesn't name a category", () => {
    const built = buildSyllabusSetup(input());
    expect(built).not.toBeNull();
    expect(built!.categories).toEqual([
      { name: "Homework", weight: 30 },
      { name: "Quizzes", weight: 20 },
      { name: "Exams", weight: 50 },
    ]);
    expect(built!.assignmentMappings).toEqual([
      { assignmentId: "a1", category: "Homework" },
      { assignmentId: "a2", category: "Quizzes" },
      { assignmentId: "a3", category: "Exams" },
    ]);
    expect(built!.finalExamWeight).toBe(0);
    expect(built!.cutoffs).toEqual({ A: 90, B: 80, F: 0 });
    expect(built!.classDetails).toMatchObject({
      officeHours: "Tue 2-3pm",
      latePolicy: "10% off per day",
      contacts: "Dr. Ruiz (Instructor) ruiz@example.edu",
    });
  });

  it("uses the Canvas group when the title names no category", () => {
    const built = buildSyllabusSetup(
      input({ assignments: [{ id: "a1", title: "Reading response 3", pointsPossible: 10, groupName: "Homework" }] }),
    );
    expect(built!.assignmentMappings).toEqual([{ assignmentId: "a1", category: "Homework" }]);
  });

  it("picks the more specific category when two fit a title", () => {
    const built = buildSyllabusSetup(
      input({
        suggestions: suggestions({
          categories: [
            { name: "Exams", weight: 60 },
            { name: "Final Exam", weight: 40 },
          ],
        }),
        assignments: [
          { id: "a1", title: "Final Exam", pointsPossible: 100, groupName: null },
          { id: "a2", title: "Exam 1", pointsPossible: 100, groupName: null },
        ],
      }),
    );
    expect(built!.assignmentMappings).toEqual([
      { assignmentId: "a1", category: "Final Exam" },
      { assignmentId: "a2", category: "Exams" },
    ]);
  });

  it("reads titles with no space before the number, and common short forms", () => {
    const built = buildSyllabusSetup(
      input({
        assignments: [
          { id: "a1", title: "Homework4", pointsPossible: 50, groupName: "Assignments" },
          { id: "a2", title: "Quiz5", pointsPossible: 20, groupName: "Assignments" },
          { id: "a3", title: "Midterm Exam2", pointsPossible: 100, groupName: "Assignments" },
          { id: "a4", title: "HW2 - solution check", pointsPossible: 5, groupName: "Assignments" },
        ],
      }),
    );
    expect(built!.assignmentMappings).toEqual([
      { assignmentId: "a1", category: "Homework" },
      { assignmentId: "a2", category: "Quizzes" },
      { assignmentId: "a3", category: "Exams" },
      { assignmentId: "a4", category: "Homework" },
    ]);
  });

  it("fits a title to a longer category name it partly shares", () => {
    const built = buildSyllabusSetup(
      input({
        suggestions: suggestions({
          categories: [
            { name: "Homework Assignments", weight: 40 },
            { name: "Exams", weight: 60 },
          ],
        }),
        assignments: [
          { id: "a1", title: "Homework4", pointsPossible: 50, groupName: null },
          { id: "a2", title: "Exam 1", pointsPossible: 100, groupName: null },
        ],
      }),
    );
    expect(built!.assignmentMappings).toEqual([
      { assignmentId: "a1", category: "Homework Assignments" },
      { assignmentId: "a2", category: "Exams" },
    ]);
  });

  it("still gives up when a partial fit is a tie", () => {
    expect(
      buildSyllabusSetup(
        input({
          suggestions: suggestions({
            categories: [
              { name: "Group Project", weight: 50 },
              { name: "Individual Project", weight: 50 },
            ],
          }),
          assignments: [{ id: "a1", title: "Project 2", pointsPossible: 10, groupName: null }],
        }),
      ),
    ).toBeNull();
  });

  it("leaves out an assignment the syllabus doesn't mention, even one worth points", () => {
    const built = buildSyllabusSetup(
      input({
        assignments: [
          { id: "a1", title: "Homework 1", pointsPossible: 10, groupName: "Assignments" },
          { id: "a2", title: "Absences", pointsPossible: 10, groupName: "Assignments" },
        ],
        groups: [{ name: "Assignments", hasDropRules: false }],
      }),
    );
    expect(built!.assignmentMappings).toEqual([{ assignmentId: "a1", category: "Homework" }]);
  });

  it("gives up when nothing on Canvas matches the syllabus", () => {
    expect(
      buildSyllabusSetup(
        input({ assignments: [{ id: "a1", title: "Lab 2", pointsPossible: 10, groupName: "Labs" }] }),
      ),
    ).toBeNull();
  });

  it("leaves out an unplaced assignment worth no points", () => {
    const built = buildSyllabusSetup(
      input({
        assignments: [
          { id: "a1", title: "Homework 1", pointsPossible: 10, groupName: null },
          { id: "a2", title: "Roll call", pointsPossible: 0, groupName: null },
        ],
      }),
    );
    expect(built!.assignmentMappings).toEqual([{ assignmentId: "a1", category: "Homework" }]);
  });

  it("gives up on a tie between equally specific categories", () => {
    expect(
      buildSyllabusSetup(
        input({ assignments: [{ id: "a1", title: "Homework quiz", pointsPossible: 10, groupName: null }] }),
      ),
    ).toBeNull();
  });

  it.each([
    ["a missing weight", { categories: [{ name: "Homework", weight: null }, { name: "Exams", weight: 100 }] }],
    ["weights that don't total 100", { categories: [{ name: "Homework", weight: 30 }, { name: "Exams", weight: 50 }] }],
    ["a separate final exam weight", { finalExamWeight: 20 }],
    ["no categories", { categories: [] }],
    ["two categories that read the same", { categories: [{ name: "Quiz", weight: 50 }, { name: "Quizzes", weight: 50 }] }],
  ])("gives up on %s", (_label, overrides) => {
    expect(buildSyllabusSetup(input({ suggestions: suggestions(overrides as Partial<SyllabusSuggestions>) }))).toBeNull();
  });

  it.each([
    "Each absence after three drops your grade by one percentage point.",
    "Late work drops 10% per day.",
    "Missing the lab drops a letter grade.",
    "Class attendance is mandatory. Each absence will result in a drop of one full percentage grade.",
    "Attendance is required; see the grading scale above.",
    "Extra credit is added on top of the final grade.",
    "Extra credit is excluded from the regular category weights.",
    "No make-up exams without a documented excuse.",
  ])("keeps a policy-only rule (%s) as a note", (rule) => {
    const built = buildSyllabusSetup(input({ suggestions: suggestions({ unsupportedRules: [rule] }) }));
    expect(built).not.toBeNull();
    expect(built!.classDetails.gradingNotes).toBe(rule);
  });

  it("leaves a rule it doesn't recognize as a policy note for the student to confirm", () => {
    expect(
      buildSyllabusSetup(input({ suggestions: suggestions({ unsupportedRules: ["Grades are finalized by committee."] }) })),
    ).toBeNull();
  });

  it("keeps rules it can't calculate as notes instead of giving up", () => {
    const built = buildSyllabusSetup(
      input({ suggestions: suggestions({ unsupportedRules: ["Each absence drops one percentage point.", "Extra credit up to 5%."] }) }),
    );
    expect(built).not.toBeNull();
    expect(built!.unsupportedRules).toEqual([]);
    expect(built!.classDetails.gradingNotes).toBe("Each absence drops one percentage point.\nExtra credit up to 5%.");
  });

  it("puts exams and projects filed in Canvas's default Assignments group in their own categories", () => {
    const built = buildSyllabusSetup(
      input({
        suggestions: suggestions({
          categories: [
            { name: "Assignments", weight: 15 },
            { name: "Attendance", weight: 5 },
            { name: "Midterm Exam 1", weight: 20 },
            { name: "Midterm Exam 2", weight: 20 },
            { name: "Project", weight: 40 },
          ],
        }),
        groups: [{ name: "Assignments", hasDropRules: false }, { name: "Imported Assignments", hasDropRules: false }],
        assignments: [
          { id: "a1", title: "HW1", pointsPossible: 10, groupName: "Assignments" },
          { id: "a2", title: "Attendance 12", pointsPossible: 1, groupName: "Imported Assignments" },
          { id: "a3", title: "Midterm 1", pointsPossible: 100, groupName: "Assignments" },
          { id: "a4", title: "Midterm2", pointsPossible: 100, groupName: "Assignments" },
          { id: "a5", title: "Project Final Report and Materials", pointsPossible: 50, groupName: "Assignments" },
          { id: "a6", title: "Paper Discussion 1", pointsPossible: 5, groupName: "Assignments" },
        ],
      }),
    );
    expect(built!.assignmentMappings).toEqual([
      { assignmentId: "a1", category: "Assignments" },
      { assignmentId: "a2", category: "Attendance" },
      { assignmentId: "a3", category: "Midterm Exam 1" },
      { assignmentId: "a4", category: "Midterm Exam 2" },
      { assignmentId: "a5", category: "Project" },
      { assignmentId: "a6", category: "Assignments" },
    ]);
  });

  it.each([
    "The lowest quiz score is dropped.",
    "Best 5 of 6 homework assignments count.",
    "Exam scores may be curved.",
    "Two quizzes will be dropped.",
    "The final exam replaces your lowest midterm.",
    "Only the best five of six homework scores count.",
    "A replacement exam may substitute for the midterm score.",
    "Drop two quiz scores worth 10 points each.",
    "Your two worst homework scores do not count.",
    "One quiz is excluded from the average.",
    "The final counts double.",
    "The midterm is curved.",
    "The three smallest quiz scores are discarded.",
    "Extra credit quizzes replace your lowest quiz.",
    "Late homework with the top score counts double.",
    "Participation grades are scaled to 10 points.",
    "Exam grades are rounded up at .5.",
    "Homework scores below 50 are removed from the average.",
  ])("leaves a rule that changes the math (%s) for the student to confirm", (rule) => {
    expect(buildSyllabusSetup(input({ suggestions: suggestions({ unsupportedRules: [rule] }) }))).toBeNull();
  });

  it("applies a syllabus with extra credit on top of the 100", () => {
    const built = buildSyllabusSetup(
      input({
        suggestions: suggestions({
          categories: [
            { name: "Homework", weight: 30 },
            { name: "Quizzes", weight: 20 },
            { name: "Exams", weight: 50 },
            { name: "In-class activities", weight: 5, extraCredit: true },
          ],
        }),
      }),
    );
    expect(built!.categories).toContainEqual({ name: "In-class activities", weight: 5, extraCredit: true });
  });

  it("gives up when a Canvas group drops scores", () => {
    expect(buildSyllabusSetup(input({ groups: [{ name: "Assignments", hasDropRules: true }] }))).toBeNull();
  });

  it("drops cutoffs that don't validate instead of the whole setup", () => {
    const built = buildSyllabusSetup(input({ suggestions: suggestions({ cutoffs: { A: 190 } }) }));
    expect(built).not.toBeNull();
    expect(built!.cutoffs).toEqual({});
  });

  it("adds an implied F at 0 when the scale stops above it", () => {
    const built = buildSyllabusSetup(input({ suggestions: suggestions({ cutoffs: { A: 80, D: 45 } }) }));
    expect(built!.cutoffs).toEqual({ A: 80, D: 45, F: 0 });
  });

  it("keeps a scale that already has a bottom", () => {
    const withF = buildSyllabusSetup(input({ suggestions: suggestions({ cutoffs: { A: 90, F: 50 } }) }));
    expect(withF!.cutoffs).toEqual({ A: 90, F: 50 });
    const withZero = buildSyllabusSetup(input({ suggestions: suggestions({ cutoffs: { A: 90, E: 0 } }) }));
    expect(withZero!.cutoffs).toEqual({ A: 90, E: 0 });
  });
});
