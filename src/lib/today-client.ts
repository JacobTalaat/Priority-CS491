import { apiRequest } from "./api-client";
import type { LetterBoundary } from "./letter-boundary";
import { getToken } from "./session";

// One row of GET /api/today, in ranked order.
export type TodayItem = {
  rank: number;
  assignmentId: string;
  courseId: string;
  courseName: string;
  title: string;
  htmlUrl: string | null;
  dueAt: string | null;
  dueDay: string | null;
  overdue: boolean;
  share: number | null;
  hours: number | null;
  estimated: boolean;
  score: number | null;
  reason: string;
  boundary: LetterBoundary | null;
};

export type TodayResponse = {
  generatedAt: string;
  items: TodayItem[];
  hoursFilter: { hours: number; plannedHours: number; unestimatedCount: number; skippedCount: number } | null;
};

export type TodayPlanStep = { title: string; minutes: number };

export function getToday(hours?: number | null) {
  const query = hours === undefined || hours === null ? "" : `?hours=${encodeURIComponent(String(hours))}`;
  return apiRequest<TodayResponse>(`/api/today${query}`, { token: getToken() });
}

function planPath(assignmentId: string): string {
  return `/api/assignments/${encodeURIComponent(assignmentId)}/plan`;
}

export function getPlan(assignmentId: string) {
  return apiRequest<{ steps: TodayPlanStep[] | null }>(planPath(assignmentId), { token: getToken() });
}

export function generatePlan(assignmentId: string, hoursAvailable: number | null) {
  return apiRequest<{ steps: TodayPlanStep[]; totalMinutes: number }>(planPath(assignmentId), {
    method: "POST",
    token: getToken(),
    ...(hoursAvailable === null ? {} : { body: { hoursAvailable } }),
  });
}

export function savePlan(assignmentId: string, steps: TodayPlanStep[]) {
  return apiRequest<{ steps: TodayPlanStep[]; totalMinutes: number }>(planPath(assignmentId), {
    method: "PATCH",
    token: getToken(),
    body: { steps },
  });
}

// What the student was looking at when they tapped, for the study's event log.
export type ShownItem = { rank: number; listGeneratedAt: string };

// The website identifies itself so the event log can tell web taps from app taps, and every
// action carries its own request id so a retried request is never logged twice.
function actionHeaders(requestId: string): Record<string, string> {
  return { "X-Priority-Client": "web", "X-Priority-Request-Id": requestId };
}

export function markDone(assignmentId: string, shown: ShownItem, requestId: string) {
  return apiRequest<{ assignmentId: string; status: string }>(
    `/api/today/items/${encodeURIComponent(assignmentId)}/done`,
    { method: "POST", token: getToken(), body: shown, headers: actionHeaders(requestId) },
  );
}

export function undoItem(assignmentId: string, requestId: string) {
  return apiRequest<{ assignmentId: string; undone: boolean }>(
    `/api/today/items/${encodeURIComponent(assignmentId)}`,
    { method: "DELETE", token: getToken(), headers: actionHeaders(requestId) },
  );
}
