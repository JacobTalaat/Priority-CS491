import { describe, expect, it } from "vitest";
import { parseGradeSetup } from "./grade-setup";

const VALID_SETUP = {
  categories: [
    { name: "Homework", weight: 30 },
    { name: "Exams", weight: 50 },
  ],
  assignmentMappings: [{ assignmentId: "assignment-1", category: "Homework" }],
  finalExamWeight: 20,
  cutoffs: { A: 90, B: 80, C: 70 },
  classDetails: { instructor: "Professor Example", section: "02" },
};

describe("parseGradeSetup", () => {
  it("accepts a complete setup and normalizes category names", () => {
    expect(parseGradeSetup(VALID_SETUP)).toEqual({
      ok: true,
      data: {
        categories: VALID_SETUP.categories,
        assignmentMappings: VALID_SETUP.assignmentMappings,
        finalExamWeight: 20,
        cutoffs: VALID_SETUP.cutoffs,
        classDetails: VALID_SETUP.classDetails,
      },
    });
  });

  it("rejects category and final-exam weights that do not total 100", () => {
    const result = parseGradeSetup({ ...VALID_SETUP, finalExamWeight: 19 });
    expect(result).toEqual({
      ok: false,
      error: "Category weights and the final exam weight must add up to 100.",
    });
  });

  it("rejects duplicate category names and invalid category weights", () => {
    expect(
      parseGradeSetup({
        ...VALID_SETUP,
        categories: [
          { name: "Homework", weight: 30 },
          { name: " homework ", weight: 50 },
        ],
      }),
    ).toMatchObject({ ok: false, error: "Category names must be unique." });
    expect(
      parseGradeSetup({
        ...VALID_SETUP,
        categories: [{ name: "Homework", weight: Number.NaN }],
      }),
    ).toMatchObject({ ok: false });
  });

  it("rejects assignments mapped to missing categories or mapped more than once", () => {
    expect(
      parseGradeSetup({
        ...VALID_SETUP,
        assignmentMappings: [{ assignmentId: "assignment-1", category: "Participation" }],
      }),
    ).toMatchObject({ ok: false, error: "Each assignment must map to an existing category." });
    expect(
      parseGradeSetup({
        ...VALID_SETUP,
        assignmentMappings: [
          { assignmentId: "assignment-1", category: "Homework" },
          { assignmentId: "assignment-1", category: "Exams" },
        ],
      }),
    ).toMatchObject({ ok: false, error: "An assignment cannot be mapped more than once." });
  });

  it("rejects invalid cutoffs and class details", () => {
    expect(parseGradeSetup({ ...VALID_SETUP, cutoffs: { A: 110 } })).toMatchObject({ ok: false });
    expect(parseGradeSetup({ ...VALID_SETUP, classDetails: { credits: Number.POSITIVE_INFINITY } })).toMatchObject({
      ok: false,
    });
  });

  it("accepts and trims unsupported rules", () => {
    const result = parseGradeSetup({ ...VALID_SETUP, unsupportedRules: ["  drop the lowest quiz  ", "curved"] });
    expect(result).toEqual({
      ok: true,
      data: {
        categories: VALID_SETUP.categories,
        assignmentMappings: VALID_SETUP.assignmentMappings,
        finalExamWeight: 20,
        cutoffs: VALID_SETUP.cutoffs,
        classDetails: VALID_SETUP.classDetails,
        unsupportedRules: ["drop the lowest quiz", "curved"],
      },
    });
  });

  it("reports unsupportedRules as absent when the field is omitted", () => {
    const result = parseGradeSetup(VALID_SETUP);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.data).not.toHaveProperty("unsupportedRules");
    expect(result).toEqual({
      ok: true,
      data: {
        categories: VALID_SETUP.categories,
        assignmentMappings: VALID_SETUP.assignmentMappings,
        finalExamWeight: 20,
        cutoffs: VALID_SETUP.cutoffs,
        classDetails: VALID_SETUP.classDetails,
      },
    });
  });

  it("keeps an explicit empty list as provided so a saved rule list can be cleared", () => {
    const result = parseGradeSetup({ ...VALID_SETUP, unsupportedRules: [] });
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.data.unsupportedRules).toEqual([]);
  });

  it("rejects a non-list unsupportedRules value instead of coercing it", () => {
    expect(parseGradeSetup({ ...VALID_SETUP, unsupportedRules: "drop the lowest" })).toMatchObject({
      ok: false,
      error: "Unsupported rules must be a list of at most 20 short text rules.",
    });
    expect(parseGradeSetup({ ...VALID_SETUP, unsupportedRules: null })).toMatchObject({ ok: false });
  });

  it("rejects unsupported rule entries that are not text, blank, or trimmed to nothing", () => {
    expect(parseGradeSetup({ ...VALID_SETUP, unsupportedRules: [7] })).toMatchObject({ ok: false });
    expect(parseGradeSetup({ ...VALID_SETUP, unsupportedRules: ["   "] })).toMatchObject({ ok: false });
  });

  it("rejects unsupported rules past 500 characters and lists past 20 entries", () => {
    expect(
      parseGradeSetup({ ...VALID_SETUP, unsupportedRules: ["x".repeat(501)] }),
    ).toMatchObject({ ok: false });
    expect(
      parseGradeSetup({ ...VALID_SETUP, unsupportedRules: Array.from({ length: 21 }, () => "drop one") }),
    ).toMatchObject({ ok: false });
  });

  describe("extra credit", () => {
    const base = {
      assignmentMappings: [],
      finalExamWeight: 0,
      cutoffs: {},
      classDetails: {},
    };

    it("leaves extra credit out of the must-total-100 check and keeps the flag", () => {
      const parsed = parseGradeSetup({
        ...base,
        categories: [
          { name: "Work", weight: 100 },
          { name: "Bonus", weight: 5, extraCredit: true },
        ],
      });
      expect(parsed.ok && parsed.data.categories).toEqual([
        { name: "Work", weight: 100 },
        { name: "Bonus", weight: 5, extraCredit: true },
      ]);
    });

    it("still requires the other categories to total 100", () => {
      expect(
        parseGradeSetup({ ...base, categories: [{ name: "Work", weight: 95 }, { name: "Bonus", weight: 5, extraCredit: true }] }).ok,
      ).toBe(false);
    });

    it("needs at least one category that isn't extra credit", () => {
      expect(parseGradeSetup({ ...base, categories: [{ name: "Bonus", weight: 100, extraCredit: true }] })).toEqual({
        ok: false,
        error: "Add at least one category that isn't extra credit.",
      });
    });

    it("drops a false flag so ordinary categories stay name and weight", () => {
      const parsed = parseGradeSetup({ ...base, categories: [{ name: "Work", weight: 100, extraCredit: false }] });
      expect(parsed.ok && parsed.data.categories).toEqual([{ name: "Work", weight: 100 }]);
    });

    it("rejects a flag that isn't true or false", () => {
      expect(parseGradeSetup({ ...base, categories: [{ name: "Work", weight: 100, extraCredit: "yes" }] }).ok).toBe(false);
    });
  });
});
