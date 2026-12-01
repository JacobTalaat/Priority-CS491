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

// One step of one assignment, as "Spread it out" placed it in an evening.
export type SpreadStep = {
  assignmentId: string;
  title: string;
  course: string;
  stepTitle: string;
  minutes: number;
  // True for a step longer than the whole evening budget: it took an
  // otherwise empty evening by itself.
  overBudget: boolean;
};

// One evening that received steps. `day` is YYYY-MM-DD in America/New_York.
export type SpreadEvening = { day: string; minutes: number; steps: SpreadStep[] };

// Why a step could not be placed: "before-due" when the item's last usable
// evening sits inside the window (or before it — work due this morning
// already missed tonight), "window" when the item is undated or due past the
// next two weeks.
export type SpreadOverflowReason = "before-due" | "window";

// A step that could not be placed on or before its assignment's last usable
// evening.
export type SpreadOverflowStep = SpreadStep & {
  dueDay: string | null;
  reason: SpreadOverflowReason;
};

// An open item with no current plan, so it never got steps to spread.
export type SpreadUnplannedItem = { assignmentId: string; title: string; dueDay: string | null };

// GET /api/today/spread: read-only — it never calls the AI and saves nothing.
export type SpreadResponse = {
  generatedAt: string;
  today: string;
  evenings: SpreadEvening[];
  overflow: SpreadOverflowStep[];
  unplanned: SpreadUnplannedItem[];
};

export function getSpread(hours: number) {
  return apiRequest<SpreadResponse>(`/api/today/spread?hours=${encodeURIComponent(String(hours))}`, {
    token: getToken(),
  });
}
