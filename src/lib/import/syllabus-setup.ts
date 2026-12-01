import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { buildSyllabusSetup, mapToCategories } from "@/lib/syllabus-auto-setup";
import { readSyllabusSuggestions } from "@/lib/syllabus-reader";
import { readSyllabusDocument } from "@/lib/syllabus-document";
import { findCanvasSyllabus } from "./canvas-syllabus";

// How many syllabi one sync may send to the AI. Each read can take most of a
// minute, so a student with many classes gets the rest on later syncs.
export type SyllabusBudget = { readsLeft: number };

export type SyllabusSetupOutcome =
  | "skipped"
  | "not-found"
  | "unchanged"
  | "no-budget"
  | "unreadable"
  | "read-failed"
  | "saved-for-review"
  | "applied";

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "P2002"
  );
}

// Bumped whenever the rules for turning a read into a setup change, so a
// syllabus read under older rules is read once more instead of keeping the
// old result until the professor replaces it. Saved as part of the fingerprint.
export const SYLLABUS_RULES_VERSION = 3;

function versioned(fingerprint: string): string {
  return `${fingerprint}#rules${SYLLABUS_RULES_VERSION}`;
}

type CourseRow = {
  assignments: { id: string; title: string; pointsPossible: number; assignmentGroup: { name: string } | null }[];
  gradeSetup: { source: string; categories: unknown; assignmentMappings: unknown } | null;
};

// The syllabus hasn't changed, but the professor may have posted work since it
// was read (the final, a new quiz). Those are placed in the saved categories
// the same way, without reading the syllabus again. Existing placements stay,
// including any the student made, and only a syllabus setup is touched.
async function placeNewAssignments(courseId: string, row: CourseRow): Promise<void> {
  const setup = row.gradeSetup;
  if (setup?.source !== "syllabus" || !Array.isArray(setup.categories) || !Array.isArray(setup.assignmentMappings)) {
    return;
  }
  const existing = setup.assignmentMappings as { assignmentId: string; category: string }[];
  const placed = new Set(existing.map((mapping) => mapping.assignmentId));
  const unplaced = row.assignments.filter((assignment) => !placed.has(assignment.id));
  if (unplaced.length === 0) {
    return;
  }
  const names = (setup.categories as { name?: unknown }[])
    .map((category) => category.name)
    .filter((name): name is string => typeof name === "string");
  const added = mapToCategories(
    names,
    unplaced.map((assignment) => ({
      id: assignment.id,
      title: assignment.title,
      pointsPossible: assignment.pointsPossible,
      groupName: assignment.assignmentGroup?.name ?? null,
    })),
  );
  if (added.length === 0) {
    return;
  }
  await prisma.courseGradeSetup.updateMany({
    where: { courseId, source: "syllabus" },
    data: { assignmentMappings: [...existing, ...added] },
  });
}

// Finds the course's syllabus on Canvas, reads it, and saves the weights when
// the syllabus states them completely (source "syllabus"). A setup the student
// saved or one built from Canvas weights is never touched, and neither is a
// syllabus the student uploaded. Every write is scoped to rows this step owns,
// so a student's save made meanwhile always wins.
export async function applySyllabusSetup(
  credentials: { baseUrl: string; token: string },
  course: { id: string; canvasId: string },
  userId: string,
  budget: SyllabusBudget,
): Promise<SyllabusSetupOutcome> {
  const row = await prisma.course.findUnique({
    where: { id: course.id },
    select: {
      assignmentGroups: { select: { name: true, hasDropRules: true } },
      assignments: {
        select: { id: true, title: true, pointsPossible: true, assignmentGroup: { select: { name: true } } },
        orderBy: [{ title: "asc" }, { id: "asc" }],
      },
      gradeSetup: { select: { source: true, categories: true, assignmentMappings: true } },
      syllabus: { select: { source: true, fingerprint: true } },
    },
  });
  if (!row) {
    return "skipped";
  }
  if ((row.gradeSetup && row.gradeSetup.source !== "syllabus") || row.syllabus?.source === "upload") {
    return "skipped";
  }

  const found = await findCanvasSyllabus(credentials, course.canvasId);
  if (!found) {
    return "not-found";
  }
  if (found.fingerprint !== null && row.syllabus?.fingerprint === versioned(found.fingerprint)) {
    await placeNewAssignments(course.id, row);
    return "unchanged";
  }
  if (budget.readsLeft <= 0) {
    return "no-budget";
  }

  let text: string;
  let pageCount = 1;
  let sizeBytes: number;
  let fingerprint: string;
  if (found.kind === "file") {
    const bytes = await found.download();
    if (!bytes) {
      return "unreadable";
    }
    // A file with no version to compare (one on Google Drive) is compared by
    // its contents, so an unchanged one isn't sent to the AI again.
    fingerprint = versioned(
      found.fingerprint ?? `content:${createHash("sha256").update(bytes).digest("hex").slice(0, 32)}`,
    );
    if (row.syllabus?.fingerprint === fingerprint) {
      await placeNewAssignments(course.id, row);
      return "unchanged";
    }
    const read = await readSyllabusDocument(bytes);
    if (!read.ok) {
      return "unreadable";
    }
    text = read.text;
    pageCount = read.pageCount;
    sizeBytes = bytes.length;
  } else {
    text = found.text;
    sizeBytes = Buffer.byteLength(text);
    fingerprint = versioned(found.fingerprint);
  }

  budget.readsLeft -= 1;
  const read = await readSyllabusSuggestions(text, userId);
  // Not remembered, so the next sync tries again (the AI may be out of budget).
  if (!read.ok) {
    return "read-failed";
  }

  const syllabusData = {
    fileName: found.fileName,
    sizeBytes,
    pageCount,
    text,
    extractedAt: new Date(),
    source: "canvas",
    fingerprint,
  };
  if (row.syllabus) {
    await prisma.courseSyllabus.updateMany({ where: { courseId: course.id, source: "canvas" }, data: syllabusData });
  } else {
    try {
      await prisma.courseSyllabus.create({ data: { courseId: course.id, ...syllabusData } });
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
    }
  }

  const built = buildSyllabusSetup({
    suggestions: read.suggestions,
    groups: row.assignmentGroups,
    assignments: row.assignments.map((assignment) => ({
      id: assignment.id,
      title: assignment.title,
      pointsPossible: assignment.pointsPossible,
      groupName: assignment.assignmentGroup?.name ?? null,
    })),
  });
  if (!built) {
    // A replaced syllabus that no longer reads cleanly leaves nothing applied
    // from the old one.
    if (row.gradeSetup) {
      await prisma.courseGradeSetup.deleteMany({ where: { courseId: course.id, source: "syllabus" } });
    }
    return "saved-for-review";
  }
  const setupData = {
    categories: built.categories,
    assignmentMappings: built.assignmentMappings,
    finalExamWeight: built.finalExamWeight,
    cutoffs: built.cutoffs,
    classDetails: built.classDetails,
    unsupportedRules: [],
    confirmedAt: new Date(),
  };
  if (row.gradeSetup) {
    await prisma.courseGradeSetup.updateMany({ where: { courseId: course.id, source: "syllabus" }, data: setupData });
  } else {
    try {
      await prisma.courseGradeSetup.create({ data: { courseId: course.id, source: "syllabus", ...setupData } });
    } catch (error) {
      if (!isUniqueViolation(error)) {
        throw error;
      }
    }
  }
  return "applied";
}
