"use client";

import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Button, Input } from "@/components/ui";
import { generatePlan, getPlan, savePlan } from "@/lib/today-client";
import type { TodayItem, TodayPlanStep } from "@/lib/today-client";
import styles from "./plan-panel.module.css";

type PlanState =
  | { status: "loading" }
  | { status: "generating" }
  | { status: "error"; message: string }
  | { status: "ready"; steps: PlanDraftStep[] };

type PlanDraftStep = { title: string; minutes: string };

function toDraftSteps(steps: TodayPlanStep[]): PlanDraftStep[] {
  return steps.map((step) => ({ title: step.title, minutes: String(step.minutes) }));
}

export function PlanPanel({
  item,
  hoursAvailable,
  onClose,
}: {
  item: TodayItem;
  hoursAvailable: number | null;
  onClose: () => void;
}) {
  const [state, setState] = useState<PlanState>({ status: "loading" });
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setState({ status: "loading" });
    setSaveMessage(null);
    const saved = await getPlan(item.assignmentId);
    if (!saved.ok) {
      setState({ status: "error", message: saved.error });
      return;
    }
    if (saved.data.steps !== null) {
      setState({ status: "ready", steps: toDraftSteps(saved.data.steps) });
      return;
    }
    setState({ status: "generating" });
    const generated = await generatePlan(item.assignmentId, hoursAvailable);
    if (!generated.ok) {
      setState({ status: "error", message: generated.error });
      return;
    }
    setState({ status: "ready", steps: toDraftSteps(generated.data.steps) });
  }, [hoursAvailable, item.assignmentId]);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        void load();
      }
    });
    return () => {
      cancelled = true;
    };
  }, [load]);

  useEffect(() => {
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  function updateStep(index: number, patch: Partial<PlanDraftStep>) {
    if (state.status !== "ready") {
      return;
    }
    setState({
      status: "ready",
      steps: state.steps.map((step, stepIndex) => (stepIndex === index ? { ...step, ...patch } : step)),
    });
    setSaveMessage(null);
  }

  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.status !== "ready" || saving) {
      return;
    }
    setSaving(true);
    setSaveMessage(null);
    const steps = state.steps.map((step) => ({ title: step.title, minutes: Number(step.minutes) }));
    const result = await savePlan(item.assignmentId, steps);
    setSaving(false);
    if (!result.ok) {
      setSaveMessage(result.error);
      return;
    }
    setState({ status: "ready", steps: toDraftSteps(result.data.steps) });
    setSaveMessage("Plan saved.");
  }

  return (
    <div
      className={styles.overlay}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section className={styles.panel} role="dialog" aria-modal="true" aria-labelledby="plan-title">
        <div className={styles.header}>
          <div>
            <p className={styles.eyebrow}>Plan tonight</p>
            <h2 id="plan-title">{item.title}</h2>
            <p className={styles.course}>{item.courseName}</p>
          </div>
          <Button variant="ghost" className={styles.close} onClick={onClose} aria-label="Close plan" autoFocus>
            Close
          </Button>
        </div>
        {state.status === "loading" || state.status === "generating" ? (
          <p className={styles.status} role="status">
            {state.status === "generating" ? "Generating steps…" : "Loading your plan…"}
          </p>
        ) : state.status === "error" ? (
          <div className={styles.error}>
            <p role="alert">{state.message}</p>
            <Button variant="secondary" onClick={() => void load()}>Try again</Button>
          </div>
        ) : (
          <form onSubmit={handleSave}>
            <ol className={styles.steps}>
              {state.steps.map((step, index) => (
                <li className={styles.step} key={index}>
                  <span className={styles.stepNumber} aria-hidden="true">{index + 1}</span>
                  <Input
                    label={`Step ${index + 1}`}
                    value={step.title}
                    maxLength={120}
                    onChange={(event) => updateStep(index, { title: event.target.value })}
                  />
                  <Input
                    label="Minutes"
                    type="number"
                    min="5"
                    max="240"
                    step="1"
                    value={step.minutes}
                    onChange={(event) => updateStep(index, { minutes: event.target.value })}
                  />
                </li>
              ))}
            </ol>
            {saveMessage ? (
              <p
                className={saveMessage === "Plan saved." ? styles.saved : styles.errorMessage}
                role={saveMessage === "Plan saved." ? "status" : "alert"}
              >
                {saveMessage}
              </p>
            ) : null}
            <div className={styles.actions}>
              <Button type="submit" loading={saving}>Save steps</Button>
              <Button type="button" variant="secondary" onClick={onClose}>Close</Button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
