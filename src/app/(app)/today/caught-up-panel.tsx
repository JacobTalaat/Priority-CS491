"use client";

import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { ButtonLink } from "@/components/ui";
import { SyncNow } from "@/components/sync/sync-now";
import { formatLastSynced, getCalendarFeedStatus, getCanvasStatus, getLastSynced } from "@/lib/canvas-client";
import { getGradeSetupCourses } from "@/lib/grade-setup-client";
import styles from "./today.module.css";

// What the caught-up panel needs before it may speak for Canvas: whether
// Canvas is connected by token or by calendar feed, when the account last
// synced, and how many current classes were imported.
type CaughtUpFacts = {
  tokenConnected: boolean;
  feedConfigured: boolean;
  lastSyncedAt: string | null;
  currentCourses: number;
};

// The caught-up state of an empty Today list. It reads the Canvas facts once
// on mount and starts neutral ("No open items right now."): until every fact
// request lands — or if any of them fails — it does not claim the student is
// all caught up and shows no error banner. Unmounting cancels an in-flight
// answer, so a remount reads fresh facts.
//
// The words change as the facts land, so they live in one persistent
// role="status" region that survives every branch change while the panel is
// up; the actions under it change with the branch.
export function CaughtUpPanel({ onSynced }: { onSynced: () => void }) {
  const [facts, setFacts] = useState<CaughtUpFacts | null>(null);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(async () => {
      const [canvas, feed, lastSynced, courses] = await Promise.all([
        getCanvasStatus(),
        getCalendarFeedStatus(),
        getLastSynced(),
        getGradeSetupCourses(),
      ]);
      if (cancelled || !canvas.ok || !feed.ok || !lastSynced.ok || !courses.ok) {
        return;
      }
      setFacts({
        tokenConnected: canvas.data.connected,
        feedConfigured: feed.data.configured,
        lastSyncedAt: lastSynced.data.lastSyncedAt,
        currentCourses: courses.data.courses.length,
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Without facts every branch below would be a guess, so the panel stays
  // neutral: the empty list is the only fact already certain.
  let mark = false;
  let title = "No open items right now.";
  let body: string | null = null;
  let lastSyncedLine: string | null = null;
  let actions: ReactNode = (
    <ButtonLink href="/classes" variant="secondary">
      View classes
    </ButtonLink>
  );

  if (facts) {
    // No token and no calendar feed: nothing connects this account to Canvas,
    // whether or not it synced long ago.
    if (!facts.tokenConnected && !facts.feedConfigured) {
      title = "Canvas isn't connected";
      body = "Your Today list fills from your school's Canvas. Connect Canvas to bring your work in.";
      actions = (
        <ButtonLink href="/settings?from=onboarding" variant="secondary">
          Connect Canvas
        </ButtonLink>
      );
    } else if (facts.lastSyncedAt === null) {
      // Connected, but a sync has never run, so nothing was ever imported.
      title = "Nothing has been imported from Canvas yet";
      body = "Canvas is connected, but your classes haven't been synced. Run a sync to import them.";
      actions = <SyncNow onSynced={onSynced} />;
    } else if (facts.currentCourses === 0) {
      // Synced, but no current classes came in, so the list has nothing to rank.
      title = "No current classes were imported.";
      body = "Your last sync did not bring in any classes for this term. Sync again, or check your classes.";
      actions = (
        <>
          <SyncNow onSynced={onSynced} />
          <ButtonLink href="/classes" variant="secondary">
            View classes
          </ButtonLink>
        </>
      );
    } else {
      mark = true;
      title = "You're all caught up!";
      body = "There are no open items right now. Your Today list is ready when new work arrives.";
      lastSyncedLine = `Last synced: ${formatLastSynced(facts.lastSyncedAt)}`;
    }
  }

  return (
    <section className={styles.emptyState} aria-labelledby="today-caught-up-title">
      <div className={styles.emptyMessage} role="status">
        {mark ? (
          <span className={styles.emptyMark} aria-hidden="true">
            ✓
          </span>
        ) : null}
        <h2 id="today-caught-up-title">{title}</h2>
        {body ? <p>{body}</p> : null}
        {lastSyncedLine ? <p>{lastSyncedLine}</p> : null}
      </div>
      {actions}
    </section>
  );
}
