"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button, ButtonLink, List, ListRow, Notice, PageHeader } from "@/components/ui";
import { getCourseDetails, getCourseGrade } from "@/lib/course-client";
import type { CourseDetailsResponse, CourseGradeResponse } from "@/lib/course-client";
import {
  categoryLine,
  dueText,
  finalExamOutOfReachNotice,
  finalExamRows,
  formatPercent,
  gradeSummary,
  scoreText,
  shareText,
  progressSummary,
  weightedNote,
} from "@/lib/class-page";
import { describeFinalExamResult } from "@/lib/final-exam-solver";
import { useShowGrades } from "@/lib/grades-visibility";
import styles from "./class-page.module.css";

type LoadState =
  | { status: "loading" }
  | { status: "not-found" }
  | { status: "error"; message: string }
  | { status: "ready"; details: CourseDetailsResponse; grade: GradeState };

// The grade is fetched separately, so a grade failure still leaves the assignments and
// class details on screen.
type GradeState = { ok: true; data: CourseGradeResponse } | { ok: false; message: string };

async function loadClass(courseId: string): Promise<LoadState> {
  const [details, grade] = await Promise.all([getCourseDetails(courseId), getCourseGrade(courseId)]);
  if (!details.ok) {
    return details.status === 404 ? { status: "not-found" } : { status: "error", message: details.error };
  }
  return {
    status: "ready",
    details: details.data,
    grade: grade.ok ? { ok: true, data: grade.data } : { ok: false, message: grade.error },
  };
}

