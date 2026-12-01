"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { AskMyClasses } from "@/components/ask/ask-my-classes";
import { Button, ButtonLink, Input, Notice, PageHeader } from "@/components/ui";
import { NETWORK_ERROR } from "@/lib/api-client";
import { NO_PLAN_ERROR } from "@/lib/plan-messages";
import { getPlan, getToday, makePlan, markDone, skipItem, undoItem } from "@/lib/today-client";
import type { PlanStep, TodayItem, TodayResponse } from "@/lib/today-client";
import { isValidTodayHours, readTodayHours, saveTodayHours } from "@/lib/today-hours";
import { boundaryTag, dueLabel, shareLabel } from "@/lib/today-list";
import styles from "./today.module.css";

// How long "Undo" stays on screen after marking something done or skipping it.
export const UNDO_MS = 6000;

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; data: TodayResponse };

// The two row actions a student can take from the list.
export type TodayItemAction = "done" | "skip";

// The item just marked done or skipped, so Undo can reverse it while the bar is up.
type UndoState = { item: TodayItem; action: TodayItemAction };

// An action failure shown above the list. A failed reconcile also offers the
// loud "Reload list" as the way back to server truth.
type ActionError = { message: string; needsReload: boolean };

// The reconciliation model. Marking done or skipping removes a row
// optimistically, before the server agrees, so every GET response is checked
// against the action records before it may touch the screen:
//
//   "pending"                  — the POST has not settled: the GET may have
//                                read the item as open, so the row is dropped.
//   { savedAt: <request seq> } — the POST succeeded at request sequence
//                                savedAt. A GET that started before that may
//                                have read the item open: dropped. A GET that
//                                started after it reflects the save: kept (the
//                                server will not report a saved item anyway),
//                                and the record is spent.
//
// Records are deleted outright when an action fails or an undo succeeds, so
// the next GET shows the item again.
type ActionRecord = { status: "pending" } | { status: "saved"; savedAt: number };

// Applies the rules above to a fresh GET response and reports whether the
// response reflects every local change — only then may the empty states speak
// for the server plan again.
function reconcileGetResponse(
  data: TodayResponse,
  startedAt: number,
  records: Map<string, ActionRecord>,
  lastSavedActionSeq: number,
): { data: TodayResponse; planCurrent: boolean } {
  // A GET that started after a save makes that save visible on screen; its
  // record has done its job guarding older GETs.
  for (const [id, record] of records) {
    if (record.status === "saved" && record.savedAt < startedAt) {
      records.delete(id);
    }
  }
  const items = data.items.filter((entry) => {
    const record = records.get(entry.assignmentId);
    return !record || (record.status === "saved" && startedAt > record.savedAt);
  });
  const planCurrent =
    startedAt > lastSavedActionSeq &&
    ![...records.values()].some((record) => record.status === "pending");
  return { data: { ...data, items }, planCurrent };
}

// The plan panel's state for one assignment, held by the list so it survives
// a row leaving the screen (a done, a skip and its undo, a loud reload) and
// coming back. A late response for an unlisted row is still stored. "idle" is
// a panel that was never opened; the saved plan is fetched only when it is
// first opened, and a response that lands after the panel closed is kept
// without reopening it.
//
// "loading" and "making" carry the view the request started from, so the
// button that was pressed stays mounted (disabled) and focus never falls off
// the panel mid-request. previous is never itself in flight: the in-flight
// buttons are disabled, so a press can only start from a settled view.
type PlanPanelState =
  | { status: "idle" }
  | { status: "loading"; previous: PlanPanelState | null }
  | { status: "making"; previous: PlanPanelState | null }
  | { status: "noPlan" }
  | {
      status: "ready";
      steps: PlanStep[];
      totalMinutes: number;
      // Whether the saved plan still describes the assignment (the ranking's
      // own comparison): false offers "Make a new plan".
      current: boolean;
      // True only for a plan made this visit that no list GET started after
      // the make has applied yet.
      fresh: boolean;
      // The GET sequence at the moment the make settled; only meaningful
      // with fresh.
      madeAt: number;
    }
  | {
      status: "error";
      message: string;
      // "none": the daily limit is the meter, not a failure, so there is
      // nothing to retry before midnight New York time; a POST 404 likewise
      // has nothing to retry.
      retry: "load" | "make" | "none";
    };

// One assignment's panel: the plan state plus whether the disclosure is open.
type PlanPanel = { open: boolean; state: PlanPanelState };

