"use client";

import { useRef, useState, type FormEvent } from "react";
import { Button, Input, Notice } from "@/components/ui";
import { getSpread } from "@/lib/today-client";
import type { SpreadOverflowReason, SpreadOverflowStep, SpreadResponse, SpreadStep } from "@/lib/today-client";
import { isValidTodayHours, readTodayHours } from "@/lib/today-hours";
import { formatPlanMinutes } from "./plan-panel";
import styles from "./today.module.css";

// "Spread it out": the saved plan steps packed into the evenings left before
// each item is due. Its own disclosure below the list, collapsed until it is
// opened — opening fetches, and re-opening asks the server again with the
// hours of the last spread. Read-only: the route answers from what is
// already saved, and nothing here is written back.

const SPREAD_ID = "spread-panel";
const BAD_HOURS_MESSAGE = "Enter a number from 0.5 to 12 hours.";

type SpreadPhase = "idle" | "loading" | "error" | "ready";

type OverflowGroup = {
  assignmentId: string;
  title: string;
  course: string;
  reason: SpreadOverflowReason;
  steps: { stepTitle: string; minutes: number }[];
};

function groupOverflow(steps: readonly SpreadOverflowStep[]): OverflowGroup[] {
  const groups: OverflowGroup[] = [];
  const byId = new Map<string, OverflowGroup>();
  for (const step of steps) {
    let group = byId.get(step.assignmentId);
    if (!group) {
      group = {
        assignmentId: step.assignmentId,
        title: step.title,
        course: step.course,
        reason: step.reason,
        steps: [],
      };
      byId.set(step.assignmentId, group);
      groups.push(group);
    }
    group.steps.push({ stepTitle: step.stepTitle, minutes: step.minutes });
  }
  return groups;
}

function dayAfter(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date + 1)).toISOString().slice(0, 10);
}

function eveningLabel(day: string, today: string): string {
  if (day === today) {
    return "Tonight";
  }
  if (day === dayAfter(today)) {
    return "Tomorrow";
  }
  // Midday reads the right calendar day even where the offset crosses a DST line.
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "long",
    month: "short",
    day: "numeric",
  }).format(new Date(`${day}T12:00:00Z`));
}

export function SpreadSection() {
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<SpreadPhase>("idle");
  const [data, setData] = useState<SpreadResponse | null>(null);
  // The hours the spread on screen was fetched with, so a newer request under
  // other hours can tell it apart from one under the same hours.
  const [dataHours, setDataHours] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hoursValue, setHoursValue] = useState("");
  const [hoursError, setHoursError] = useState<string | null>(null);
  // A response that lands after a newer request started is stale and is
  // dropped instead of shown.
  const requestId = useRef(0);
  // The hours Refresh and a re-open repeat.
  const [lastHours, setLastHours] = useState<number | null>(null);
  const loading = phase === "loading";

  async function load(hours: number) {
    const startedAt = ++requestId.current;
    setLastHours(hours);
    setPhase("loading");
    // A spread made under other hours says nothing about these ones, so it
    // leaves the screen before the new request answers — pending or failed,
    // the panel never shows the old spread under new hours. A same-hours
    // refresh keeps it.
    if (data !== null && dataHours !== hours) {
      setData(null);
      setDataHours(null);
    }
    const result = await getSpread(hours);
    if (startedAt !== requestId.current) {
      return;
    }
    if (result.ok) {
      setData(result.data);
      setDataHours(hours);
      setPhase("ready");
      setErrorMessage(null);
    } else {
      setErrorMessage(result.error);
      setPhase("error");
    }
  }

  function toggle() {
    const next = !open;
    setOpen(next);
    // Opening fetches once: with the hours of the last spread when there is
    // one, otherwise with the saved Today hours; without either, the form
    // below asks, and nothing is fetched until the student answers.
    if (next) {
      if (lastHours !== null) {
        void load(lastHours);
        return;
      }
      const saved = readTodayHours();
      if (saved.ok && saved.hours !== null) {
        setHoursValue(String(saved.hours));
        void load(saved.hours);
      }
    }
  }

  function submitHours(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = hoursValue.trim();
    const hours = Number(value);
    if (value === "" || !isValidTodayHours(hours)) {
      setHoursError(BAD_HOURS_MESSAGE);
      return;
    }
    setHoursError(null);
    void load(hours);
  }

  function refresh() {
    if (lastHours !== null && !loading) {
      void load(lastHours);
    }
  }

  const showBody = phase === "ready" || ((phase === "loading" || phase === "error") && data !== null);
  const asksForHours = phase === "idle" && data === null;

  return (
    <section className={styles.spreadArea}>
      {/* The h2 owns the section, with the toggle inside it, so the panel's
          h3 headings nest underneath. */}
      <h2 className={styles.spreadTitle}>
        <button
          type="button"
          className={styles.spreadToggle}
          aria-expanded={open}
          aria-controls={open ? SPREAD_ID : undefined}
          onClick={toggle}
        >
          Spread it out
        </button>
      </h2>
      {open ? (
        <div className={styles.spreadPanel} id={SPREAD_ID} aria-busy={loading || undefined}>
          <form className={styles.spreadHoursForm} onSubmit={submitHours}>
            {/* The saved Today hours fill the box; without one the hint asks. */}
            <Input
              label="Hours per evening"
              hint={hoursValue.trim() === "" ? "0.5 to 12 hours. How much time can you give each evening?" : "0.5 to 12 hours."}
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
            <div className={styles.spreadHoursButtons}>
              <Button type="submit" loading={loading}>
                Show the spread
              </Button>
              <Button variant="secondary" disabled={lastHours === null || loading} onClick={refresh}>
                Refresh
              </Button>
            </div>
          </form>
          {asksForHours ? (
            <p className={styles.spreadStatus} role="status">
              How much time can you give each evening? Your saved plan steps are spread across the nights
              left before each item is due.
            </p>
          ) : null}
          {phase === "loading" ? (
            <p className={styles.spreadStatus} role="status">
              Spreading your work…
            </p>
          ) : null}
          {phase === "error" ? (
            <div className={styles.errorState}>
              <Notice tone="error">{errorMessage}</Notice>
              <Button variant="secondary" disabled={loading} onClick={refresh}>
                Try again
              </Button>
            </div>
          ) : null}
          {showBody && data ? <SpreadBody data={data} /> : null}
        </div>
      ) : null}
    </section>
  );
}

