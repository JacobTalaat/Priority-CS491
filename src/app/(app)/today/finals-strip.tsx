"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { getCourseFinals } from "@/lib/course-client";
import type { FinalsRow } from "@/lib/course-client";
import { finalsStripLine, termEndText } from "@/lib/class-page";
import { useShowGrades } from "@/lib/grades-visibility";
import styles from "./finals-strip.module.css";

type LoadState = { status: "loading" } | { status: "empty" } | { status: "ready"; finals: FinalsRow[] };

// The finals strip sits above the Today list during the last two weeks of
// term: one line per class saying what the student needs on the final. It
// never blocks or breaks the list — nothing renders while it loads, when it
// fails, or when no class's term ends in the window, and its own failures say
// nothing rather than shouting over the list.
export function FinalsStrip() {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [showGrades] = useShowGrades();
  // Each request's sequence number, so a late response after a newer one (or
  // after the strip unmounted) is ignored, and a flag so at most one request
  // is ever in flight.
  const requestId = useRef(0);
  const inFlight = useRef(false);

  const load = useCallback(async () => {
    if (inFlight.current) {
      return;
    }
    inFlight.current = true;
    const startedAt = ++requestId.current;
    const result = await getCourseFinals();
    inFlight.current = false;
    if (requestId.current !== startedAt) {
      return;
    }
    setState(result.ok && result.data.finals.length > 0 ? { status: "ready", finals: result.data.finals } : { status: "empty" });
  }, []);

  useEffect(() => {
    void load();
    // Coming back to the page refreshes the strip without leaving it — a tab
    // or device sleep can outlast the two-week window, so a stale strip would
    // lie about the finals ahead.
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void load();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      // Any response still on its way after this is stale by the check above.
      requestId.current += 1;
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [load]);

  if (state.status !== "ready") {
    return null;
  }

  return (
    <section className={styles.strip} aria-labelledby="finals-strip-title">
      <h2 id="finals-strip-title" className={styles.title}>
        Finals
      </h2>
      <ul className={styles.rows}>
        {state.finals.map((row) => {
          const line = finalsStripLine(row.finalExam, row.missingCategories);
          return (
            <li key={row.courseId} className={styles.row}>
              <p className={styles.line}>
                <Link className={styles.classLink} href={`/classes/${encodeURIComponent(row.courseId)}`}>
                  {row.name}
                </Link>
                <span>ends {termEndText(row.termEndsAt)}</span>
                {/* The needed score is a grade figure, so it goes quiet with
                    the shared show-grades choice, like the class page's final
                    exam tool. The setup link is navigation, not a figure. */}
                <span>{showGrades ? line.sentence : "Grade hidden"}</span>
                {line.fixInSetup ? (
                  <span>
                    <Link className={styles.setupLink} href={`/weights?course=${encodeURIComponent(row.courseId)}`}>
                      Open the grade setup
                    </Link>
                  </span>
                ) : null}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