export function ClassPage({ courseId }: { courseId: string }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });

  const reload = useCallback(async () => {
    setState({ status: "loading" });
    setState(await loadClass(courseId));
  }, [courseId]);

  useEffect(() => {
    let cancelled = false;
    loadClass(courseId).then((next) => {
      if (!cancelled) {
        setState(next);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [courseId]);

  if (state.status === "loading") {
    return (
      <p className={styles.muted} role="status">
        Loading this class…
      </p>
    );
  }
  if (state.status === "not-found") {
    return (
      <div className={styles.emptyState}>
        <h1 className={styles.emptyTitle}>Class not found</h1>
        <p className={styles.muted}>This class isn’t one of your current classes. It may have ended or been removed in Canvas.</p>
        <ButtonLink href="/classes">Back to classes</ButtonLink>
      </div>
    );
  }
  if (state.status === "error") {
    return (
      <div className={styles.emptyState}>
        <Notice tone="error">{state.message}</Notice>
        <Button variant="secondary" onClick={reload}>
          Try again
        </Button>
      </div>
    );
  }
  return <ClassPageView details={state.details} grade={state.grade} />;
}

export function ClassPageView({ details, grade }: { details: CourseDetailsResponse; grade: GradeState }) {
  const { course } = details;
  const setupHref = `/weights?course=${encodeURIComponent(course.id)}`;
  const eyebrow = [course.courseCode, course.term].filter(Boolean).join(" · ");
  const shares = new Map(grade.ok ? grade.data.shares.map((share) => [share.assignmentId, share]) : []);
  const [showGrades, toggleShowGrades] = useShowGrades();

  return (
    <div className={styles.page}>
      <Link className={styles.back} href="/classes">
        ← All classes
      </Link>
      <PageHeader
        eyebrow={eyebrow || undefined}
        title={course.name}
        actions={
          <>
            <Button variant="secondary" aria-pressed={!showGrades} onClick={toggleShowGrades}>
              {showGrades ? "Hide grades" : "Show grades"}
            </Button>
            <ButtonLink href={setupHref} variant="secondary">
              Grade setup
            </ButtonLink>
          </>
        }
      />

      {/* On wide screens the class details sit beside the grade and assignments instead of
          after them, so the whole class reads on one screen. */}
      <div className={styles.columns}>
        <div className={styles.main}>
          <section className={styles.section} aria-labelledby="class-grade">
            <h2 id="class-grade" className={styles.sectionTitle}>
              Grade
            </h2>
            {grade.ok ? (
              <GradeOverview grade={grade.data} setupHref={setupHref} showGrades={showGrades} />
            ) : (
              <Notice tone="error">{grade.message}</Notice>
            )}
          </section>

          {grade.ok ? (
            <section className={styles.section} aria-labelledby="class-final">
              <h2 id="class-final" className={styles.sectionTitle}>
                Final exam
              </h2>
              <FinalExamTool finalExam={grade.data.finalExam} setupHref={setupHref} showGrades={showGrades} />
            </section>
          ) : null}

          <section className={styles.section} aria-labelledby="class-assignments">
            <h2 id="class-assignments" className={styles.sectionTitle}>
              Assignments
            </h2>
            {details.assignments.length === 0 ? (
              <p className={styles.muted}>No assignments imported for this class yet. Sync Canvas to bring them in.</p>
            ) : (
              <List label="Assignments">
                {details.assignments.map((assignment) => {
                  const share = shares.get(assignment.id);
                  const category = share?.category ?? assignment.assignmentGroup?.name ?? null;
                  const meta = [dueText(assignment.dueAt, assignment.hasDueDate), category, shareText(share?.share)]
                    .filter(Boolean)
                    .join(" · ");
                  return (
                    <ListRow
                      key={assignment.id}
                      title={assignment.title}
                      meta={meta}
                      // The score is a grade figure; the due date, category and weight stay.
                      trailing={showGrades ? scoreText(assignment.grade, assignment.pointsPossible) : "Grade hidden"}
                    />
                  );
                })}
              </List>
            )}
          </section>

        </div>
        <aside className={styles.aside}>
          <section className={styles.section} aria-labelledby="class-details">
            <h2 id="class-details" className={styles.sectionTitle}>
              Class details
            </h2>
            <ClassDetails details={details.details} setupHref={setupHref} />
          </section>
        </aside>
      </div>
    </div>
  );
}

function GradeOverview({
  grade,
  setupHref,
  showGrades,
}: {
  grade: CourseGradeResponse;
  setupHref: string;
  showGrades: boolean;
}) {
  const summary = gradeSummary(grade.grade);
  const weighted = grade.engine === "weighted";
  const calculated = grade.grade.status === "calculated";
  const progress = calculated && grade.progress ? progressSummary(grade.progress) : null;
  return (
    <>
      <div className={styles.gradeBlock}>
        {/* The letter rides beside the percentage, the way the Classes cards show it. */}
        <p className={styles.gradeLine}>
          {calculated && !showGrades ? (
            // A note, not a number: it reads at text size, unlike the headline it replaces.
            <span className={styles.gradeHidden}>Grade hidden</span>
          ) : (
            <span className={styles.grade}>{summary.headline}</span>
          )}
          {calculated && showGrades && grade.letter !== null ? (
            <span className={styles.gradeLetter} data-tier={grade.letterTier ?? undefined}>
              {grade.letter}
            </span>
          ) : null}
        </p>
        {showGrades && progress ? (
          <div className={styles.progress}>
            <div
              className={styles.progressBar}
              role="progressbar"
              aria-label="Course graded so far"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progress.graded}
            >
              <span style={{ width: `${progress.graded}%` }} />
            </div>
            <p className={styles.progressLine}>{progress.earnedLine}</p>
            <p className={styles.muted}>{progress.gradedLine}</p>
            <p className={styles.progressLine}>
              {progress.bestText}
              {progress.bestLetter ? (
                <>
                  {" "}
                  (
                  <span className={styles.gradeLetterInline} data-tier={grade.progress?.bestLetterTier ?? undefined}>
                    {progress.bestLetter}
                  </span>
                  )
                </>
              ) : null}
            </p>
          </div>
        ) : null}
        {summary.detail ? <p className={styles.muted}>{summary.detail}</p> : null}
        <p className={styles.muted}>
          {weighted
            ? weightedNote(grade.setupSource)
            : grade.setupConfirmed
              ? "Based on total points, because your grade setup has no category weights."
              : "Based on total points until you confirm a grade setup."}
        </p>
      </div>

      <h3 className={styles.subTitle}>By category</h3>
      {weighted && grade.breakdown.length > 0 ? (
        <List label="Grade by category">
          {grade.breakdown.map((category) => (
            <ListRow
              key={category.category}
              title={category.category}
              // The weight ("60% of grade") is setup, not a grade figure, so it stays.
              meta={showGrades ? categoryLine(category) : "Grade hidden"}
              trailing={
                category.extraCredit === true
                  ? `Up to +${formatPercent(category.weight)} extra credit`
                  : `${formatPercent(category.weight)} of grade`
              }
            />
          ))}
        </List>
      ) : (
        <p className={styles.muted}>
          <Link className={styles.inlineLink} href={setupHref}>
            Confirm your grade setup
          </Link>{" "}
          to see your grade broken down by category.
        </p>
      )}
    </>
  );
}

function FinalExamTool({
  finalExam,
  setupHref,
  showGrades,
}: {
  finalExam: CourseGradeResponse["finalExam"];
  setupHref: string;
  showGrades: boolean;
}) {
  // The needed-score rows are grade figures, so the whole tool goes quiet while
  // grades are hidden.
  if (!showGrades) {
    return <p className={styles.muted}>Grade hidden</p>;
  }
  if (finalExam.status !== "solved" || finalExam.results.length === 0) {
    // Picking the final, or counting it in a category, happens on the grade setup page.
    const fixable = finalExam.status === "no-final" || finalExam.status === "final-not-counted";
    return (
      <p className={styles.muted}>
        {describeFinalExamResult(finalExam)}{" "}
        {fixable ? (
          <Link className={styles.inlineLink} href={setupHref}>
            Open the grade setup
          </Link>
        ) : null}
      </p>
    );
  }
  const outOfReach = finalExamOutOfReachNotice(finalExam);
  return (
    <>
      {outOfReach ? <Notice tone="warning">{outOfReach}</Notice> : null}
      <List label="What you need on the final">
        {finalExamRows(finalExam).map((row) => (
          <ListRow key={row.letter} title={row.letter} meta={row.sentence} trailing={row.badge} />
        ))}
      </List>
      {finalExam.otherWorkPending ? (
        <p className={styles.muted}>
          Other work in this class isn’t graded yet, so these numbers can move as those grades come in.
        </p>
      ) : null}
    </>
  );
}

const DETAIL_ROWS = [
  { key: "officeHours", label: "Office hours" },
  { key: "latePolicy", label: "Late policy" },
  { key: "contacts", label: "Contacts" },
] as const;

function ClassDetails({ details, setupHref }: { details: CourseDetailsResponse["details"]; setupHref: string }) {
  const extras = [
    details.instructor ? { label: "Instructor", value: details.instructor } : null,
    details.section ? { label: "Section", value: details.section } : null,
    details.credits !== null ? { label: "Credits", value: String(details.credits) } : null,
  ].filter((row): row is { label: string; value: string } => row !== null);
  const anyMissing = DETAIL_ROWS.some((row) => !details[row.key]);

  return (
    <>
      <dl className={styles.details}>
        {DETAIL_ROWS.map((row) => (
          <div key={row.key} className={styles.detailRow}>
            <dt className={styles.detailLabel}>{row.label}</dt>
            <dd className={details[row.key] ? styles.detailValue : styles.detailMissing}>
              {details[row.key] ?? "Not added yet"}
            </dd>
          </div>
        ))}
        {extras.map((row) => (
          <div key={row.label} className={styles.detailRow}>
            <dt className={styles.detailLabel}>{row.label}</dt>
            <dd className={styles.detailValue}>{row.value}</dd>
          </div>
        ))}
      </dl>
      {anyMissing ? (
        <p className={styles.muted}>
          Add these on the{" "}
          <Link className={styles.inlineLink} href={setupHref}>
            grade setup page
          </Link>
          , or upload your syllabus there to fill them in.
        </p>
      ) : null}
    </>
  );
}
