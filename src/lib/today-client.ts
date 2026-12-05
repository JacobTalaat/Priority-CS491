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

export function getToday(hours?: number | null) {
  const query = hours === undefined || hours === null ? "" : `?hours=${encodeURIComponent(String(hours))}`;
  return apiRequest<TodayResponse>(`/api/today${query}`, { token: getToken() });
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

export function skipItem(assignmentId: string, shown: ShownItem, requestId: string) {
  return apiRequest<{ assignmentId: string; status: string }>(
    `/api/today/items/${encodeURIComponent(assignmentId)}/skip`,
    { method: "POST", token: getToken(), body: shown, headers: actionHeaders(requestId) },
  );
}

export function undoItem(assignmentId: string, requestId: string) {
  return apiRequest<{ assignmentId: string; undone: boolean }>(
    `/api/today/items/${encodeURIComponent(assignmentId)}`,
    { method: "DELETE", token: getToken(), headers: actionHeaders(requestId) },
  );
}

// One step of a saved plan, in order.
export type PlanStep = { title: string; minutes: number };

// GET /plan: the saved plan, plus whether it still describes the assignment
// (the same hash comparison the Today ranking makes).
export type SavedPlanResponse = {
  steps: PlanStep[];
  totalMinutes: number;
  cached: true;
  current: boolean;
};

// POST /plan: the plan just made or served from the cache.
export type MadePlanResponse = { steps: PlanStep[]; totalMinutes: number; cached: boolean };
export type EditedPlanResponse = SavedPlanResponse;

// Reads the saved plan only: this route never calls the AI.
export function getPlan(assignmentId: string) {
  return apiRequest<SavedPlanResponse>(
    `/api/assignments/${encodeURIComponent(assignmentId)}/plan`,
    { token: getToken() },
  );
}

// Makes the plan for the whole assignment. No hoursAvailable is ever sent:
// the saved plan is the full estimate, never tonight's slice.
export function makePlan(assignmentId: string) {
  return apiRequest<MadePlanResponse>(
    `/api/assignments/${encodeURIComponent(assignmentId)}/plan`,
    { method: "POST", token: getToken() },
  );
}

// Saves edited steps without creating a new AI plan.
export function savePlan(assignmentId: string, steps: PlanStep[]) {
  return apiRequest<EditedPlanResponse>(
    `/api/assignments/${encodeURIComponent(assignmentId)}/plan`,
    { method: "PATCH", token: getToken(), body: { steps } },
  );
}
