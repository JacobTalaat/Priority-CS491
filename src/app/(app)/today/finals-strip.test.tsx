// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot } from "react-dom/client";
import { act } from "react";

const { mockGetCourseFinals } = vi.hoisted(() => ({
  mockGetCourseFinals: vi.fn(),
}));

vi.mock("@/lib/course-client", () => ({
  getCourseFinals: mockGetCourseFinals,
}));

import type { FinalsRow } from "@/lib/course-client";
import { FinalsStrip } from "./finals-strip";

function finalsRow(overrides: Partial<FinalsRow> = {}): FinalsRow {
  return {
    courseId: "course-1",
    name: "Algorithms",
    termEndsAt: "2026-12-22T05:00:00.000Z",
    finalExam: {
      status: "solved",
      results: [{ letter: "B", status: "needed", score: 57.15, percent: 71.4 }],
      otherWorkPending: false,
    },
    missingCategories: [],
    ...overrides,
  };
}

// Mounts into a real DOM and always unmounts afterwards.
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

async function settle() {
  await act(async () => {
    await vi.waitFor(() => {
      if (mockGetCourseFinals.mock.results.length === 0) {
        throw new Error("request not made");
      }
      for (const result of mockGetCourseFinals.mock.results) {
        if (result.type !== "return") {
          throw new Error("request not settled");
        }
      }
    });
  });
}

// Pretends the page was hidden or came back, the way the strip listens for.
async function changeVisibility(state: "hidden" | "visible") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  mockGetCourseFinals.mockReset();
  localStorage.clear();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});

