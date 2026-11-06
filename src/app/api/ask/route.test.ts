import { beforeEach, describe, expect, it, vi } from "vitest";

import { Prisma } from "@/generated/prisma/client";

const {
  mockVerifyAccessToken,
  mockUserFindUnique,
  mockCourseFindFirst,
  mockAnswerQuestion,
  mockAskLogCreate,
  mockReserveDailyUse,
  mockRefundDailyUse,
} = vi.hoisted(() => ({
  mockVerifyAccessToken: vi.fn(),
  mockUserFindUnique: vi.fn(),
  mockCourseFindFirst: vi.fn(),
  mockAnswerQuestion: vi.fn(),
  mockAskLogCreate: vi.fn(),
  mockReserveDailyUse: vi.fn(),
  mockRefundDailyUse: vi.fn(),
}));

vi.mock("@/lib/supabase", () => ({
  verifyAccessToken: mockVerifyAccessToken,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: mockUserFindUnique },
    course: { findFirst: mockCourseFindFirst },
    askLog: { create: mockAskLogCreate },
  },
}));

vi.mock("@/lib/ask-classes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ask-classes")>()),
  answerQuestion: mockAnswerQuestion,
}));

vi.mock("@/lib/ai-daily-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai-daily-limit")>()),
  reserveDailyUse: mockReserveDailyUse,
  refundDailyUse: mockRefundDailyUse,
}));

import { POST } from "./route";

