import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockVerifyAccessToken, mockUserFindUnique, mockCourseFindMany } = vi.hoisted(() => ({
  mockVerifyAccessToken: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockCourseFindMany: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  verifyAccessToken: mockVerifyAccessToken,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mockUserFindUnique },
    course: { findMany: mockCourseFindMany },
  },
}));

import { GET } from "./route";

function request(withSession = true) {
  const headers = new Headers();
  if (withSession) {
    headers.set("Authorization", "Bearer app-token");
  }
  return new Request("http://localhost/api/canvas/courses", { headers });
}

function authUserRow() {
  return {
    id: "user-1",
    email: "student@example.com",
  };
}

// getUserFromRequest and getCanvasStatus both go through prisma.user.findUnique:
// the auth lookup is keyed by authUserId and returns the row, the canvas status
// lookup is keyed by id and returns the test's own row.
function stubUserFindUnique(ownLookup: unknown) {
  mockUserFindUnique.mockImplementation(async (args: { where: Record<string, unknown> }) => {
    if (args.where && "authUserId" in args.where) {
      return authUserRow();
    }
    return ownLookup;
  });
}

describe("GET /api/canvas/courses", () => {
  beforeEach(() => {
    mockVerifyAccessToken.mockReset().mockResolvedValue({
      authUserId: "auth-user-1",
      email: "student@example.com",
    });
    mockUserFindUnique.mockReset();
    mockCourseFindMany.mockReset();
  });

  it("returns only current-term courses belonging to the authenticated user", async () => {
    const courses = [
      {
        id: "course-1",
        name: "Algorithms",
        courseCode: "CS-341",
        term: "Fall 2026",
        termEndsAt: null,
        gradeSetup: null,
        assignments: [
          { id: "assignment-1", title: "Homework 1", pointsPossible: 100, grade: { score: 80, excused: false } },
        ],
      },
    ];
    stubUserFindUnique({
      canvasTokenCipher: "cipher",
      canvasTokenIv: "iv",
      canvasTokenTag: "tag",
      canvasBaseUrl: "https://canvas.example.edu",
    });
    mockCourseFindMany.mockResolvedValue(courses);

    const response = await GET(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      connected: true,
      courses: [
        {
          id: "course-1",
          name: "Algorithms",
          grade: { engine: "points", grade: { status: "calculated", percentage: 80 } },
        },
      ],
    });
    expect(mockCourseFindMany).toHaveBeenCalledWith({
      where: { userId: "user-1", isCurrent: true },
      select: {
        id: true,
        name: true,
        courseCode: true,
        term: true,
        termEndsAt: true,
        gradeSetup: {
          select: {
            categories: true,
            assignmentMappings: true,
            finalExamWeight: true,
            cutoffs: true,
            classDetails: true,
            unsupportedRules: true,
            confirmedAt: true,
            source: true,
          },
        },
        assignments: {
          select: {
            id: true,
            title: true,
            pointsPossible: true,
            grade: { select: { score: true, excused: true } },
          },
          orderBy: [{ title: "asc" }, { id: "asc" }],
        },
      },
      orderBy: [{ name: "asc" }, { id: "asc" }],
    });
  });

  it("returns no courses when Canvas is not connected", async () => {
    stubUserFindUnique({
      canvasTokenCipher: null,
      canvasTokenIv: null,
      canvasTokenTag: null,
      canvasBaseUrl: null,
    });

    const response = await GET(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ connected: false, courses: [] });
    expect(mockCourseFindMany).not.toHaveBeenCalled();
  });

  it("rejects requests without an app session", async () => {
    const response = await GET(request(false));

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mockUserFindUnique).not.toHaveBeenCalled();
    expect(mockCourseFindMany).not.toHaveBeenCalled();
  });
});