const EMPTY_PANEL: PlanPanel = { open: false, state: { status: "idle" } };

// What the list hands its rows for the plan panels.
type PlansController = {
  panels: Map<string, PlanPanel>;
  onToggle: (assignmentId: string) => void;
  onMake: (assignmentId: string) => void;
  onRetryLoad: (assignmentId: string) => void;
};

// Turns any failed plan request into a distinct, plain panel message. The
// daily limit speaks with the server's own words and offers no retry; a
// POST's 404 is the server's message with nothing to retry; 502 and 503 read
// differently per direction; a network failure says so.
function planPanelError(
  result: { status: number; error: string },
  kind: "load" | "make",
): PlanPanelState {
  if (result.status === 0) {
    return { status: "error", message: NETWORK_ERROR, retry: kind };
  }
  if (result.status === 429 || (result.status === 404 && kind === "make")) {
    return { status: "error", message: result.error, retry: "none" };
  }
  if (result.status === 503) {
    return { status: "error", message: "Plans are paused for now.", retry: kind };
  }
  if (result.status === 502) {
    return {
      status: "error",
      message: kind === "make" ? "Couldn't make a plan just now." : "Couldn't load the plan just now.",
      retry: kind,
    };
  }
  return { status: "error", message: result.error, retry: kind };
}

// "45 min" under an hour, then "1 hr" and "1 hr 30 min".
export function formatPlanMinutes(minutes: number): string {
  if (minutes < 60) {
    return `${minutes} min`;
  }
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} hr` : `${hours} hr ${rest} min`;
}

async function loadToday(hours: number | null): Promise<LoadState> {
  const result = await getToday(hours);
  return result.ok ? { status: "ready", data: result.data } : { status: "error", message: result.error };
}

function newRequestId(): string {
  return crypto.randomUUID();
}

function safeCanvasUrl(htmlUrl: string | null): string | null {
  if (!htmlUrl) {
    return null;
  }
  try {
    const url = new URL(htmlUrl);
    return url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

// What an empty list says about the items this visit skipped, e.g.
// “Lab 3” is off tonight's list. Back tomorrow.
function offTonightSentence(titles: string[]): string {
  const quoted = titles.map((title) => `“${title}”`);
  const list =
    quoted.length <= 1 ? quoted.join("") : `${quoted.slice(0, -1).join(", ")} and ${quoted[quoted.length - 1]}`;
  return `${list} ${titles.length === 1 ? "is" : "are"} off tonight's list. Back tomorrow.`;
}