function request(body: unknown, withSession = true) {
  const headers = new Headers({ "Content-Type": "application/json" });
  if (withSession) {
    headers.set("Authorization", "Bearer session-token");
  }
  return new Request("http://localhost/api/ask", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function authUserRow() {
  return { id: "user-1", email: "student@example.com" };
}

const ANSWER = {
  ok: true as const,
  found: true as const,
  answer: "Friday, Oct 23.",
  sources: [
    {
      kind: "assignment" as const,
      courseId: "course-2",
      courseName: "Data Structures",
      source: { assignmentId: "assignment-1", title: "Homework 3", htmlUrl: null },
      quote: "Homework 3 — CS 114 — due Fri Oct 23, 2026",
    },
  ],
};

describe("POST /api/ask", () => {
  beforeEach(() => {
    mockVerifyAccessToken.mockReset().mockResolvedValue({
      authUserId: "auth-user-1",
      email: "student@example.com",
    });
    mockUserFindUnique.mockReset().mockResolvedValue(authUserRow());
    mockCourseFindFirst.mockReset().mockResolvedValue({ id: "course-2" });
    mockAnswerQuestion.mockReset().mockResolvedValue(ANSWER);
    mockAskLogCreate.mockReset().mockResolvedValue({});
    mockReserveDailyUse.mockReset().mockResolvedValue({ allowed: true, day: "2026-11-05" });
    mockRefundDailyUse.mockReset().mockResolvedValue(undefined);
  });

  it("reserves one ask use in the student's day before answering", async () => {
    const response = await POST(request({ question: "when is homework 3 due" }));
    expect(response.status).toBe(200);
    expect(mockReserveDailyUse).toHaveBeenCalledWith("user-1", "ask");
    // The reservation precedes the AI call, so an overdue limit is enforced
    // before the provider is asked for anything.
    expect(mockReserveDailyUse.mock.invocationCallOrder[0]).toBeLessThan(
      mockAnswerQuestion.mock.invocationCallOrder[0],
    );
    expect(mockRefundDailyUse).not.toHaveBeenCalled();
  });

  it("answers 429 with the day's limit, the clear message, and Retry-After, costing no AI call", async () => {
    mockReserveDailyUse.mockResolvedValue({ allowed: false, limit: 30, retryAfterSeconds: 7200 });
    const response = await POST(request({ question: "why" }));
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("7200");
    await expect(response.json()).resolves.toEqual({
      error: "You've used today's 30 Ask my classes questions. You can ask again after midnight New York time.",
      limit: 30,
    });
    expect(mockAnswerQuestion).not.toHaveBeenCalled();
    expect(mockAskLogCreate).not.toHaveBeenCalled();
    expect(mockRefundDailyUse).not.toHaveBeenCalled();
  });

  it("a blank and an over-length question answer 400 before the reserve, even with the day's use spent", async () => {
    mockReserveDailyUse.mockResolvedValue({ allowed: false, limit: 30, retryAfterSeconds: 7200 });
    const blank = await POST(request({ question: "   " }));
    expect(blank.status).toBe(400);
    await expect(blank.json()).resolves.toEqual({ error: "Invalid body" });
    expect(mockReserveDailyUse).not.toHaveBeenCalled();
    expect(mockAnswerQuestion).not.toHaveBeenCalled();

    const overlength = await POST(request({ question: "x".repeat(501) }));
    expect(overlength.status).toBe(400);
    await expect(overlength.json()).resolves.toEqual({ error: "Invalid body" });
    expect(mockReserveDailyUse).not.toHaveBeenCalled();
    expect(mockAnswerQuestion).not.toHaveBeenCalled();
  });

  it("never consumes a use for an invalid body because the reserve runs after validation", async () => {
    await POST(request({}));
    await POST(request({ question: 7 }));
    await POST(request({ question: "why", courseId: 9 }));
    await POST(request("not json" as unknown as { question: string }));
    expect(mockReserveDailyUse).not.toHaveBeenCalled();
    expect(mockAnswerQuestion).not.toHaveBeenCalled();
  });

  it("never consumes a use when the course is not one of the student's current courses", async () => {
    mockCourseFindFirst.mockResolvedValue(null);
    const response = await POST(request({ question: "why", courseId: "course-9" }));
    expect(response.status).toBe(404);
    expect(mockReserveDailyUse).not.toHaveBeenCalled();
  });

  it("refunds the use when the answer failed, hit the cap, or was invalid, and not when it was found or not-found", async () => {
    mockAnswerQuestion.mockResolvedValue({ ok: false, reason: "cap-reached" });
    const capped = await POST(request({ question: "why" }));
    expect(capped.status).toBe(503);
    expect(mockRefundDailyUse).toHaveBeenCalledTimes(1);
    expect(mockRefundDailyUse).toHaveBeenLastCalledWith("user-1", "ask", "2026-11-05");

    mockAnswerQuestion.mockResolvedValue({ ok: false, reason: "failed" });
    const failed = await POST(request({ question: "why" }));
    expect(failed.status).toBe(502);
    expect(mockRefundDailyUse).toHaveBeenCalledTimes(2);

    // The route rejects unrecognizable questions before reserving; an
    // invalid-question outcome from the answerer itself (still possible for a
    // recognized question) gives the use back.
    mockAnswerQuestion.mockResolvedValue({ ok: false, reason: "invalid-question" });
    const invalid = await POST(request({ question: "why" }));
    expect(invalid.status).toBe(400);
    expect(mockRefundDailyUse).toHaveBeenCalledTimes(3);

    mockAnswerQuestion.mockResolvedValue({ ok: true, found: false });
    const notFound = await POST(request({ question: "why" }));
    expect(notFound.status).toBe(200);
    expect(mockRefundDailyUse).toHaveBeenCalledTimes(3);

    mockAnswerQuestion.mockResolvedValue(ANSWER);
    const found = await POST(request({ question: "why" }));
    expect(found.status).toBe(200);
    expect(mockRefundDailyUse).toHaveBeenCalledTimes(3);
  });

  it("answers with server-built sources for the authenticated student", async () => {
    const response = await POST(request({ question: "when is homework 3 due" }));
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body).toEqual({ found: true, answer: "Friday, Oct 23.", sources: ANSWER.sources });
    expect(mockAnswerQuestion).toHaveBeenCalledWith({
      userId: "user-1",
      question: "when is homework 3 due",
    });
    expect(mockCourseFindFirst).not.toHaveBeenCalled();
  });

  it("passes the course check before asking when a courseId is given", async () => {
    const response = await POST(request({ question: "why", courseId: "course-2" }));
    expect(response.status).toBe(200);
    expect(mockCourseFindFirst).toHaveBeenCalledWith({
      where: { id: "course-2", userId: "user-1", isCurrent: true },
      select: { id: true },
    });
    expect(mockAnswerQuestion).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", question: "why", courseId: "course-2" })
    );
  });

  it("returns 404 when the course is not one of the student's current courses", async () => {
    mockCourseFindFirst.mockResolvedValue(null);
    const response = await POST(request({ question: "why", courseId: "course-9" }));
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: "Current course not found." });
    expect(mockAnswerQuestion).not.toHaveBeenCalled();
  });

  it("accepts a trimmed question and rejects an out-of-bounds one", async () => {
    mockAnswerQuestion.mockResolvedValue({ ok: false, reason: "invalid-question" });
    const response = await POST(request({ question: "   " }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Invalid body" });
    expect(mockCourseFindFirst).not.toHaveBeenCalled();
  });

  it("returns the not-found message when the question spans a whole course", async () => {
    mockAnswerQuestion.mockResolvedValue({ ok: true, found: false });
    const response = await POST(request({ question: "what is the meaning of life" }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      found: false,
      message: "Priority couldn't find that in your syllabus or Canvas data.",
    });
  });

  it("maps the AI cap to 503 and other failures to 502", async () => {
    mockAnswerQuestion.mockResolvedValue({ ok: false, reason: "cap-reached" });
    const capped = await POST(request({ question: "why" }));
    expect(capped.status).toBe(503);
    await expect(capped.json()).resolves.toEqual({
      error: "Priority's AI budget for this month is used up, so it couldn't answer. Try again later.",
    });

    mockAnswerQuestion.mockResolvedValue({ ok: false, reason: "failed" });
    const failed = await POST(request({ question: "why" }));
    expect(failed.status).toBe(502);
    await expect(failed.json()).resolves.toEqual({
      error: "Priority couldn't answer that right now. Try again.",
    });
  });

  it("rejects invalid bodies and question shapes", async () => {
    const raw = new Request("http://localhost/api/ask", {
      method: "POST",
      headers: new Headers({ Authorization: "Bearer session-token" }),
      body: "not json",
    });
    const malformed = await POST(raw);
    expect(malformed.status).toBe(400);
    await expect(malformed.json()).resolves.toEqual({ error: "Invalid body" });

    for (const body of [
      null,
      "why",
      123,
      {},
      { question: 7 },
      { question: "why", courseId: 9 },
    ]) {
      const response = await POST(request(body));
      expect(response.status).toBe(400);
      await expect(response.json()).resolves.toEqual({ error: "Invalid body" });
    }
    expect(mockAnswerQuestion).not.toHaveBeenCalled();
    expect(mockCourseFindFirst).not.toHaveBeenCalled();
  });

  it("logs every question that reached the answering step for the accuracy study", async () => {
    const response = await POST(request({ question: "when is homework 3 due", courseId: "course-2" }));
    expect(response.status).toBe(200);
    expect(mockAskLogCreate).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        question: "when is homework 3 due",
        outcome: "found",
        answer: "Friday, Oct 23.",
        found: true,
        sourceCount: 1,
        courseId: "course-2",
        sources: ANSWER.sources,
      },
    });
  });

  it("logs a not-found outcome with a null answer and no sources", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockAnswerQuestion.mockResolvedValue({ ok: true, found: false });
    const response = await POST(request({ question: "  what is the meaning of life  " }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      found: false,
      message: "Priority couldn't find that in your syllabus or Canvas data.",
    });
    expect(mockAskLogCreate).toHaveBeenCalledWith({
      data: {
        userId: "user-1",
        question: "what is the meaning of life",
        outcome: "not-found",
        answer: null,
        found: false,
        sourceCount: 0,
        courseId: null,
        sources: Prisma.DbNull,
      },
    });
    errorSpy.mockRestore();
  });

  it("logs failed and cap-reached outcomes with a null answer, and their responses keep their status", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockAnswerQuestion.mockResolvedValue({ ok: false, reason: "cap-reached" });
    const capped = await POST(request({ question: "why", courseId: "course-2" }));
    expect(capped.status).toBe(503);
    await expect(capped.json()).resolves.toEqual({
      error: "Priority's AI budget for this month is used up, so it couldn't answer. Try again later.",
    });
    expect(mockAskLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        outcome: "cap-reached",
        answer: null,
        found: false,
        sources: Prisma.DbNull,
        courseId: "course-2",
      }),
    });

    mockAskLogCreate.mockClear().mockRejectedValue(new Error("connection refused"));
    mockAnswerQuestion.mockResolvedValue({ ok: false, reason: "failed" });
    const failed = await POST(request({ question: "why" }));
    expect(failed.status).toBe(502);
    await expect(failed.json()).resolves.toEqual({
      error: "Priority couldn't answer that right now. Try again.",
    });
    expect(mockAskLogCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        outcome: "failed",
        answer: null,
        courseId: null,
      }),
    });
    errorSpy.mockRestore();
  });

  it("does not log questions that never reached the answering step", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockAnswerQuestion.mockResolvedValue({ ok: false, reason: "invalid-question" });
    const response = await POST(request({ question: "   " }));
    expect(response.status).toBe(400);

    mockCourseFindFirst.mockResolvedValue(null);
    const foreign = await POST(request({ question: "why", courseId: "course-9" }));
    expect(foreign.status).toBe(404);

    expect(mockAskLogCreate).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("leaves the 200 response unchanged when logging fails", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mockAskLogCreate.mockRejectedValue(new Error("connection refused"));
    const response = await POST(request({ question: "when is homework 3 due" }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      found: true,
      answer: "Friday, Oct 23.",
      sources: ANSWER.sources,
    });
    expect(errorSpy).toHaveBeenCalledWith("Failed to store ask question log");
    errorSpy.mockRestore();
  });

  it("requires an app session", async () => {
    const response = await POST(request({ question: "why" }, false));
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({ error: "Unauthorized" });
    expect(mockAnswerQuestion).not.toHaveBeenCalled();
  });

  it("forces dynamic rendering", async () => {
    const { dynamic } = await import("./route");
    expect(dynamic).toBe("force-dynamic");
  });
});
