import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  courseFindUnique: vi.fn(),
  syllabusCreate: vi.fn(),
  syllabusUpdateMany: vi.fn(),
  setupCreate: vi.fn(),
  setupUpdateMany: vi.fn(),
  setupDeleteMany: vi.fn(),
  find: vi.fn(),
  readPdf: vi.fn(),
  readSuggestions: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    course: { findUnique: m.courseFindUnique },
    courseSyllabus: { create: m.syllabusCreate, updateMany: m.syllabusUpdateMany },
    courseGradeSetup: { create: m.setupCreate, updateMany: m.setupUpdateMany, deleteMany: m.setupDeleteMany },
  },
}));
vi.mock("./canvas-syllabus", () => ({ findCanvasSyllabus: m.find }));
vi.mock("@/lib/syllabus-document", () => ({ readSyllabusDocument: m.readPdf }));
vi.mock("@/lib/syllabus-reader", () => ({ readSyllabusSuggestions: m.readSuggestions }));

import { applySyllabusSetup } from "./syllabus-setup";

const CREDENTIALS = { baseUrl: "https://canvas.example.edu", token: "t" };
const COURSE = { id: "course-1", canvasId: "55" };
const SUGGESTIONS = {
  categories: [
    { name: "Homework", weight: 40 },
    { name: "Exams", weight: 60 },
  ],
  finalExamWeight: null,
  cutoffs: {},
  latePolicy: null,
  officeHours: null,
  contacts: [],
  unsupportedRules: [],
};

function courseRow(overrides: Record<string, unknown> = {}) {
  return {
    assignmentGroups: [{ name: "Homework", hasDropRules: false }, { name: "Exams", hasDropRules: false }],
    assignments: [
      { id: "a1", title: "HW 1", pointsPossible: 10, assignmentGroup: { name: "Homework" } },
      { id: "a2", title: "Midterm", pointsPossible: 100, assignmentGroup: { name: "Exams" } },
    ],
    gradeSetup: null,
    syllabus: null,
    ...overrides,
  };
}

const TEXT_FOUND = { kind: "text", fileName: "Canvas syllabus page", fingerprint: "text:abc", text: "Homework 40% Exams 60%" };

