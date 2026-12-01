"use client";

import { useRef } from "react";
import { Button } from "@/components/ui";
import { NETWORK_ERROR } from "@/lib/api-client";
import type { PlanStep } from "@/lib/today-client";
import styles from "./today.module.css";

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
export type PlanPanelState =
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

export type PlanPanel = { open: boolean; state: PlanPanelState };

export const EMPTY_PANEL: PlanPanel = { open: false, state: { status: "idle" } };

export type PlansController = {
  panels: Map<string, PlanPanel>;
  onToggle: (assignmentId: string) => void;
  onMake: (assignmentId: string) => void;
  onRetryLoad: (assignmentId: string) => void;
};

// Turns any failed plan request into a distinct, plain panel message. The
// daily limit speaks with the server's own words and offers no retry; a
// POST's 404 is the server's message with nothing to retry; 502 and 503 read
// differently per direction; a network failure says so.
export function planPanelError(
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

// One row's read-only assignment plan. Opening the disclosure only reads the
// saved plan; the AI is asked solely by a panel's make button, which posts
// without hours so the whole plan comes back.
export function PlanDisclosure({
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
