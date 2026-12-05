"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button, ButtonLink, Input, List, ListRow, Notice, PageHeader } from "@/components/ui";
import { getCourseDetails, getCourseGrade, getCourseWhatIf } from "@/lib/course-client";
import type { CourseDetailsResponse, CourseGradeResponse, CourseWhatIfResponse } from "@/lib/course-client";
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
  remainingWorkCountLine,
  remainingWorkMissingLine,
  remainingWorkOutOfReachNotice,
  remainingWorkRows,
  REMAINING_WORK_ASSUMPTIONS,
} from "@/lib/class-page";
import { describeFinalExamResult } from "@/lib/final-exam-solver";
import { describeRemainingWorkResult } from "@/lib/remaining-work-solver";
import { useShowGrades } from "@/lib/grades-visibility";
import styles from "./class-page.module.css";

type LoadState =
  | { status: "loading" }
  | { status: "not-found" }
  | { status: "error"; message: string }
  | { status: "ready"; details: CourseDetailsResponse; grade: GradeState };

// Older API responses may omit the combined grade, so keep the separate request
// as a compatibility fallback.
type GradeState = { ok: true; data: CourseGradeResponse } | { ok: false; message: string };

async function loadClass(courseId: string): Promise<LoadState> {
  const details = await getCourseDetails(courseId);
  if (!details.ok) {
    return details.status === 404 ? { status: "not-found" } : { status: "error", message: details.error };
  }
  if (details.data.grade) {
    return {
      status: "ready",
      details: details.data,
      grade: { ok: true, data: details.data.grade },
    };
  }
  const grade = await getCourseGrade(courseId);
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

          {grade.ok ? (
            <section className={styles.section} aria-labelledby="class-remaining">
              <h2 id="class-remaining" className={styles.sectionTitle}>
                Remaining work
              </h2>
              <RemainingWorkTool
                remainingWork={grade.data.remainingWork}
                assignments={details.assignments}
                setupHref={setupHref}
                showGrades={showGrades}
              />
            </section>
          ) : null}

          {grade.ok ? (
            <section className={styles.section} aria-labelledby="class-what-if">
              <h2 id="class-what-if" className={styles.sectionTitle}>
                What if
              </h2>
              <WhatIfTool
                courseId={course.id}
                assignments={details.assignments}
                grade={grade.data}
                setupHref={setupHref}
                showGrades={showGrades}
              />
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

function RemainingWorkTool({
  remainingWork,
  assignments,
  setupHref,
  showGrades,
}: {
  remainingWork: CourseGradeResponse["remainingWork"];
  assignments: CourseDetailsResponse["assignments"];
  setupHref: string;
  showGrades: boolean;
}) {
  // The needed averages are grade figures, so the whole tool goes quiet while
  // grades are hidden, the same as the final exam tool.
  if (!showGrades) {
    return <p className={styles.muted}>Grade hidden</p>;
  }
  if (remainingWork.status !== "solved" || remainingWork.results.length === 0) {
    // Nothing has been imported yet, so there is genuinely nothing to solve.
    if (assignments.length === 0) {
      return <p className={styles.muted}>No assignments imported for this class yet.</p>;
    }
    // Adding letter cutoffs, or counting the final's weight in a category,
    // happens on the grade setup page.
    const fixable =
      remainingWork.status === "no-cutoffs" ||
      (remainingWork.status === "unsupported" && remainingWork.reason === "unassigned-weight");
    return (
      <p className={styles.muted}>
        {describeRemainingWorkResult(remainingWork)}{" "}
        {fixable ? (
          <Link className={styles.inlineLink} href={setupHref}>
            Open the grade setup
          </Link>
        ) : null}
      </p>
    );
  }
  const outOfReach = remainingWorkOutOfReachNotice(remainingWork);
  const countLine = remainingWorkCountLine(remainingWork);
  const missingLine = remainingWorkMissingLine(remainingWork);
  return (
    <>
      {outOfReach ? <Notice tone="warning">{outOfReach}</Notice> : null}
      <List label="Average you need on the rest">
        {remainingWorkRows(remainingWork).map((row) => (
          <ListRow key={row.letter} title={row.letter} meta={row.sentence} trailing={row.badge} />
        ))}
      </List>
      {countLine ? <p className={styles.muted}>{countLine}</p> : null}
      {missingLine ? <p className={styles.muted}>{missingLine}</p> : null}
      <p className={styles.muted}>{REMAINING_WORK_ASSUMPTIONS}</p>
    </>
  );
}

type WhatIfAnswer = { assignmentId: string; score: number; data: CourseWhatIfResponse };

function WhatIfTool({
  courseId,
  assignments,
  grade,
  setupHref,
  showGrades,
}: {
  courseId: string;
  assignments: CourseDetailsResponse["assignments"];
  grade: CourseGradeResponse;
  setupHref: string;
  showGrades: boolean;
}) {
  // An assignment can stand in for a what-if when the grade math counts it
  // (a share above 0; null means it sits outside the math entirely, and when
  // the grade is refused every share is null) and no real score is on it yet.
  const shareById = new Map(grade.shares.map((share) => [share.assignmentId, share.share]));
  const counted = (assignment: CourseDetailsResponse["assignments"][number]) => {
    const share = shareById.get(assignment.id);
    return share !== null && share !== undefined && share > 0;
  };
  const scored = (assignment: CourseDetailsResponse["assignments"][number]) =>
    typeof assignment.grade?.score === "number" && Number.isFinite(assignment.grade.score);
  const eligible = assignments.filter((assignment) => counted(assignment) && !scored(assignment));

  // The first eligible assignment is picked to start, so the tool is one
  // score away from an answer.
  const [assignmentId, setAssignmentId] = useState(() => eligible[0]?.id ?? "");
  const [scoreText, setScoreText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [answer, setAnswer] = useState<WhatIfAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  // One request counter for the whole tool, the way today-list tracks its
  // reloads: a response stands only while no newer request started.
  const requestId = useRef(0);
  useEffect(() => {
    // An unmounted tool never takes a late response.
    return () => {
      requestId.current += 1;
    };
  }, []);

  // Changing what is asked for invalidates the in-flight request at once: its
  // answer, error and loading flag all drop, and the button is usable again
  // immediately. Going back to the old inputs does not bring the answer back.
  function invalidate() {
    requestId.current += 1;
    setAnswer(null);
    setError(null);
    setSubmitting(false);
  }

  // The hypothetical grades are grade figures, so the whole tool goes quiet
  // while grades are hidden, the same as the final exam tool.
  if (!showGrades) {
    return <p className={styles.muted}>Grade hidden</p>;
  }

  // The grade engine itself refuses this class — a rule no engine can apply,
  // in a weighted or a points course alike — so a what-if would be refused the
  // same way. Say that, with the wording the grade already uses.
  if (grade.grade.status === "unsupported") {
    return <p className={styles.muted}>{gradeSummary(grade.grade).detail}</p>;
  }
  if (assignments.length === 0) {
    return <p className={styles.muted}>No assignments imported for this class yet.</p>;
  }
  // Only state what is known: when something counts and all of it is graded,
  // there is genuinely nothing left to try; anything else — nothing mapped,
  // null shares, an unpicked final's weight — may change on the setup page.
  const countedAssignments = assignments.filter(counted);
  if (countedAssignments.length > 0 && countedAssignments.every(scored)) {
    return (
      <p className={styles.muted}>
        Every assignment that counts toward your grade already has a grade, so there is nothing to try.
      </p>
    );
  }
  if (eligible.length === 0) {
    return (
      <p className={styles.muted}>
        No ungraded assignment counts toward your grade yet.{" "}
        <Link className={styles.inlineLink} href={setupHref}>
          Open the grade setup
        </Link>
      </p>
    );
  }

  const selected = eligible.find((assignment) => assignment.id === assignmentId) ?? null;
  const score = Number(scoreText);
  const scoreValid =
    scoreText.trim() !== "" &&
    Number.isFinite(score) &&
    score >= 0 &&
    selected !== null &&
    Number.isFinite(selected.pointsPossible) &&
    score <= selected.pointsPossible;

  const selectedTitle = answer ? assignments.find((assignment) => assignment.id === answer.assignmentId)?.title : null;
  const current =
    grade.grade.status === "calculated"
      ? `${formatPercent(grade.grade.percentage)}${grade.letter ? ` (${grade.letter})` : ""}`
      : null;

  async function submit() {
    if (!selected || !scoreValid || submitting) {
      return;
    }
    const startedAt = ++requestId.current;
    setSubmitting(true);
    setError(null);
    const response = await getCourseWhatIf(courseId, selected.id, score);
    // An invalidated or unmounted tool takes nothing from this response: not
    // the answer, not the error, not the loading flag.
    if (requestId.current !== startedAt) {
      return;
    }
    setSubmitting(false);
    if (response.ok) {
      setAnswer({ assignmentId: selected.id, score, data: response.data });
    } else {
      setAnswer(null);
      setError(response.error);
    }
  }

  return (
    <>
      <div className={styles.whatIfForm}>
        <div className={styles.whatIfField}>
          <label className={styles.whatIfLabel} htmlFor="what-if-assignment">
            Assignment
          </label>
          <select
            id="what-if-assignment"
            className={styles.whatIfSelect}
            value={assignmentId}
            onChange={(event) => {
              invalidate();
              setAssignmentId(event.target.value);
            }}
          >
            <option value="">Pick an ungraded assignment…</option>
            {eligible.map((assignment) => (
              <option key={assignment.id} value={assignment.id}>
                {assignment.title}
              </option>
            ))}
          </select>
        </div>
        {selected ? (
          <Input
            label={`Score (out of ${selected.pointsPossible})`}
            hint="Hypothetical only; nothing is saved."
            type="number"
            inputMode="decimal"
            step="any"
            min={0}
            max={selected.pointsPossible}
            value={scoreText}
            error={scoreText.trim() !== "" && !scoreValid ? `Enter a score from 0 to ${selected.pointsPossible}.` : null}
            onChange={(event) => {
              invalidate();
              setScoreText(event.target.value);
            }}
          />
        ) : null}
        <Button onClick={submit} disabled={!selected || !scoreValid} loading={submitting}>
          See the grade
        </Button>
      </div>

      {error ? <Notice tone="error">{error}</Notice> : null}

      {answer && selectedTitle ? (
        <div className={styles.whatIfResult} role="status">
          {/* Clearly hypothetical, and read beside the grade it would replace. */}
          <p className={styles.whatIfLine}>
            Hypothetical: {formatPercent(answer.data.percentage)}
            {answer.data.letter ? ` (${answer.data.letter})` : ""} with a {answer.score} on {selectedTitle}.{" "}
            {current ? `Right now: ${current}.` : "You don't have a grade yet."}
          </p>
        </div>
      ) : null}

      <p className={styles.muted}>
        Other ungraded work is left out of this number, so the real grade can differ.
      </p>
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
