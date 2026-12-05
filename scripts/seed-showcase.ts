import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "../src/generated/prisma/client";
import { createShowcaseData } from "./showcase-data";

const COURSE_PREFIX = "priority-showcase-course:";

function requireShowcaseEmail(): string {
  const email = process.env.SHOWCASE_ACCOUNT_EMAIL?.trim().toLowerCase();
  if (!email || !email.includes("@")) {
    throw new Error("Set SHOWCASE_ACCOUNT_EMAIL to the email of a dedicated Priority account.");
  }
  return email;
}

async function seed() {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("Set DATABASE_URL to the database for the dedicated showcase account.");
  }

  const email = requireShowcaseEmail();
  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl }) });
  try {
    const user = await prisma.user.findUnique({
      where: { email },
      select: { id: true, courses: { select: { canvasId: true } } },
    });
    if (!user) {
      throw new Error("No Priority user row exists for that email. Sign into Priority once, then retry.");
    }

    const existingNonShowcaseCourses = user.courses.filter(
      (course) => !course.canvasId.startsWith(COURSE_PREFIX),
    );
    if (existingNonShowcaseCourses.length > 0) {
      throw new Error(
        "This account already has non-showcase courses. Use a dedicated empty account; no data was changed.",
      );
    }

    const courses = createShowcaseData(new Date());
    await prisma.$transaction(async (tx) => {
      for (const courseSeed of courses) {
        const course = await tx.course.upsert({
          where: { userId_canvasId: { userId: user.id, canvasId: courseSeed.canvasId } },
          create: {
            userId: user.id,
            canvasId: courseSeed.canvasId,
            name: courseSeed.name,
            courseCode: courseSeed.courseCode,
            term: courseSeed.term,
            termEndsAt: courseSeed.termEndsAt,
            isCurrent: true,
          },
          update: {
            name: courseSeed.name,
            courseCode: courseSeed.courseCode,
            term: courseSeed.term,
            termEndsAt: courseSeed.termEndsAt,
            isCurrent: true,
          },
        });

        const groups = new Map<string, string>();
        for (const [position, category] of courseSeed.categories.entries()) {
          const group = await tx.assignmentGroup.upsert({
            where: {
              courseId_canvasId: {
                courseId: course.id,
                canvasId: `priority-showcase-group:${courseSeed.key}:${position}`,
              },
            },
            create: {
              courseId: course.id,
              canvasId: `priority-showcase-group:${courseSeed.key}:${position}`,
              name: category.name,
              groupWeight: category.weight,
              position,
            },
            update: {
              name: category.name,
              groupWeight: category.weight,
              position,
            },
            select: { id: true },
          });
          groups.set(category.name, group.id);
        }

        const assignmentMappings: { assignmentId: string; category: string }[] = [];
        const seededAssignmentIds: string[] = [];
        for (const assignmentSeed of courseSeed.assignments) {
          const groupId = groups.get(assignmentSeed.category);
          if (!groupId) {
            throw new Error(`Missing showcase assignment group: ${assignmentSeed.category}`);
          }
          const assignment = await tx.assignment.upsert({
            where: {
              courseId_canvasId: {
                courseId: course.id,
                canvasId: assignmentSeed.canvasId,
              },
            },
            create: {
              courseId: course.id,
              assignmentGroupId: groupId,
              canvasId: assignmentSeed.canvasId,
              title: assignmentSeed.title,
              description: "Synthetic showcase assignment.",
              dueAt: assignmentSeed.dueAt,
              hasDueDate: true,
              pointsPossible: assignmentSeed.pointsPossible,
              htmlUrl: null,
            },
            update: {
              assignmentGroupId: groupId,
              title: assignmentSeed.title,
              description: "Synthetic showcase assignment.",
              dueAt: assignmentSeed.dueAt,
              hasDueDate: true,
              pointsPossible: assignmentSeed.pointsPossible,
              htmlUrl: null,
            },
            select: { id: true },
          });
          seededAssignmentIds.push(assignment.id);
          assignmentMappings.push({
            assignmentId: assignment.id,
            category: assignmentSeed.category,
          });

          if (assignmentSeed.score === null) {
            await tx.grade.deleteMany({ where: { assignmentId: assignment.id } });
          } else {
            if (!assignmentSeed.gradedAt) {
              throw new Error(`Missing showcase grade date: ${assignmentSeed.canvasId}`);
            }
            await tx.grade.upsert({
              where: { assignmentId: assignment.id },
              create: {
                assignmentId: assignment.id,
                score: assignmentSeed.score,
                gradedAt: assignmentSeed.gradedAt,
                submittedAt: assignmentSeed.gradedAt,
                isManual: false,
              },
              update: {
                score: assignmentSeed.score,
                gradedAt: assignmentSeed.gradedAt,
                submittedAt: assignmentSeed.gradedAt,
                isManual: false,
                excused: false,
              },
            });
          }
        }

        await tx.itemState.deleteMany({
          where: { userId: user.id, assignmentId: { in: seededAssignmentIds } },
        });

        const categories: Prisma.InputJsonValue = courseSeed.categories.map(({ name, weight }) => ({
          name,
          weight,
        }));
        const mappings: Prisma.InputJsonValue = assignmentMappings;
        const classDetails: Prisma.InputJsonValue = {
          instructor: courseSeed.instructor,
          section: courseSeed.section,
          credits: courseSeed.credits,
        };
        const cutoffs: Prisma.InputJsonValue = { A: 90, B: 80, C: 70, D: 60, F: 0 };
        const unsupportedRules: Prisma.InputJsonValue = [];

        await tx.courseGradeSetup.upsert({
          where: { courseId: course.id },
          create: {
            courseId: course.id,
            categories,
            assignmentMappings: mappings,
            finalExamWeight: 0,
            cutoffs,
            classDetails,
            unsupportedRules,
          },
          update: {
            categories,
            assignmentMappings: mappings,
            finalExamWeight: 0,
            cutoffs,
            classDetails,
            unsupportedRules,
            confirmedAt: new Date(),
          },
        });
      }
    });

    console.log(`Seeded ${courses.length} synthetic showcase courses and their assignments.`);
  } finally {
    await prisma.$disconnect();
  }
}

seed().catch((error: unknown) => {
  console.error("Showcase data seeding failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