describe("FinalsStrip", () => {
  it("renders nothing while it loads", async () => {
    mockGetCourseFinals.mockReturnValue(new Promise(() => {}));
    await withMounted(<FinalsStrip />, async (container) => {
      await act(async () => {});
      expect(container.textContent).toBe("");
    });
  });

  it("renders nothing when the request fails", async () => {
    mockGetCourseFinals.mockResolvedValue({ ok: false, status: 500, error: "Something went wrong (500). Try again." });
    await withMounted(<FinalsStrip />, async (container) => {
      await settle();
      expect(container.textContent).toBe("");
    });
  });

  it("renders nothing when no class's term ends in the window", async () => {
    mockGetCourseFinals.mockResolvedValue({ ok: true, status: 200, data: { finals: [] } });
    await withMounted(<FinalsStrip />, async (container) => {
      await settle();
      expect(container.textContent).toBe("");
    });
  });

  it("shows one linked line per class with the term end and the needed score", async () => {
    mockGetCourseFinals.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        finals: [
          finalsRow(),
          finalsRow({
            courseId: "course-2",
            name: "Databases",
            termEndsAt: "2026-12-18T20:00:00.000Z",
            finalExam: { status: "no-final" },
          }),
        ],
      },
    });
    await withMounted(<FinalsStrip />, async (container) => {
      await settle();
      const links = [...container.querySelectorAll('a[href^="/classes/"]')];
      expect(links.map((link) => link.getAttribute("href"))).toEqual(["/classes/course-1", "/classes/course-2"]);
      expect(links.map((link) => link.textContent)).toEqual(["Algorithms", "Databases"]);
      // Term ends read as campus dates in New York time.
      expect(container.textContent).toContain("ends Dec 22");
      expect(container.textContent).toContain("ends Dec 18");
      expect(container.textContent).toContain("You need 71.4% on the final for a B.");
      expect(container.textContent).toContain(
        "If your final is a Canvas assignment, pick it in the grade setup to see the score you need on it.",
      );
      // Only the refusals a grade setup can fix carry the link to it.
      expect(container.querySelectorAll('a[href^="/weights?course="]')).toHaveLength(1);
      expect(container.querySelector('a[href="/weights?course=course-2"]')).not.toBeNull();
    });
  });

  it("names a lower secured letter beside the needed one", async () => {
    mockGetCourseFinals.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        finals: [
          finalsRow({
            finalExam: {
              status: "solved",
              results: [
                { letter: "A", status: "needed", score: 99.9, percent: 99.9 },
                { letter: "B", status: "secured" },
              ],
              otherWorkPending: false,
            },
          }),
        ],
      },
    });
    await withMounted(<FinalsStrip />, async (container) => {
      await settle();
      expect(container.textContent).toContain("You need 99.9% on the final for an A. B is already secured.");
    });
  });

  it("shows no figure at all while a weighted category has no assignments counted", async () => {
    mockGetCourseFinals.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        finals: [
          finalsRow({ missingCategories: ["Project"] }),
          finalsRow({
            courseId: "course-2",
            name: "Databases",
            finalExam: { status: "no-final" },
            missingCategories: ["Labs", "Final"],
          }),
        ],
      },
    });
    await withMounted(<FinalsStrip />, async (container) => {
      await settle();
      const rows = [...container.querySelectorAll("li")];
      expect(rows[0]!.textContent).toContain(
        "Project has no assignments counted yet, so there's no reliable number for the final.",
      );
      expect(rows[0]!.textContent).not.toMatch(/\d+(\.\d+)?%/);
      // A refused question shows only the solver's sentence, whatever is missing.
      expect(rows[1]!.textContent).toContain(
        "If your final is a Canvas assignment, pick it in the grade setup to see the score you need on it.",
      );
      expect(rows[1]!.textContent).not.toContain("no assignments counted yet");
    });
  });

  it("shows the secured letter when nothing is needed and the lowest letter when all is out of reach", async () => {
    mockGetCourseFinals.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        finals: [
          finalsRow({
            finalExam: {
              status: "solved",
              results: [
                { letter: "A", status: "secured" },
                { letter: "B", status: "secured" },
              ],
              otherWorkPending: false,
            },
          }),
          finalsRow({
            courseId: "course-2",
            name: "Networks",
            finalExam: {
              status: "solved",
              results: [
                { letter: "A", status: "out-of-reach", best: 83.29 },
                { letter: "B", status: "out-of-reach", best: 71.29 },
              ],
              otherWorkPending: false,
            },
          }),
        ],
      },
    });
    await withMounted(<FinalsStrip />, async (container) => {
      await settle();
      expect(container.textContent).toContain("You have an A secured even with a 0 on the final.");
      // The lowest letter carries the bad news.
      expect(container.textContent).toContain(
        "A B is out of reach: a perfect final brings you to 71.2%.",
      );
    });
  });

  it("hides the figures with the shared show-grades choice and says so like the class page", async () => {
    mockGetCourseFinals.mockResolvedValue({
      ok: true,
      status: 200,
      data: {
        finals: [
          finalsRow({ missingCategories: ["Project"] }),
          finalsRow({
            courseId: "course-2",
            name: "Databases",
            finalExam: { status: "no-final" },
          }),
        ],
      },
    });
    localStorage.setItem("priority.classes.showGrades", "false");
    await withMounted(<FinalsStrip />, async (container) => {
      await settle();
      const rows = [...container.querySelectorAll("li")];
      expect(rows.every((row) => row.textContent?.includes("Grade hidden"))).toBe(true);
      expect(container.textContent).not.toContain("71.4%");
      expect(container.textContent).not.toContain("no assignments counted yet");
    });
  });

  it("refetches when the page becomes visible again, and not when it is hidden away", async () => {
    mockGetCourseFinals.mockResolvedValue({ ok: true, status: 200, data: { finals: [finalsRow()] } });
    await withMounted(<FinalsStrip />, async (container) => {
      await settle();
      expect(mockGetCourseFinals).toHaveBeenCalledTimes(1);

      await changeVisibility("hidden");
      expect(mockGetCourseFinals).toHaveBeenCalledTimes(1);

      await changeVisibility("visible");
      await act(async () => {
        await vi.waitFor(() => {
          if (mockGetCourseFinals.mock.calls.length < 2) {
            throw new Error("no refetch on visible");
          }
        });
      });
      expect(container.textContent).toContain("You need 71.4% on the final for a B.");
    });
  });

  it("keeps at most one request in flight, so a visibility refetch while one runs is dropped", async () => {
    mockGetCourseFinals.mockReturnValue(new Promise(() => {}));
    await withMounted(<FinalsStrip />, async () => {
      await act(async () => {});
      expect(mockGetCourseFinals).toHaveBeenCalledTimes(1);

      await changeVisibility("hidden");
      await changeVisibility("visible");
      await act(async () => {});
      expect(mockGetCourseFinals).toHaveBeenCalledTimes(1);
    });
  });
});