export function TodayList() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [undo, setUndo] = useState<UndoState | null>(null);
  const [actionError, setActionError] = useState<ActionError | null>(null);
  // A short neutral status line, e.g. for a skip the server answers as already
  // done: nothing failed, so it does not belong in the error notice.
  const [itemNotice, setItemNotice] = useState<string | null>(null);
  // Items this page visit skipped that are still off the list (undo removes
  // them again), so an empty list can say so instead of claiming there is no
  // open work. Page-only: a full reload forgets it.
  const [skippedThisVisit, setSkippedThisVisit] = useState(new Map<string, string>());
  const [hoursValue, setHoursValue] = useState("");
  const [hoursError, setHoursError] = useState<string | null>(null);
  const [hoursMessage, setHoursMessage] = useState<string | null>(null);
  const [storageError, setStorageError] = useState<string | null>(null);
  // True while an action removed a row under a budget and no GET has yet
  // applied a plan that reflects it: the empty states would be guesses, not
  // server truth.
  const [planStale, setPlanStale] = useState(false);
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestId = useRef(0);
  const activeHours = useRef<number | null>(null);
  // Each action request, resolving to whether Undo may reverse it: a failed
  // action, or a skip the server answers as already done, is not undoable. An
  // undo that reached the server first could undo something the POST had not
  // yet saved.
  const pendingActions = useRef(new Map<string, Promise<boolean>>());
  const actionRecords = useRef(new Map<string, ActionRecord>());
  const lastSavedActionSeq = useRef(0);
  // The loud/quiet split: a loud reload owns the visible loading state, so a
  // quiet one never invalidates it — it is skipped while a loud one is in
  // flight and re-run once the loud response has been applied.
  const loudRequestId = useRef(0);
  const loudInFlight = useRef(0);
  const reconcileOwed = useRef(false);
  // The plan panels live above the rows: a row that leaves the screen (a
  // done, a skip and its undo, a loud reload) must not drop its panel's
  // state, and a late response for an unlisted row is kept for when it comes
  // back. Each assignment owns its panel; no two rows ever share one.
  const [planPanels, setPlanPanels] = useState<Map<string, PlanPanel>>(new Map());
  // Guards double taps on a panel's make button across unmount/remounts:
  // while one make is in flight no second POST may start.
  const makingPlans = useRef(new Set<string>());

  function patchPlanPanel(id: string, patch: (panel: PlanPanel) => PlanPanel) {
    setPlanPanels((current) => {
      const next = new Map(current);
      next.set(id, patch(next.get(id) ?? EMPTY_PANEL));
      return next;
    });
  }

  // Reads the saved plan only: the AI is asked solely by a panel's make
  // button. previous is the error view a retry started from, kept rendered
  // with its button disabled while this GET is in flight.
  async function loadSavedPlan(id: string, previous: PlanPanelState | null = null) {
    patchPlanPanel(id, (panel) => ({ ...panel, state: { status: "loading", previous } }));
    const result = await getPlan(id);
    if (result.ok) {
      patchPlanPanel(id, (panel) => ({
        ...panel,
        state: {
          status: "ready",
          steps: result.data.steps,
          totalMinutes: result.data.totalMinutes,
          current: result.data.current,
          fresh: false,
          madeAt: 0,
        },
      }));
    } else if (result.status === 404 && result.error === NO_PLAN_ERROR) {
      patchPlanPanel(id, (panel) => ({ ...panel, state: { status: "noPlan" } }));
    } else {
      const failure = planPanelError(result, "load");
      patchPlanPanel(id, (panel) => ({ ...panel, state: failure }));
    }
  }

  async function makePlanFor(id: string) {
    if (makingPlans.current.has(id)) {
      return;
    }
    makingPlans.current.add(id);
    try {
      patchPlanPanel(id, (panel) => ({ ...panel, state: { status: "making", previous: panel.state } }));
      const result = await makePlan(id);
      if (result.ok) {
        // The note only belongs to a plan made now: one that was already
        // saved (a cache hit) has been feeding the list since it was made.
        // The make settles in the GET sequence, so a list GET that started
        // before it keeps the note and a later one clears it.
        const madeAt = requestId.current;
        patchPlanPanel(id, (panel) => ({
          ...panel,
          state: {
            status: "ready",
            steps: result.data.steps,
            totalMinutes: result.data.totalMinutes,
            current: true,
            fresh: !result.data.cached,
            madeAt,
          },
        }));
      } else {
        const failure = planPanelError(result, "make");
        patchPlanPanel(id, (panel) => ({ ...panel, state: failure }));
      }
    } finally {
      makingPlans.current.delete(id);
    }
  }

  function togglePlanPanel(id: string) {
    const panel = planPanels.get(id) ?? EMPTY_PANEL;
    const open = !panel.open;
    patchPlanPanel(id, (current) => ({ ...current, open }));
    if (open && panel.state.status === "idle") {
      void loadSavedPlan(id);
    }
  }

  // A list GET that started after a plan was made has been applied to the
  // list: the made-now note is no longer news for that plan. A GET that was
  // already in flight when the make settled keeps it until a later one.
  const clearFreshNotes = useCallback((startedAt: number) => {
    setPlanPanels((current) => {
      let changed = false;
      const next = new Map(current);
      for (const [id, panel] of next) {
        const state = panel.state;
        if (state.status === "ready" && state.fresh && state.madeAt < startedAt) {
          next.set(id, { ...panel, state: { ...state, fresh: false } });
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, []);

  const plans: PlansController = {
    panels: planPanels,
    onToggle: togglePlanPanel,
    onMake: makePlanFor,
    onRetryLoad: (id) => void loadSavedPlan(id),
  };

  // A GET applied to the screen is server truth: an item it lists again (e.g.
  // a skip that expired past New York midnight) is no longer off tonight's
  // list, so it stops counting as skipped.
  const pruneSkipped = useCallback((items: TodayItem[]) => {
    setSkippedThisVisit((current) => {
      if (current.size === 0 || items.length === 0) {
        return current;
      }
      let changed = false;
      const next = new Map(current);
      for (const [id] of next) {
        if (items.some((entry) => entry.assignmentId === id)) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, []);

  const quietReload = useCallback(async () => {
    if (loudInFlight.current > 0) {
      reconcileOwed.current = true;
      return;
    }
    const startedAt = ++requestId.current;
    const next = await loadToday(activeHours.current);
    // A quiet response stands only when no newer reload of either kind started.
    if (startedAt !== requestId.current) {
      return;
    }
    if (next.status === "error") {
      // Keep the list on screen and report through the action error instead of
      // replacing the page with the error state.
      setActionError({ message: "Couldn't refresh your list.", needsReload: true });
      return;
    }
    if (next.status === "ready") {
      const { data, planCurrent } = reconcileGetResponse(
        next.data,
        startedAt,
        actionRecords.current,
        lastSavedActionSeq.current,
      );
      setState({ status: "ready", data });
      pruneSkipped(data.items);
      clearFreshNotes(startedAt);
      if (planCurrent) {
        setPlanStale(false);
      }
    }
  }, [pruneSkipped, clearFreshNotes]);

  const reload = useCallback(
    async (hours = activeHours.current) => {
      const startedAt = ++requestId.current;
      loudRequestId.current = startedAt;
      loudInFlight.current += 1;
      activeHours.current = hours;
      setState({ status: "loading" });
      const next = await loadToday(hours);
      loudInFlight.current -= 1;
      // A loud response stands unless a newer LOUD reload started; quiet
      // reloads never invalidate it.
      if (startedAt === loudRequestId.current) {
        if (next.status !== "ready") {
          setState(next);
        } else {
          const { data, planCurrent } = reconcileGetResponse(
            next.data,
            startedAt,
            actionRecords.current,
            lastSavedActionSeq.current,
          );
          setState({ status: "ready", data });
          setActionError(null);
          pruneSkipped(data.items);
          clearFreshNotes(startedAt);
          if (planCurrent) {
            setPlanStale(false);
          }
        }
      }
      // Once the last loud has landed — applied, obsolete or failed — a quiet
      // reconcile skipped while a loud was in flight is re-run here: the loud
      // GET may have started before the latest save.
      if (loudInFlight.current === 0 && reconcileOwed.current) {
        reconcileOwed.current = false;
        void quietReload();
      }
    },
    [quietReload, pruneSkipped, clearFreshNotes],
  );

  useEffect(() => {
    const saved = readTodayHours();
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) {
        return;
      }
      if (saved.ok) {
        setHoursValue(saved.hours === null ? "" : String(saved.hours));
        setHoursMessage(saved.hours === null ? null : "Saved for this evening.");
        void reload(saved.hours);
      } else {
        setStorageError("Could not read your saved hours. You can still set a budget for tonight.");
        void reload(null);
      }
    });
    return () => {
      cancelled = true;
      requestId.current += 1;
      if (undoTimer.current) {
        clearTimeout(undoTimer.current);
      }
    };
  }, [reload]);

  function applyHours(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = hoursValue.trim();
    const hours = value === "" ? null : Number(value);
    if (hours !== null && !isValidTodayHours(hours)) {
      setHoursError("Enter a number from 0.5 to 12 hours.");
      setHoursMessage(null);
      return;
    }

    setHoursError(null);
    const saved = saveTodayHours(hours);
    setStorageError(
      saved ? null : "Could not save your hours for this evening. The list will still use this budget.",
    );
    setHoursMessage(saved && hours !== null ? "Saved for this evening." : null);
    void reload(hours);
  }

  function handleAction(item: TodayItem, index: number, action: TodayItemAction) {
    if (state.status !== "ready") {
      return;
    }
    setActionError(null);
    setItemNotice(null);
    setState({
      ...state,
      data: { ...state.data, items: state.data.items.filter((entry) => entry.assignmentId !== item.assignmentId) },
    });
    // Removing a row makes the plan on screen older than the student's actions
    // until a GET reconciles it — under a budget the empty states would be
    // guesses, without one the caught-up claim would be.
    setPlanStale(true);
    actionRecords.current.set(item.assignmentId, { status: "pending" });
    const request = (action === "done" ? markDone : skipItem)(
      item.assignmentId,
      { rank: index + 1, listGeneratedAt: state.data.generatedAt },
      newRequestId(),
    ).then(
      (result) => {
        if (!result.ok) {
          // The server kept the item open: forget the record so the reconcile
          // shows the row again, where the server says it is.
          actionRecords.current.delete(item.assignmentId);
          void quietReload();
          setUndo((current) => (current?.item.assignmentId === item.assignmentId ? null : current));
          setActionError({
            message:
              action === "done"
                ? `Couldn't mark “${item.title}” done. ${result.error}`
                : `Couldn't skip “${item.title}”. ${result.error}`,
            needsReload: false,
          });
          return result.ok;
        }
        // The save is server truth from sequence savedAt on; a GET that started
        // before it may still have read the item open. The reconcile always
        // runs: it also rebuilds a plan that a budget submit may have built
        // while this POST was pending.
        const savedAt = requestId.current;
        actionRecords.current.set(item.assignmentId, { status: "saved", savedAt });
        lastSavedActionSeq.current = savedAt;
        if (action === "skip" && result.data.status !== "skipped") {
          // The skip route answers "done" when the item was already done
          // elsewhere: this tap changed nothing. The row stays off the list
          // (the server no longer reports it open), Undo is withdrawn —
          // deleting the earlier done is not this tap's to reverse — and a
          // neutral status line explains why.
          setUndo((current) => (current?.item.assignmentId === item.assignmentId ? null : current));
          setItemNotice(`“${item.title}” was already marked done.`);
          void quietReload();
          return false;
        }
        if (action === "skip") {
          setSkippedThisVisit((current) => new Map(current).set(item.assignmentId, item.title));
        } else {
          // A done save supersedes any skip this visit made: the item is no
          // longer merely off tonight's list.
          setSkippedThisVisit((current) => {
            if (!current.has(item.assignmentId)) {
              return current;
            }
            const next = new Map(current);
            next.delete(item.assignmentId);
            return next;
          });
        }
        void quietReload();
        return true;
      },
    );
    pendingActions.current.set(item.assignmentId, request);
    setUndo({ item, action });
    if (undoTimer.current) {
      clearTimeout(undoTimer.current);
    }
    undoTimer.current = setTimeout(() => setUndo(null), UNDO_MS);
  }

  async function handleUndo() {
    if (!undo) {
      return;
    }
    const { item } = undo;
    if (undoTimer.current) {
      clearTimeout(undoTimer.current);
    }
    setUndo(null);
    setActionError(null);
    setItemNotice(null);
    const saved = await pendingActions.current.get(item.assignmentId);
    pendingActions.current.delete(item.assignmentId);
    if (!saved) {
      // The action never saved — or the skip came back as already done, which
      // nothing here may undo — so there is no DELETE to send and no failure to
      // report; the reload shows what the server actually has. A failure
      // already forgot the record; an already-done skip keeps it guarding
      // older GETs.
      await quietReload();
      return;
    }
    const result = await undoItem(item.assignmentId, newRequestId());
    if (!result.ok) {
      // The item stays done or skipped on the server, so its record keeps
      // guarding older GETs.
      setActionError({ message: `Couldn't undo “${item.title}”. ${result.error}`, needsReload: false });
    } else {
      // The row is open again; the next GET may show it. A skipped item is no
      // longer one of this visit's skips, so an empty list may claim caught-up
      // again once the server agrees.
      actionRecords.current.delete(item.assignmentId);
      setSkippedThisVisit((current) => {
        const next = new Map(current);
        next.delete(item.assignmentId);
        return next;
      });
    }
    // Reload on success and on failure: the item only comes back when the list
    // reflects the server, so a slow undo keeps it off screen until this lands.
    await quietReload();
  }

  // From the "nothing fits" state: no budget at all, so the plan on screen
  // matches the full list the reload brings back.
  function showAllWork() {
    setHoursValue("");
    setHoursError(null);
    const saved = saveTodayHours(null);
    setStorageError(
      saved ? null : "Could not save your hours for this evening. The list will still use this budget.",
    );
    setHoursMessage(null);
    void reload(null);
  }

  // A loud reload is already in flight, so retry buttons must not overlap it.
  const busy = state.status === "loading";
  // Titles this visit skipped that are still off the list, for the empty
  // states: an empty list must not claim there is no open work while items are
  // merely off tonight's list.
  const skippedTitles = [...skippedThisVisit.values()];

  return (
    <>
      {/* The hours filter sits opposite the title, so it fills the header instead of
          leaving an empty row beside the button. */}
      <PageHeader
        eyebrow="Do this first"
        title="Today"
        description="Your open work, most important first."
        actions={
          <form className={styles.hoursForm} onSubmit={applyHours}>
            <Input
              label="Hours available tonight"
              hint="0.5 to 12 hours. Each item counts as 1 hour unless it has an estimate. Leave blank to show all work."
              error={hoursError}
              type="number"
              min="0.5"
              max="12"
              step="any"
              value={hoursValue}
              onChange={(event) => {
                setHoursValue(event.target.value);
                setHoursError(null);
              }}
            />
            <Button type="submit" className={styles.hoursSubmit} loading={state.status === "loading"}>
              Show what fits
            </Button>
          </form>
        }
      />
      {hoursMessage ? <p className={styles.hoursMessage} role="status">{hoursMessage}</p> : null}
      {storageError ? <Notice tone="warning">{storageError}</Notice> : null}
      {state.status === "loading" ? (
        <p className={styles.status} role="status">
          Loading your list…
        </p>
      ) : null}
      {state.status === "error" ? (
        <div className={styles.errorState}>
          <Notice tone="error">{state.message}</Notice>
          <Button variant="secondary" disabled={busy} onClick={() => void reload()}>
            Try again
          </Button>
        </div>
      ) : null}
      {actionError ? (
        <Notice tone="error">
          {actionError.message}{" "}
          {actionError.needsReload ? (
            <Button variant="secondary" disabled={busy} onClick={() => void reload()}>
              Reload list
            </Button>
          ) : null}
        </Notice>
      ) : null}
      {itemNotice ? (
        <p className={styles.status} role="status">
          {itemNotice}
        </p>
      ) : null}
      {state.status === "ready" ? (
        <>
          {state.data.hoursFilter ? (
            <p className={styles.planSummary} role="status">
              Showing work that fits in {state.data.hoursFilter.hours} hours tonight
              {state.data.hoursFilter.skippedCount > 0
                ? `; ${state.data.hoursFilter.skippedCount} ${state.data.hoursFilter.skippedCount === 1 ? "item" : "items"} left off the list.`
                : "."}
              {state.data.hoursFilter.unestimatedCount > 0
                ? " Items without a time estimate count as 1 hour."
                : ""}
            </p>
          ) : null}
          {state.data.items.length === 0 && planStale && !actionError?.needsReload ? (
            // The plan on screen is older than the last done: neither empty
            // state may speak for the server until the reconcile has applied.
            // A failed reconcile shows its error notice instead.
            <p className={styles.status} role="status">
              Updating your plan…
            </p>
          ) : state.data.items.length === 0 &&
            !planStale &&
            state.data.hoursFilter !== null &&
            state.data.hoursFilter.skippedCount > 0 ? (
            <section className={styles.emptyState} aria-labelledby="today-nothing-fits-title">
              <div className={styles.emptyMessage}>
                <h2 id="today-nothing-fits-title">
                  Nothing fits in {state.data.hoursFilter.hours}{" "}
                  {state.data.hoursFilter.hours === 1 ? "hour" : "hours"}
                </h2>
                <p>Each item counts as 1 hour unless it has an estimate. Try at least 1 hour, or clear the box to see everything.</p>
              </div>
              <Button variant="secondary" onClick={showAllWork}>
                Show all work
              </Button>
            </section>
          ) : state.data.items.length === 0 && planStale ? null : state.data.items.length === 0 &&
            skippedTitles.length > 0 &&
            (state.data.hoursFilter === null || state.data.hoursFilter.skippedCount === 0) ? (
            // Nothing open left on the plan, but this visit skipped items that
            // are still off tonight's list: the caught-up state would claim
            // there is no open work. Under a budget with items left off for not
            // fitting, the nothing-fits state stands; the false claim only
            // replaces the caught-up one.
            <section className={styles.emptyState} aria-labelledby="today-off-tonight-title">
              <div className={styles.emptyMessage}>
                <h2 id="today-off-tonight-title">You&apos;re all set for tonight</h2>
                <p>{offTonightSentence(skippedTitles)}</p>
              </div>
              <ButtonLink href="/classes" variant="secondary">
                View classes
              </ButtonLink>
            </section>
          ) : (
            <TodayItems items={state.data.items} onAction={handleAction} plans={plans} />
          )}
        </>
      ) : null}
      {undo ? (
        <div className={styles.undoBar} role="status">
          <span className={styles.undoText}>
            {undo.action === "done" ? (
              <>Marked “{undo.item.title}” done.</>
            ) : (
              <>“{undo.item.title}” is off tonight&apos;s list. Back tomorrow.</>
            )}
          </span>
          <button type="button" className={styles.undoButton} onClick={handleUndo}>
            Undo
          </button>
        </div>
      ) : null}
      <AskMyClasses />
    </>
  );
}

export function TodayItems({
  items,
  onAction,
  now,
  plans,
}: {
  items: TodayItem[];
  onAction?: (item: TodayItem, index: number, action: TodayItemAction) => void;
  // Fixed in tests so "today" and "tomorrow" don't depend on the clock.
  now?: Date;
  // The list's plan panels; left out when the panels are not wired up.
  plans?: PlansController;
}) {
  if (items.length === 0) {
    return (
      <section className={styles.emptyState} aria-labelledby="today-empty-title">
        <span className={styles.emptyMark} aria-hidden="true">
          ✓
        </span>
        <div className={styles.emptyMessage}>
          <h2 id="today-empty-title">You&apos;re all caught up!</h2>
          <p>There are no open items right now. Your Today list is ready when new work arrives.</p>
        </div>
        <ButtonLink href="/classes" variant="secondary">
          View classes
        </ButtonLink>
      </section>
    );
  }
  return (
    <ol className={styles.list} aria-label="Today">
      {/* Keyed by assignment so each row's plan panel keeps its state across
          quiet reloads and reordering while the row stays listed. */}
      {items.map((item, index) => (
        <TodayRow key={item.assignmentId} item={item} index={index} onAction={onAction} now={now} plans={plans} />
      ))}
    </ol>
  );
}

function TodayRow({
  item,
  index,
  onAction,
  now,
  plans,
}: {
  item: TodayItem;
  index: number;
  onAction?: (item: TodayItem, index: number, action: TodayItemAction) => void;
  now?: Date;
  plans?: PlansController;
}) {
  const share = shareLabel(item.share);
  const tag = boundaryTag(item.boundary);
  const canvasUrl = safeCanvasUrl(item.htmlUrl);
  return (
    <li className={styles.item}>
      {/* Positions in the list as shown, so marking one done never leaves a gap. */}
      <span className={styles.rank} aria-hidden="true">
        {index + 1}
      </span>
      <div className={styles.body}>
        {/* Title, course and due date stay visible so the list scans at a glance; the
            reason and the Canvas link open underneath. */}
        <details className={styles.details}>
          <summary className={styles.summary}>
            <span className={styles.title}>{item.title}</span>
            <span className={styles.meta}>
              <span>{item.courseName}</span>
              <span className={item.overdue ? styles.overdue : undefined}>
                {dueLabel(item.dueAt, item.overdue, now)}
              </span>
              {tag ? (
                <span className={item.boundary?.direction === "at-risk" ? styles.atRisk : styles.withinReach}>
                  {tag}
                </span>
              ) : null}
            </span>
          </summary>
          <div className={styles.detailContent}>
            <p className={styles.reason}>{item.reason}</p>
            <p className={styles.shareDetail}>
              <span>Weight share</span>
              <strong>{share ?? "Unavailable"}</strong>
            </p>
            {canvasUrl ? (
              <a className={styles.canvasLink} href={canvasUrl} target="_blank" rel="noopener noreferrer">
                Open in Canvas
              </a>
            ) : null}
          </div>
        </details>
        {plans ? (
          <PlanDisclosure
            assignmentId={item.assignmentId}
            title={item.title}
            panel={plans.panels.get(item.assignmentId) ?? EMPTY_PANEL}
            onToggle={() => plans.onToggle(item.assignmentId)}
            onMake={() => plans.onMake(item.assignmentId)}
            onRetryLoad={() => plans.onRetryLoad(item.assignmentId)}
          />
        ) : null}
      </div>
      <div className={styles.side}>
        {share ? (
          <span className={styles.share}>
            <span className={styles.shareValue}>{share}</span>
            <span className={styles.shareLabel}>of grade</span>
          </span>
        ) : null}
        {onAction ? (
          <>
            {/* "Not tonight" stays visually quieter than Done: the row's
                main action is doing the work, not putting it off. */}
            <button
              type="button"
              className={styles.skipButton}
              aria-label={`Not tonight: ${item.title}`}
              onClick={() => onAction(item, index, "skip")}
            >
              Not tonight
            </button>
            <button
              type="button"
              className={styles.doneButton}
              aria-label={`Mark ${item.title} done`}
              onClick={() => onAction(item, index, "done")}
            >
              Done
            </button>
          </>
        ) : null}
      </div>
    </li>
  );
}

// One row's read-only assignment plan. Opening the disclosure only reads the
// saved plan; the AI is asked solely by a panel's make button, which posts
// without hours so the whole plan comes back. The state itself lives in the
// list above the rows.
function PlanDisclosure({
  assignmentId,
  title,
  panel,
  onToggle,
  onMake,
  onRetryLoad,
}: {
  assignmentId: string;
  title: string;
  panel: PlanPanel;
  onToggle: () => void;
  onMake: () => void;
  onRetryLoad: () => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const state = panel.state;
  const inFlight = state.status === "loading" || state.status === "making";
  const statusLine =
    state.status === "loading" ? "Loading the plan…" : state.status === "making" ? "Making your plan…" : "";
  const panelId = `plan-${assignmentId}`;

  // A pressed button stays mounted but disabled, so focus is moved onto the
  // panel itself instead of falling to the body.
  function press(action: () => void) {
    action();
    panelRef.current?.focus();
  }

  const bodyProps = {
    disabled: inFlight,
    onMake: () => press(onMake),
    onRetryLoad: () => press(onRetryLoad),
    onRetryMake: () => press(onMake),
  };

  return (
    <div className={styles.planArea}>
      <button
        type="button"
        className={styles.planToggle}
        aria-label={`Plan for ${title}`}
        aria-expanded={panel.open}
        aria-controls={panel.open ? panelId : undefined}
        onClick={onToggle}
      >
        Plan
      </button>
      {panel.open ? (
        <div
          className={styles.planPanel}
          id={panelId}
          tabIndex={-1}
          ref={panelRef}
          aria-busy={inFlight || undefined}
        >
          {/* While a request is in flight the view it started from stays
              mounted with its buttons disabled, next to the status line. */}
          {state.status === "loading" || state.status === "making" ? (
            state.previous ? (
              <PlanBody state={state.previous} {...bodyProps} />
            ) : null
          ) : (
            <PlanBody state={state} {...bodyProps} />
          )}
          {/* The status region is always here while the panel is open, so its
              text changes onto an existing region. */}
          <p className={styles.planStatus} role="status">
            {statusLine}
          </p>
        </div>
      ) : null}
    </div>
  );
}

// The settled views of a plan panel; buttons pass disabled through so an
// in-flight overlay can keep them mounted but inert.
function PlanBody({
  state,
  disabled,
  onMake,
  onRetryLoad,
  onRetryMake,
}: {
  state: PlanPanelState;
  disabled: boolean;
  onMake: () => void;
  onRetryLoad: () => void;
  onRetryMake: () => void;
}) {
  if (state.status === "idle" || state.status === "loading" || state.status === "making") {
    return null;
  }
  if (state.status === "noPlan") {
    return (
      <div className={styles.planActions}>
        <p className={styles.planStatus}>No plan yet.</p>
        <Button variant="secondary" disabled={disabled} onClick={onMake}>
          Make a plan
        </Button>
      </div>
    );
  }
  if (state.status === "ready") {
    return (
      <div className={styles.planContent}>
        <ol className={styles.planSteps}>
          {state.steps.map((step, stepIndex) => (
            <li key={stepIndex}>
              <span className={styles.planStepTitle}>{step.title}</span>
              <span className={styles.planStepMinutes}>{formatPlanMinutes(step.minutes)}</span>
            </li>
          ))}
        </ol>
        <p className={styles.planTotal}>Total: {formatPlanMinutes(state.totalMinutes)}</p>
        <p className={styles.planNote}>Times are estimates.</p>
        {!state.current ? (
          <div className={styles.planActions}>
            <p className={styles.planStale} role="status">
              This assignment changed after this plan was made.
            </p>
            <Button variant="secondary" disabled={disabled} onClick={onMake}>
              Make a new plan
            </Button>
          </div>
        ) : null}
        {state.current && state.fresh ? (
          <p className={styles.planFresh} role="status">
            Today will use this time estimate the next time the list updates.
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <div className={styles.planActions}>
      <p className={styles.planError} role="alert">
        {state.message}
      </p>
      {state.retry === "load" ? (
        <Button variant="secondary" disabled={disabled} onClick={onRetryLoad}>
          Try again
        </Button>
      ) : null}
      {state.retry === "make" ? (
        <Button variant="secondary" disabled={disabled} onClick={onRetryMake}>
          Try again
        </Button>
      ) : null}
    </div>
  );
}