function SpreadBody({ data }: { data: SpreadResponse }) {
  const overflow = groupOverflow(data.overflow);
  if (data.evenings.length === 0 && overflow.length === 0 && data.unplanned.length === 0) {
    return (
      <p className={styles.spreadStatus} role="status">
        Nothing to spread out right now.
      </p>
    );
  }
  return (
    <div className={styles.spreadContent}>
      {data.evenings.length > 0 ? (
        <ol className={styles.spreadEvenings}>
          {data.evenings.map((evening) => (
            <li key={evening.day}>
              <h3 className={styles.spreadEvening}>
                {eveningLabel(evening.day, data.today)}{" "}
                <span className={styles.spreadEveningMinutes}>{formatPlanMinutes(evening.minutes)}</span>
              </h3>
              <ol className={styles.spreadSteps}>
                {evening.steps.map((step, index) => (
                  <SpreadStepRow key={`${step.assignmentId}:${index}`} step={step} />
                ))}
              </ol>
            </li>
          ))}
        </ol>
      ) : null}
      {overflow.some((group) => group.reason === "before-due") ? (
        <section className={styles.spreadSection} aria-labelledby="spread-overflow-title">
          <h3 id="spread-overflow-title" className={styles.spreadHeading}>
            Didn&apos;t fit this schedule before it&apos;s due
          </h3>
          <OverflowGroups groups={overflow.filter((group) => group.reason === "before-due")} />
        </section>
      ) : null}
      {overflow.some((group) => group.reason === "window") ? (
        <section className={styles.spreadSection} aria-labelledby="spread-window-title">
          <h3 id="spread-window-title" className={styles.spreadHeading}>
            Didn&apos;t fit this schedule in the next 15 days
          </h3>
          <OverflowGroups groups={overflow.filter((group) => group.reason === "window")} />
        </section>
      ) : null}
      {overflow.length > 0 ? (
        <p className={styles.spreadNote}>A different order or more time per evening may fit more.</p>
      ) : null}
      {data.unplanned.length > 0 ? (
        <section className={styles.spreadSection} aria-labelledby="spread-unplanned-title">
          <h3 id="spread-unplanned-title" className={styles.spreadHeading}>
            No plan yet
          </h3>
          <p className={styles.spreadNote}>
            “Make a plan” on the row adds them to this spread.
          </p>
          <ol className={styles.spreadTitles}>
            {data.unplanned.map((item) => (
              <li key={item.assignmentId}>{item.title}</li>
            ))}
          </ol>
        </section>
      ) : null}
      <p className={styles.spreadNote}>Times are estimates. Nothing here is saved.</p>
    </div>
  );
}

function SpreadStepRow({ step }: { step: SpreadStep }) {  return (
    <li>
      <span className={styles.spreadStepTitle}>{step.stepTitle}</span>
      <span className={styles.spreadMeta}>
        {step.title} · {step.course}
      </span>
      <span className={styles.spreadMinutes}>
        {formatPlanMinutes(step.minutes)}
        {step.overBudget ? " · longer than the evening" : ""}
      </span>
    </li>
  );
}

function OverflowGroups({ groups }: { groups: OverflowGroup[] }) {
  return (
    <ol className={styles.spreadGroups}>
      {groups.map((group) => (
        <li key={group.assignmentId}>
          <p className={styles.spreadGroupTitle}>
            {group.title} <span className={styles.spreadMeta}>{group.course}</span>
          </p>
          <ol className={styles.spreadSteps}>
            {group.steps.map((step, index) => (
              <li key={`${group.assignmentId}:${index}`}>
                <span className={styles.spreadStepTitle}>{step.stepTitle}</span>
                <span className={styles.spreadMinutes}>{formatPlanMinutes(step.minutes)}</span>
              </li>
            ))}
          </ol>
        </li>
      ))}
    </ol>
  );
}
