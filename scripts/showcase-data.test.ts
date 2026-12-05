import { describe, expect, it } from "vitest";
import { assignmentShares } from "@/lib/grade-share";
import { calculateCourseGrade } from "@/lib/grade-engine";
import { parseSavedSetup } from "@/lib/grade-setup";
import { rankOpenWork } from "@/lib/ranking";
import { createShowcaseData } from "./showcase-data";

const NOW = new Date("2026-11-27T17:00:00.000Z");

function newYorkDay(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

describe("showcase data", () => {
  it("provides several graded current courses and upcoming ungraded work", () => {
    const courses = createShowcaseData(NOW);

    expect(courses.length).toBeGreaterThan(1);
    for (const course of courses) {
      expect(course.categories.reduce((total, category) => total + category.weight, 0)).toBe(100);
      expect(course.assignments.some((assignment) => assignment.score !== null)).toBe(true);

      const openAssignments = course.assignments.filter((assignment) => assignment.score === null);
      expect(openAssignments.length).toBeGreaterThan(0);
      expect(openAssignments.every((assignment) => assignment.gradedAt === null)).toBe(true);
      expect(openAssignments.every((assignment) => assignment.dueAt > NOW)).toBe(true);
      expect(
        openAssignments.every((assignment) => course.categories.some((category) => category.name === assignment.category)),
      ).toBe(true);
    }
  });

  it("keeps upcoming work on future New York calendar days", () => {
    const courses = createShowcaseData(NOW);
    const today = newYorkDay(NOW);

    for (const course of courses) {
      for (const assignment of course.assignments.filter((item) => item.score === null)) {
        expect(newYorkDay(assignment.dueAt) > today).toBe(true);
      }
    }
  });

  it("produces calculated course grades and ranked open work", () => {
    const courses = createShowcaseData(NOW);

    for (const course of courses) {
      const assignments = course.assignments.map((assignment) => ({
        id: assignment.canvasId,
        pointsPossible: assignment.pointsPossible,
        grade: assignment.score === null ? null : { score: assignment.score },
      }));
      const setup = parseSavedSetup({
        categories: course.categories,
        assignmentMappings: course.assignments.map(({ canvasId, category }) => ({
          assignmentId: canvasId,
          category,
        })),
        finalExamWeight: 0,
        cutoffs: { A: 90, B: 80, C: 70, D: 60, F: 0 },
        classDetails: { instructor: course.instructor, section: course.section, credits: course.credits },
        unsupportedRules: [],
      });

      expect(setup).not.toBeNull();
      if (!setup) {
        continue;
      }

      expect(calculateCourseGrade(setup, assignments).grade.status).toBe("calculated");

      const shares = assignmentShares(setup, assignments);
      const ranked = rankOpenWork(
        course.assignments.map((assignment) => ({
          assignmentId: assignment.canvasId,
          courseId: course.canvasId,
          courseName: course.name,
          title: assignment.title,
          dueAt: assignment.dueAt,
          share: shares.find((share) => share.assignmentId === assignment.canvasId)?.share ?? null,
          hours: null,
          graded: assignment.score !== null,
        })),
        NOW,
      );
      expect(ranked.length).toBeGreaterThan(0);
      expect(ranked.every((item) => item.score !== null)).toBe(true);
    }
  });
});