describe("applySyllabusSetup", () => {
  beforeEach(() => {
    for (const fn of Object.values(m)) {
      fn.mockReset();
    }
    m.courseFindUnique.mockResolvedValue(courseRow());
    m.find.mockResolvedValue(TEXT_FOUND);
    m.readSuggestions.mockResolvedValue({ ok: true, suggestions: SUGGESTIONS });
  });

  it("reads a found syllabus and confirms its weights as a syllabus setup", async () => {
    const budget = { readsLeft: 2 };
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", budget)).resolves.toBe("applied");
    expect(budget.readsLeft).toBe(1);
    expect(m.readSuggestions).toHaveBeenCalledWith("Homework 40% Exams 60%", "user-1");
    expect(m.syllabusCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ courseId: "course-1", source: "canvas", fingerprint: "text:abc#rules3" }),
    });
    expect(m.setupCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        courseId: "course-1",
        source: "syllabus",
        categories: SUGGESTIONS.categories,
        assignmentMappings: [
          { assignmentId: "a1", category: "Homework" },
          { assignmentId: "a2", category: "Exams" },
        ],
      }),
    });
  });

  it("reads a PDF through the PDF reader", async () => {
    m.find.mockResolvedValue({ kind: "file", fileName: "syllabus.pdf", fingerprint: "file:9:x", download: async () => new Uint8Array([1, 2, 3]) });
    m.readPdf.mockResolvedValue({ ok: true, text: "pdf text", pageCount: 4 });
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 1 })).resolves.toBe("applied");
    expect(m.syllabusCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ fileName: "syllabus.pdf", sizeBytes: 3, pageCount: 4, text: "pdf text" }),
    });
  });

  it.each([
    ["a setup the student saved", { gradeSetup: { source: "student" } }],
    ["a setup built from Canvas weights", { gradeSetup: { source: "canvas" } }],
    ["a syllabus the student uploaded", { syllabus: { source: "upload", fingerprint: null } }],
  ])("leaves a course with %s alone", async (_label, overrides) => {
    m.courseFindUnique.mockResolvedValue(courseRow(overrides));
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 2 })).resolves.toBe("skipped");
    expect(m.find).not.toHaveBeenCalled();
  });

  it("doesn't read the same syllabus twice", async () => {
    m.courseFindUnique.mockResolvedValue(courseRow({ syllabus: { source: "canvas", fingerprint: "text:abc#rules3" } }));
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 2 })).resolves.toBe("unchanged");
    expect(m.readSuggestions).not.toHaveBeenCalled();
  });

  it("places assignments posted after the syllabus was read, without reading it again", async () => {
    m.courseFindUnique.mockResolvedValue(
      courseRow({
        syllabus: { source: "canvas", fingerprint: "text:abc#rules3" },
        gradeSetup: {
          source: "syllabus",
          categories: SUGGESTIONS.categories,
          assignmentMappings: [{ assignmentId: "a1", category: "Homework" }],
        },
        assignments: [
          { id: "a1", title: "HW 1", pointsPossible: 10, assignmentGroup: { name: "Homework" } },
          { id: "a2", title: "Midterm", pointsPossible: 100, assignmentGroup: { name: "Exams" } },
          { id: "a3", title: "Final Exam", pointsPossible: 100, assignmentGroup: null },
          { id: "a4", title: "Course survey", pointsPossible: 0, assignmentGroup: null },
        ],
      }),
    );
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 2 })).resolves.toBe("unchanged");
    expect(m.readSuggestions).not.toHaveBeenCalled();
    expect(m.setupUpdateMany).toHaveBeenCalledWith({
      where: { courseId: "course-1", source: "syllabus" },
      data: {
        assignmentMappings: [
          { assignmentId: "a1", category: "Homework" },
          { assignmentId: "a2", category: "Exams" },
          { assignmentId: "a3", category: "Exams" },
        ],
      },
    });
  });

  it("leaves an unchanged setup alone when nothing new was posted", async () => {
    m.courseFindUnique.mockResolvedValue(
      courseRow({
        syllabus: { source: "canvas", fingerprint: "text:abc#rules3" },
        gradeSetup: {
          source: "syllabus",
          categories: SUGGESTIONS.categories,
          assignmentMappings: [
            { assignmentId: "a1", category: "Homework" },
            { assignmentId: "a2", category: "Exams" },
          ],
        },
      }),
    );
    await applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 2 });
    expect(m.setupUpdateMany).not.toHaveBeenCalled();
  });

  it("reads a syllabus again once when it was read under older rules", async () => {
    m.courseFindUnique.mockResolvedValue(courseRow({ syllabus: { source: "canvas", fingerprint: "text:abc" } }));
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 2 })).resolves.toBe("applied");
    expect(m.readSuggestions).toHaveBeenCalledTimes(1);
    expect(m.syllabusUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ fingerprint: "text:abc#rules3" }) }),
    );
  });

  it("waits for a later sync when the read budget is spent", async () => {
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 0 })).resolves.toBe("no-budget");
    expect(m.readSuggestions).not.toHaveBeenCalled();
  });

  it("saves nothing when the AI read fails, so the next sync retries", async () => {
    m.readSuggestions.mockResolvedValue({ ok: false, error: "busy" });
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 1 })).resolves.toBe("read-failed");
    expect(m.syllabusCreate).not.toHaveBeenCalled();
    expect(m.setupCreate).not.toHaveBeenCalled();
  });

  it("keeps the syllabus but confirms nothing when the weights are incomplete", async () => {
    m.readSuggestions.mockResolvedValue({ ok: true, suggestions: { ...SUGGESTIONS, categories: [{ name: "Homework", weight: null }] } });
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 1 })).resolves.toBe("saved-for-review");
    expect(m.syllabusCreate).toHaveBeenCalled();
    expect(m.setupCreate).not.toHaveBeenCalled();
  });

  it("updates only its own rows when the professor replaces the syllabus", async () => {
    m.courseFindUnique.mockResolvedValue(
      courseRow({ syllabus: { source: "canvas", fingerprint: "text:old" }, gradeSetup: { source: "syllabus" } }),
    );
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 1 })).resolves.toBe("applied");
    expect(m.syllabusUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { courseId: "course-1", source: "canvas" } }),
    );
    expect(m.setupUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { courseId: "course-1", source: "syllabus" } }),
    );
  });

  it("removes its old setup when a replaced syllabus no longer reads cleanly", async () => {
    m.courseFindUnique.mockResolvedValue(
      courseRow({ syllabus: { source: "canvas", fingerprint: "text:old" }, gradeSetup: { source: "syllabus" } }),
    );
    m.readSuggestions.mockResolvedValue({ ok: true, suggestions: { ...SUGGESTIONS, categories: [{ name: "Homework", weight: null }] } });
    await applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 1 });
    expect(m.setupDeleteMany).toHaveBeenCalledWith({ where: { courseId: "course-1", source: "syllabus" } });
  });

  it("yields to a student's save that wins the race", async () => {
    m.setupCreate.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 1 })).resolves.toBe("applied");
  });

  it("fingerprints a Google Drive file by its contents", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    m.find.mockResolvedValue({ kind: "file", fileName: "Syllabus", fingerprint: null, download: async () => bytes });
    m.readPdf.mockResolvedValue({ ok: true, text: "docx text", pageCount: 1 });
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 1 })).resolves.toBe("applied");
    const saved = m.syllabusCreate.mock.calls[0][0].data.fingerprint as string;
    expect(saved).toMatch(/^content:[0-9a-f]{32}#rules3$/);

    // The same bytes on the next sync aren't read again.
    m.courseFindUnique.mockResolvedValue(courseRow({ syllabus: { source: "canvas", fingerprint: saved }, gradeSetup: { source: "syllabus" } }));
    m.readSuggestions.mockClear();
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", { readsLeft: 1 })).resolves.toBe("unchanged");
    expect(m.readSuggestions).not.toHaveBeenCalled();
  });

  it("treats a Google file it can't open (shared only inside the school) as unreadable", async () => {
    m.find.mockResolvedValue({ kind: "file", fileName: "Syllabus", fingerprint: null, download: async () => new TextEncoder().encode("<!doctype html>sign in") });
    m.readPdf.mockResolvedValue({ ok: false, reason: "unreadable" });
    const budget = { readsLeft: 1 };
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", budget)).resolves.toBe("unreadable");
    expect(budget.readsLeft).toBe(1);
    expect(m.syllabusCreate).not.toHaveBeenCalled();
  });

  it("reports an unreadable PDF without spending the budget", async () => {
    m.find.mockResolvedValue({ kind: "file", fileName: "s.pdf", fingerprint: "file:1:x", download: async () => null });
    const budget = { readsLeft: 1 };
    await expect(applySyllabusSetup(CREDENTIALS, COURSE, "user-1", budget)).resolves.toBe("unreadable");
    expect(budget.readsLeft).toBe(1);
  });
});
