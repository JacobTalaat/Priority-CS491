import { useCallback, useRef, useState } from "react";
import { getPlan, makePlan } from "@/lib/today-client";
import type { SavedPlanResponse } from "@/lib/today-client";
import { NO_PLAN_ERROR } from "@/lib/plan-messages";
import { EMPTY_PANEL, planPanelError } from "./plan-panel";
import type { PlanPanel, PlanPanelState, PlansController } from "./plan-panel";

// The plan panels live above the rows: the state is per assignment, so a row
// that leaves the screen (a done, a skip and its undo, a loud reload) keeps
// its panel, and a late response for an unlisted row is kept for when it
// comes back. getSeq is the list's GET sequence, which stamps when a make
// settled so the made-now note can be cleared by a later list GET.
export function usePlanPanels(getSeq: { current: number }): {
  plans: PlansController;
  clearFreshNotes: (startedAt: number) => void;
} {
  const [planPanels, setPlanPanels] = useState<Map<string, PlanPanel>>(new Map());
  // While one make is in flight no second POST may start, across unmounts
  // and remounts too.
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
        const madeAt = getSeq.current;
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

  function applySavedPlan(id: string, saved: SavedPlanResponse) {
    patchPlanPanel(id, (panel) => ({
      ...panel,
      state: {
        status: "ready",
        steps: saved.steps,
        totalMinutes: saved.totalMinutes,
        current: saved.current,
        fresh: saved.current,
        madeAt: saved.current ? getSeq.current : 0,
      },
    }));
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
    onSaved: applySavedPlan,
  };

  return { plans, clearFreshNotes };
}
