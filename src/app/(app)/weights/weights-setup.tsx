"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button, ButtonLink, Input, Notice, PageHeader, TextArea } from "@/components/ui";
import { mappingSummary, unmappedAssignmentIds } from "@/lib/assignment-mapping";
import { detailText, detailValue, formatContacts } from "@/lib/class-details";
import { FINAL_NOT_ON_CANVAS_MESSAGE } from "@/lib/final-exam-setup-message";
import type { GradeSetupPayload } from "@/lib/grade-setup";
import { getGradeSetupCourses, saveGradeSetup } from "@/lib/grade-setup-client";
import type { GradeSetupCourse } from "@/lib/grade-setup-client";
import { isCompleteTotal, weightTotalMessage } from "@/lib/weight-total";
import {
  canvasWeightsAvailable,
  resolveWeightPrecedence,
  syllabusReadMessage,
  type CanvasAssignment,
  type CanvasGroup,
} from "@/lib/weight-precedence";
import type { SyllabusSuggestions } from "@/lib/syllabus-client";
import { SyllabusUpload } from "@/components/syllabus/syllabus-upload";
import { logEvent } from "@/lib/usage";
import { NotificationOffer } from "@/components/notifications/notification-offer";
import { browserPermission, readPromptDismissed, shouldOfferNotifications } from "@/lib/notification-prompt";
import { findBrowserSubscription } from "@/lib/push-subscribe";
import styles from "./weights.module.css";

// extraCredit: a bonus on top of the 100 ("up to 5% extra credit"), left out of the total.
type CategoryField = { name: string; weight: string; extraCredit?: boolean };
export type FormState = {
  categories: CategoryField[];
  assignmentMappings: Record<string, string>;
  finalExamWeight: string;
  cutoffs: Record<string, string>;
  instructor: string;
  section: string;
  credits: string;
  officeHours: string;
  latePolicy: string;
  contacts: string;
  // The assignment that is the final exam, for the final exam tool; "" when there isn't one.
  finalExamAssignmentId: string;
};

// Class details the syllabus reader can fill in, shown with a "from your syllabus" hint.
type ReadDetailField = "instructor" | "officeHours" | "latePolicy" | "contacts";
const READ_DETAIL_FIELDS: ReadDetailField[] = ["instructor", "officeHours", "latePolicy", "contacts"];

const DEFAULT_CUTOFFS = { A: "90", B: "80", C: "70", D: "60", F: "0" };

function blankForm(): FormState {
  return {
    categories: [{ name: "Homework", weight: "100" }],
    assignmentMappings: {},
    finalExamWeight: "0",
    cutoffs: { ...DEFAULT_CUTOFFS },
    instructor: "",
    section: "",
    credits: "",
    officeHours: "",
    latePolicy: "",
    contacts: "",
    finalExamAssignmentId: "",
  };
}

function numberValue(value: string): number {
  return value.trim() === "" ? Number.NaN : Number(value);
}

function formForCourse(course: GradeSetupCourse): FormState {
  const saved = course.gradeSetup;
  if (saved) {
    return {
      categories: saved.categories.map((category) => ({
        name: category.name,
        weight: String(category.weight),
        ...(category.extraCredit === true ? { extraCredit: true } : {}),
      })),
      assignmentMappings: Object.fromEntries(
        saved.assignmentMappings.map((mapping) => [mapping.assignmentId, mapping.category]),
      ),
      finalExamWeight: String(saved.finalExamWeight),
      // An auto setup confirmed from Canvas saves no grading scale, so the editor
      // starts from the same defaults a brand-new manual setup gets.
      cutoffs:
        Object.keys(saved.cutoffs).length === 0
          ? { ...DEFAULT_CUTOFFS }
          : Object.fromEntries(
              Object.entries(saved.cutoffs).map(([label, cutoff]) => [label, String(cutoff)]),
            ),
      instructor: typeof saved.classDetails.instructor === "string" ? saved.classDetails.instructor : "",
      section: typeof saved.classDetails.section === "string" ? saved.classDetails.section : "",
      credits:
        typeof saved.classDetails.credits === "number" ? String(saved.classDetails.credits) : "",
      officeHours: detailText(saved.classDetails, "officeHours"),
      latePolicy: detailText(saved.classDetails, "latePolicy"),
      contacts: detailText(saved.classDetails, "contacts"),
      finalExamAssignmentId: detailText(saved.classDetails, "finalExamAssignmentId"),
    };
  }

  const categories = course.assignmentGroups
    .filter((group) => group.groupWeight !== null)
    .map((group) => ({ name: group.name, weight: String(group.groupWeight) }));
  if (categories.length === 0) {
    const form = blankForm();
    form.assignmentMappings = Object.fromEntries(
      course.assignments.map((assignment) => [assignment.id, form.categories[0].name]),
    );
    return form;
  }

  const categoryNames = new Set(categories.map((category) => category.name.toLowerCase()));
  const assignmentMappings = Object.fromEntries(
    course.assignments
      .filter(
        (assignment) =>
          assignment.assignmentGroup &&
          categoryNames.has(assignment.assignmentGroup.name.toLowerCase()),
      )
      .map((assignment) => [assignment.id, assignment.assignmentGroup!.name]),
  );
  const categoryTotal = categories.reduce((sum, category) => sum + numberValue(category.weight), 0);
  return {
    categories,
    assignmentMappings,
    finalExamWeight: String(Math.max(0, 100 - categoryTotal)),
    cutoffs: { ...DEFAULT_CUTOFFS },
    instructor: "",
    section: "",
    credits: "",
    officeHours: "",
    latePolicy: "",
    contacts: "",
    finalExamAssignmentId: "",
  };
}

function firstInstructorContactIndex(contacts: SyllabusSuggestions["contacts"]): number {
  for (let index = 0; index < contacts.length; index++) {
    const contact = contacts[index];
    if (
      contact.role !== null &&
      /instructor/i.test(contact.role) &&
      contact.name !== null &&
      contact.name.trim() !== ""
    ) {
      return index;
    }
  }
  return -1;
}

// Fills the suggested grading rules into the form state. A fact the syllabus did not state
// leaves the form's value alone: a missing suggestion is "did not say", not a default.
// PR-39: the professor's Canvas group weights outrank a syllabus read. resolveWeightPrecedence
// keeps every weight Canvas already provides and lets the syllabus fill only what Canvas
// leaves out; the syllabus replaces the categories wholesale only when Canvas has none.
function applySyllabusSuggestionsWithOutcome(
  current: FormState,
  suggestions: SyllabusSuggestions,
  canvasGroups: CanvasGroup[],
  canvasAssignments: CanvasAssignment[]
): { form: FormState; canvasKept: boolean } {
  const resolved = resolveWeightPrecedence({
    current: {
      categories: current.categories,
      assignmentMappings: current.assignmentMappings,
      finalExamWeight: current.finalExamWeight,
    },
    suggestedCategories: suggestions.categories,
    suggestedFinalExamWeight: suggestions.finalExamWeight,
    canvasGroups,
    canvasAssignments,
  });
  const instructorIndex = firstInstructorContactIndex(suggestions.contacts);
  return {
    form: {
      categories: resolved.categories,
      assignmentMappings: resolved.assignmentMappings,
      finalExamWeight: resolved.finalExamWeight,
      // A syllabus may state only some cutoff labels, so suggestions merge over the current
      // ones and no known label is lost.
      cutoffs: Object.fromEntries(
        Object.entries({ ...current.cutoffs, ...suggestions.cutoffs }).map(([label, value]) => [
          label,
          String(value),
        ]),
      ),
      // Details only fill empty fields, so a read never overwrites what the student typed.
      instructor:
        current.instructor.trim() === "" && instructorIndex !== -1
          ? (suggestions.contacts[instructorIndex].name ?? "").trim()
          : current.instructor,
      section: current.section,
      credits: current.credits,
      officeHours:
        current.officeHours.trim() === "" && suggestions.officeHours !== null
          ? suggestions.officeHours
          : current.officeHours,
      latePolicy:
        current.latePolicy.trim() === "" && suggestions.latePolicy !== null
          ? suggestions.latePolicy
          : current.latePolicy,
      contacts: current.contacts.trim() === "" ? formatContacts(suggestions.contacts) || current.contacts : current.contacts,
      finalExamAssignmentId: current.finalExamAssignmentId,
    },
    canvasKept: resolved.canvasKept,
  };
}

export function applySyllabusSuggestions(
  current: FormState,
  suggestions: SyllabusSuggestions,
  canvasGroups: CanvasGroup[] = [],
  canvasAssignments: CanvasAssignment[] = []
): FormState {
  return applySyllabusSuggestionsWithOutcome(current, suggestions, canvasGroups, canvasAssignments)
    .form;
}

// Everything that stops the setup from being confirmed, in the order the form shows it.
// Confirm stays off until this is empty, and the same list explains why.
// The class to open first: the one named in ?course= when it is one of the student's
// current classes, otherwise the first class.
export function pickCourse(courses: GradeSetupCourse[], courseId?: string): GradeSetupCourse | null {
  return courses.find((course) => course.id === courseId) ?? courses[0] ?? null;
}

const confirmedDateFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  year: "numeric",
});

// Assignments imported after the setup was confirmed have no category until it's edited.
export function assignmentsMissingFromSetup(course: GradeSetupCourse): number {
  const saved = course.gradeSetup;
  if (!saved) {
    return 0;
  }
  const categories = new Set(saved.categories.map((category) => category.name.trim().toLowerCase()));
  const mapped = new Set(
    saved.assignmentMappings
      .filter((mapping) => categories.has(mapping.category.trim().toLowerCase()))
      .map((mapping) => mapping.assignmentId),
  );
  return course.assignments.filter((assignment) => !mapped.has(assignment.id)).length;
}

export function confirmProblems(form: FormState, assignments: { id: string }[]): string[] {
  const problems: string[] = [];
  const categories = form.categories.map((category) => ({
    name: category.name.trim(),
    weight: numberValue(category.weight),
    extraCredit: category.extraCredit === true,
  }));
  if (
    categories.length > 0 &&
    categories.every((category) => category.extraCredit)
  ) {
    problems.push("Add at least one category that isn't extra credit.");
  }
  if (
    categories.some(
      (category) =>
        category.name.length === 0 || !Number.isFinite(category.weight) || category.weight < 0 || category.weight > 100,
    )
  ) {
    problems.push("Give every category a name and a weight from 0 to 100.");
  }
  if (new Set(categories.map((category) => category.name.toLowerCase())).size !== categories.length) {
    problems.push("Category names must be unique.");
  }
  const finalExamWeight = numberValue(form.finalExamWeight);
  if (!Number.isFinite(finalExamWeight) || finalExamWeight < 0 || finalExamWeight > 100) {
    problems.push("The final exam weight must be from 0 to 100.");
  }
  // The save step refuses this too: a final exam weight only counts toward the grade
  // for the assignment picked as the final.
  if (
    Number.isFinite(finalExamWeight) &&
    finalExamWeight > 0 &&
    finalExamWeight <= 100 &&
    !assignments.some((assignment) => assignment.id === form.finalExamAssignmentId)
  ) {
    problems.push(FINAL_NOT_ON_CANVAS_MESSAGE);
  }
  // Extra credit is on top of the 100, so it isn't part of the total.
  const total = categories.reduce(
    (sum, category) => sum + (!category.extraCredit && Number.isFinite(category.weight) ? category.weight : 0),
    Number.isFinite(finalExamWeight) ? finalExamWeight : 0,
  );
  if (!isCompleteTotal(total)) {
    problems.push(`Weights add up to ${Math.round(total * 100) / 100}%. They need to total 100%.`);
  }
  const unmapped = unmappedAssignmentIds(
    assignments,
    form.assignmentMappings,
    categories.map((category) => category.name),
  ).length;
  if (unmapped > 0) {
    problems.push(mappingSummary(assignments.length, unmapped));
  }
  if (
    Object.values(form.cutoffs).some((value) => {
      const cutoff = numberValue(value);
      return !Number.isFinite(cutoff) || cutoff < 0 || cutoff > 100;
    })
  ) {
    problems.push("Enter grade cutoffs from 0 to 100.");
  }
  const credits = form.credits.trim() === "" ? null : numberValue(form.credits);
  if (credits !== null && (!Number.isFinite(credits) || credits < 0)) {
    problems.push("Credits must be zero or greater.");
  }
  return problems;
}

// Which class details a read filled in, so the form can point them out for checking.
export function detailsFilledByRead(before: FormState, after: FormState): ReadDetailField[] {
  return READ_DETAIL_FIELDS.filter((field) => before[field] !== after[field]);
}

export type SyllabusReadExtras = {
  unsupportedRules: string[];
  latePolicy: string | null;
  officeHours: string | null;
  contacts: SyllabusSuggestions["contacts"];
};

// The form changes plus everything else the last read found. Late policy, office hours, and
// contacts also land in the form's class details (when empty), where the student can edit
// them; unsupported rules stay review-only. Nothing is saved until the student confirms.
// Returns null when the read is for a course that is no longer selected, so a late reply
// cannot populate another class's form.
export function applySyllabusRead(
  courseId: string,
  selectedCourseId: string,
  form: FormState,
  suggestions: SyllabusSuggestions,
  canvasGroups: CanvasGroup[] = [],
  canvasAssignments: CanvasAssignment[] = []
): { form: FormState; extras: SyllabusReadExtras | null; canvasKept: boolean } | null {
  if (courseId !== selectedCourseId) {
    return null;
  }
  const { form: nextForm, canvasKept } = applySyllabusSuggestionsWithOutcome(
    form,
    suggestions,
    canvasGroups,
    canvasAssignments
  );
  const extras: SyllabusReadExtras = {
    unsupportedRules: suggestions.unsupportedRules,
    latePolicy: suggestions.latePolicy,
    officeHours: suggestions.officeHours,
    contacts: suggestions.contacts,
  };
  const hasExtras =
    extras.unsupportedRules.length > 0 ||
    extras.latePolicy !== null ||
    extras.officeHours !== null ||
    extras.contacts.length > 0;
  return { form: nextForm, extras: hasExtras ? extras : null, canvasKept };
}

function gradingNotesOf(course: GradeSetupCourse): { gradingNotes?: string } {
  const notes = course.gradeSetup?.classDetails.gradingNotes;
  return typeof notes === "string" && notes.trim() !== "" ? { gradingNotes: notes } : {};
}

export function WeightsSetup({
  initialCourses,
  initialCourseId,
  returnToOnboarding = false,
}: { initialCourses?: GradeSetupCourse[]; initialCourseId?: string; returnToOnboarding?: boolean } = {}) {
  const [courses, setCourses] = useState<GradeSetupCourse[]>(initialCourses ?? []);
  const [selectedCourseId, setSelectedCourseId] = useState(
    () => pickCourse(initialCourses ?? [], initialCourseId)?.id ?? "",
  );
  const [state, setState] = useState<"loading" | "ready" | "error">(
    initialCourses ? "ready" : "loading",
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>(() => {
    const first = pickCourse(initialCourses ?? [], initialCourseId);
    return first ? formForCourse(first) : blankForm();
  });
  const [manualMode, setManualMode] = useState(false);
  // A confirmed class opens as a read-only summary; Edit opens the form on its saved setup.
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: "success" | "error"; text: string } | null>(null);
  // The notification offer: only after a class is confirmed for the first time.
  const [offerNotifications, setOfferNotifications] = useState(false);

  const selectedCourse = courses.find((course) => course.id === selectedCourseId) ?? null;
  const hasCanvasWeights = selectedCourse
    ? canvasWeightsAvailable(selectedCourse.assignmentGroups)
    : false;
  const confirmed = Boolean(selectedCourse?.gradeSetup);
  const showForm = Boolean(selectedCourse && (confirmed ? editing : !hasCanvasWeights || manualMode));
  const totalWeight = useMemo(
    () =>
      form.categories.reduce((sum, category) => {
        const weight = numberValue(category.weight);
        return sum + (!category.extraCredit && Number.isFinite(weight) ? weight : 0);
      }, numberValue(form.finalExamWeight) || 0),
    [form.categories, form.finalExamWeight],
  );

  const unmappedIds = useMemo(
    () =>
      new Set(
        selectedCourse
          ? unmappedAssignmentIds(
              selectedCourse.assignments,
              form.assignmentMappings,
              form.categories.map((category) => category.name),
            )
          : [],
      ),
    [selectedCourse, form.assignmentMappings, form.categories],
  );

  useEffect(() => {
    // initialCourses is for rendering the preloaded state in tests, so there is nothing to fetch.
    if (initialCourses) {
      return;
    }
    let cancelled = false;
    getGradeSetupCourses().then((result) => {
      if (cancelled) {
        return;
      }
      if (!result.ok) {
        setLoadError(result.error);
        setState("error");
        return;
      }
      const first = pickCourse(result.data.courses, initialCourseId);
      setCourses(result.data.courses);
      setSelectedCourseId(first?.id ?? "");
      if (first) {
        setForm(formForCourse(first));
      }
      setState("ready");
    });
    return () => {
      cancelled = true;
    };
  }, [initialCourses, initialCourseId]);

  // Kept in an effect rather than during render. A syllabus read's callback fires from an
  // event, after any committed change, so the refs are current even for a long-old request.
  const selectedCourseIdRef = useRef(selectedCourseId);
  const selectedCourseRef = useRef(selectedCourse);
  const formRef = useRef(form);
  useEffect(() => {
    selectedCourseIdRef.current = selectedCourseId;
    selectedCourseRef.current = selectedCourse;
    formRef.current = form;
  }, [selectedCourseId, selectedCourse, form]);
  const [readExtras, setReadExtras] = useState<SyllabusReadExtras | null>(null);
  const [filledByRead, setFilledByRead] = useState<ReadDetailField[]>([]);
  const problems = useMemo(
    () => (selectedCourse ? confirmProblems(form, selectedCourse.assignments) : []),
    [form, selectedCourse],
  );
  const unsupportedCount = readExtras?.unsupportedRules.length ?? 0;

  function updateDetail(field: ReadDetailField | "section" | "credits", value: string) {
    setForm((current) => ({ ...current, [field]: value }));
    // Once the student edits a filled-in detail, it's theirs and no longer needs the hint.
    setFilledByRead((current) => current.filter((item) => item !== field));
  }

  function detailHint(field: ReadDetailField, fallback?: string) {
    return filledByRead.includes(field) ? "Filled in from your syllabus. Check it before you confirm." : fallback;
  }

  function handleSyllabusRead(courseId: string, suggestions: SyllabusSuggestions) {
    // A read for a course the student already left must not touch the new course's form.
    if (courseId !== selectedCourseIdRef.current) {
      return;
    }
    const selectedCourse = selectedCourseRef.current;
    const read = applySyllabusRead(
      courseId,
      selectedCourseIdRef.current,
      formRef.current,
      suggestions,
      selectedCourse?.assignmentGroups ?? [],
      selectedCourse?.assignments.map((assignment) => ({
        id: assignment.id,
        groupName: assignment.assignmentGroup?.name ?? null,
      })) ?? []
    );
    if (read === null) {
      return;
    }
    setManualMode(true);
    setEditing(true);
    setFilledByRead(detailsFilledByRead(formRef.current, read.form));
    setForm(read.form);
    setReadExtras(read.extras);
    setMessage({ tone: "success", text: syllabusReadMessage(read.canvasKept) });
  }

  function updateCategory(index: number, field: "name" | "weight", value: string) {
    setForm((current) => {
      const categories = current.categories.map((category, categoryIndex) =>
        categoryIndex === index ? { ...category, [field]: value } : category,
      );
      let assignmentMappings = current.assignmentMappings;
      if (field === "name") {
        const previousName = current.categories[index].name;
        assignmentMappings = Object.fromEntries(
          Object.entries(current.assignmentMappings).map(([assignmentId, categoryName]) => [
            assignmentId,
            categoryName === previousName ? value : categoryName,
          ]),
        );
      }
      return { ...current, categories, assignmentMappings };
    });
    setMessage(null);
  }

  function updateMapping(assignmentId: string, category: string) {
    setForm((current) => ({
      ...current,
      assignmentMappings: { ...current.assignmentMappings, [assignmentId]: category },
    }));
    setMessage(null);
  }

  function buildPayload(): GradeSetupPayload | null {
    if (!selectedCourse) {
      return null;
    }
    // The button is already off while there are problems; this guards a submit from Enter.
    const problems = confirmProblems(form, selectedCourse.assignments);
    if (problems.length > 0) {
      setMessage({ tone: "error", text: problems[0] });
      return null;
    }
    const categories = form.categories.map((category) =>
      category.extraCredit === true
        ? { name: category.name.trim(), weight: numberValue(category.weight), extraCredit: true as const }
        : { name: category.name.trim(), weight: numberValue(category.weight) },
    );
    const finalExamWeight = numberValue(form.finalExamWeight);
    const assignmentMappings = selectedCourse.assignments.map((assignment) => ({
      assignmentId: assignment.id,
      category: (form.assignmentMappings[assignment.id] ?? "").trim(),
    }));
    const cutoffs = Object.fromEntries(
      Object.entries(form.cutoffs).map(([label, value]) => [label, numberValue(value)]),
    );
    const credits = form.credits.trim() === "" ? null : numberValue(form.credits);
    return {
      categories,
      assignmentMappings,
      finalExamWeight,
      cutoffs,
      classDetails: {
        instructor: form.instructor.trim(),
        section: form.section.trim(),
        credits,
        // Saved under the keys GET /api/courses/[courseId] reads, as plain strings or null.
        officeHours: detailValue(form.officeHours),
        latePolicy: detailValue(form.latePolicy),
        contacts: detailValue(form.contacts),
        // Only a current assignment counts; one removed from Canvas since is saved as none.
        finalExamAssignmentId: selectedCourse.assignments.some(
          (assignment) => assignment.id === form.finalExamAssignmentId,
        )
          ? form.finalExamAssignmentId
          : null,
        // The form has no notes editor either, so keep the syllabus's grading
        // notes; the save replaces classDetails as a whole.
        ...gradingNotesOf(selectedCourse),
      },
      // The form has no rule editor, so keep the rules already saved for this course.
      unsupportedRules: selectedCourse.gradeSetup?.unsupportedRules ?? [],
    };
  }

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const payload = buildPayload();
    if (!payload || !selectedCourse) {
      return;
    }
    setSaving(true);
    setMessage(null);
    const wasConfirmed = Boolean(selectedCourse.gradeSetup);
    const result = await saveGradeSetup(selectedCourse.id, payload);
    setSaving(false);
    if (!result.ok) {
      setMessage({ tone: "error", text: result.error });
      return;
    }
    logEvent("setup_confirmed");
    const savedCourse = {
      ...selectedCourse,
      // A student save takes ownership, so sync stops managing this setup.
      gradeSetup: { ...payload, confirmedAt: result.data.confirmedAt, source: "student" as const },
    };
    setCourses((current) => current.map((course) => (course.id === savedCourse.id ? savedCourse : course)));
    setEditing(false);
    setFilledByRead([]);
    setMessage({
      tone: "success",
      text: wasConfirmed ? "Your changes are saved." : "Your grade setup is confirmed and saved.",
    });
    if (!wasConfirmed) {
      void maybeOfferNotifications();
    }
  }

  async function maybeOfferNotifications() {
    const permission = browserPermission();
    if (!shouldOfferNotifications({ firstConfirm: true, permission, alreadySubscribed: false, dismissed: readPromptDismissed() })) {
      return;
    }
    const alreadySubscribed = (await findBrowserSubscription()) !== null;
    setOfferNotifications(!alreadySubscribed);
  }

  function startEditing() {
    if (selectedCourse) {
      setForm(formForCourse(selectedCourse));
    }
    setMessage(null);
    setEditing(true);
  }

  // Throws away every unsaved change, including a syllabus read, and shows the saved setup again.
  function cancelEditing() {
    if (selectedCourse) {
      setForm(formForCourse(selectedCourse));
    }
    setEditing(false);
    setMessage(null);
    setReadExtras(null);
    setFilledByRead([]);
  }

  return (
    <>
      <PageHeader
        eyebrow="Grade weights"
        title="Weights"
        description="Set up each class using its syllabus, Canvas weights, or your own categories."
        actions={
          returnToOnboarding ? (
            <ButtonLink href="/onboarding" variant="secondary">Back to setup</ButtonLink>
          ) : undefined
        }
      />

      {state === "loading" ? <p className={styles.status} role="status">Loading your classes…</p> : null}
      {state === "error" ? <Notice tone="error">{loadError}</Notice> : null}
      {state === "ready" && courses.length === 0 ? (
        <div className={styles.emptyState}>
          <h2 className={styles.emptyTitle}>No current classes yet</h2>
          <p className={styles.emptyDescription}>Import your current Canvas classes to set up their grade weights.</p>
        </div>
      ) : null}

      {courses.length > 0 ? (
        <section className={styles.setup} aria-label="Course grade setup">
          <div className={styles.coursePicker}>
            <label className={styles.label} htmlFor="weight-course">Class</label>
            <select
              className={styles.select}
              id="weight-course"
              value={selectedCourseId}
              onChange={(event) => {
                const courseId = event.target.value;
                const course = courses.find((item) => item.id === courseId);
                setSelectedCourseId(courseId);
                if (course) {
                  setForm(formForCourse(course));
                }
                setManualMode(false);
                setEditing(false);
                setMessage(null);
                setReadExtras(null);
                setFilledByRead([]);
              }}
            >
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.name}{course.courseCode ? ` (${course.courseCode})` : ""}
                </option>
              ))}
            </select>
          </div>

          {selectedCourse ? (
            <SyllabusUpload key={selectedCourse.id} course={selectedCourse} onRead={handleSyllabusRead} />
          ) : null}

          {selectedCourse && hasCanvasWeights && !selectedCourse.gradeSetup && !manualMode ? (
            <div className={styles.canvasWeights}>
              <h2 className={styles.sectionTitle}>Canvas category weights</h2>
              <ul className={styles.weightList}>
                {selectedCourse.assignmentGroups.map((group) => (
                  <li key={group.name}><span>{group.name}</span><span>{group.groupWeight}%</span></li>
                ))}
              </ul>
              <Button onClick={() => setManualMode(true)}>Enter weights manually</Button>
            </div>
          ) : null}

          {offerNotifications ? <NotificationOffer onClose={() => setOfferNotifications(false)} /> : null}

          {selectedCourse?.gradeSetup && !editing ? (
            <ConfirmedSummary course={selectedCourse} message={message} onEdit={startEditing} />
          ) : null}

          {showForm && selectedCourse ? (
            <form className={styles.form} onSubmit={handleSubmit}>
              {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
              <div className={styles.formHeading}>
                <h2 className={styles.sectionTitle}>
                  {selectedCourse.gradeSetup ? "Edit confirmed setup" : "Set up weights manually"}
                </h2>
                <p className={styles.description}>
                  Add every assignment to a category. Category weights and the final exam must total 100%. Mark a category as
                  extra credit to add it on top of the 100, for example 5% for bonus activities.
                </p>
              </div>

              <fieldset className={styles.fieldset}>
                <legend className={styles.legend}>Categories</legend>
                {form.categories.map((category, index) => (
                  <div className={styles.categoryRow} key={`category-${index}`}>
                    <Input
                      label={`Category ${index + 1}`}
                      value={category.name}
                      onChange={(event) => updateCategory(index, "name", event.target.value)}
                      required
                    />
                    <Input
                      label="Weight (%)"
                      type="number"
                      min="0"
                      max="100"
                      step="any"
                      value={category.weight}
                      onChange={(event) => updateCategory(index, "weight", event.target.value)}
                      required
                    />
                    <label className={styles.extraCreditToggle}>
                      <input
                        type="checkbox"
                        checked={category.extraCredit === true}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setForm((current) => ({
                            ...current,
                            categories: current.categories.map((item, itemIndex) =>
                              itemIndex === index ? { ...item, extraCredit: checked } : item,
                            ),
                          }));
                          setMessage(null);
                        }}
                      />
                      Extra credit
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      aria-label={`Remove ${category.name || `category ${index + 1}`}`}
                      disabled={form.categories.length === 1}
                      onClick={() => {
                        const removedName = category.name;
                        setForm((current) => ({
                          ...current,
                          categories: current.categories.filter((_, categoryIndex) => categoryIndex !== index),
                          assignmentMappings: Object.fromEntries(
                            Object.entries(current.assignmentMappings).map(([assignmentId, categoryName]) => [
                              assignmentId,
                              categoryName === removedName ? "" : categoryName,
                            ]),
                          ),
                        }));
                      }}
                    >
                      Remove
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() =>
                    setForm((current) => ({
                      ...current,
                      categories: [...current.categories, { name: "", weight: "0" }],
                    }))
                  }
                >
                  Add category
                </Button>
              </fieldset>

              <Input
                label="Final exam weight (%)"
                type="number"
                min="0"
                max="100"
                step="any"
                value={form.finalExamWeight}
                onChange={(event) => setForm((current) => ({ ...current, finalExamWeight: event.target.value }))}
                required
              />
              <div className={styles.coursePicker}>
                <label className={styles.label} htmlFor="final-exam-assignment">Final exam</label>
                <select
                  className={styles.select}
                  id="final-exam-assignment"
                  value={
                    selectedCourse.assignments.some((assignment) => assignment.id === form.finalExamAssignmentId)
                      ? form.finalExamAssignmentId
                      : ""
                  }
                  onChange={(event) =>
                    setForm((current) => ({ ...current, finalExamAssignmentId: event.target.value }))
                  }
                  aria-describedby="final-exam-assignment-hint"
                >
                  <option value="">Not on Canvas, or no final exam</option>
                  {selectedCourse.assignments.map((assignment) => (
                    <option key={assignment.id} value={assignment.id}>{assignment.title}</option>
                  ))}
                </select>
                <p className={styles.description} id="final-exam-assignment-hint">
                  Pick the Canvas assignment that is your final so Priority can show the score you
                  need on it. If your final is only in the syllabus, keep it as a category above and
                  leave this as Not on Canvas.
                </p>
              </div>
              <p className={isCompleteTotal(totalWeight) ? styles.totalValid : styles.totalInvalid} role="status">
                {weightTotalMessage(totalWeight)}
              </p>

              <fieldset className={styles.fieldset}>
                <legend className={styles.legend}>Assignment categories</legend>
                {selectedCourse.assignments.length === 0 ? (
                  <p className={styles.description}>No imported assignments yet. You can confirm categories now and map assignments after syncing Canvas.</p>
                ) : (
                  <>
                    <p
                      className={unmappedIds.size > 0 ? styles.mappingSummaryWarn : styles.mappingSummaryDone}
                      role="status"
                    >
                      {mappingSummary(selectedCourse.assignments.length, unmappedIds.size)}
                    </p>
                    {selectedCourse.assignments.map((assignment) => {
                      const unmapped = unmappedIds.has(assignment.id);
                      const noteId = `assignment-${assignment.id}-note`;
                      return (
                        <div
                          className={unmapped ? `${styles.mappingRow} ${styles.unmapped}` : styles.mappingRow}
                          key={assignment.id}
                        >
                          <div className={styles.mappingText}>
                            <label className={styles.label} htmlFor={`assignment-${assignment.id}`}>{assignment.title}</label>
                            {unmapped ? (
                              <span id={noteId} className={styles.needsCategory}>Needs a category</span>
                            ) : null}
                          </div>
                          <select
                            className={unmapped ? `${styles.select} ${styles.selectUnmapped}` : styles.select}
                            id={`assignment-${assignment.id}`}
                            value={form.assignmentMappings[assignment.id] ?? ""}
                            onChange={(event) => updateMapping(assignment.id, event.target.value)}
                            aria-invalid={unmapped ? true : undefined}
                            aria-describedby={unmapped ? noteId : undefined}
                            required
                          >
                            <option value="">Choose a category</option>
                            {form.categories.filter((item) => item.name.trim()).map((item, index) => (
                              <option key={`${item.name}-${index}`} value={item.name}>{item.name}</option>
                            ))}
                          </select>
                        </div>
                      );
                    })}
                  </>
                )}
              </fieldset>

              <fieldset className={styles.fieldset}>
                <legend className={styles.legend}>Grade cutoffs (%)</legend>
                <div className={styles.cutoffGrid}>
                  {Object.entries(form.cutoffs).map(([label, cutoff]) => (
                    <Input
                      key={label}
                      label={label}
                      type="number"
                      min="0"
                      max="100"
                      step="any"
                      value={cutoff}
                      onChange={(event) =>
                        setForm((current) => ({
                          ...current,
                          cutoffs: { ...current.cutoffs, [label]: event.target.value },
                        }))
                      }
                      required
                    />
                  ))}
                </div>
              </fieldset>

              <fieldset className={styles.fieldset}>
                <legend className={styles.legend}>Class details</legend>
                <div className={styles.detailGrid}>
                  <Input
                    label="Instructor"
                    value={form.instructor}
                    onChange={(event) => updateDetail("instructor", event.target.value)}
                    hint={detailHint("instructor")}
                  />
                  <Input
                    label="Section"
                    value={form.section}
                    onChange={(event) => updateDetail("section", event.target.value)}
                  />
                  <Input
                    label="Credits"
                    type="number"
                    min="0"
                    step="any"
                    value={form.credits}
                    onChange={(event) => updateDetail("credits", event.target.value)}
                  />
                </div>
                <Input
                  label="Office hours"
                  value={form.officeHours}
                  onChange={(event) => updateDetail("officeHours", event.target.value)}
                  hint={detailHint("officeHours")}
                />
                <TextArea
                  label="Late policy"
                  value={form.latePolicy}
                  onChange={(event) => updateDetail("latePolicy", event.target.value)}
                  hint={detailHint("latePolicy")}
                />
                <TextArea
                  label="Contacts"
                  value={form.contacts}
                  onChange={(event) => updateDetail("contacts", event.target.value)}
                  hint={detailHint("contacts", "Name, role, and email. Separate people with semicolons.")}
                />
              </fieldset>

              {unsupportedCount > 0 ? (
                <Notice tone="warning">
                  This syllabus has {unsupportedCount === 1 ? "a grading rule" : `${unsupportedCount} grading rules`}{" "}
                  Priority can&apos;t calculate, listed under &quot;What the syllabus also said&quot; below. You can still
                  confirm, but Priority can&apos;t calculate this class&apos;s grade while the rule is saved.
                </Notice>
              ) : null}

              {problems.length > 0 ? (
                <div className={styles.confirmProblems} id="confirm-problems" role="status">
                  <p className={styles.confirmProblemsTitle}>
                    {confirmed ? "Before you can save:" : "Before you can confirm:"}
                  </p>
                  <ul>
                    {problems.map((problem) => (
                      <li key={problem}>{problem}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {selectedCourse.gradeSetup?.source === "canvas" ? (
                <p className={styles.description}>
                  Saving makes this your own setup. Canvas changes won&apos;t update it after that.
                </p>
              ) : selectedCourse.gradeSetup?.source === "syllabus" ? (
                <p className={styles.description}>
                  Saving makes this your own setup. A new syllabus on Canvas won&apos;t update it after that.
                </p>
              ) : null}
              <div className={styles.actions}>
                <Button
                  type="submit"
                  loading={saving}
                  disabled={problems.length > 0}
                  aria-describedby={problems.length > 0 ? "confirm-problems" : undefined}
                >
                  {saving ? "Saving setup…" : confirmed ? "Save changes" : "Confirm and save"}
                </Button>
                {confirmed ? (
                  <Button type="button" variant="ghost" onClick={cancelEditing} disabled={saving}>
                    Cancel
                  </Button>
                ) : null}
                {manualMode && hasCanvasWeights && !selectedCourse.gradeSetup ? (
                  <Button type="button" variant="ghost" onClick={() => setManualMode(false)}>
                    Use Canvas weights
                  </Button>
                ) : null}
              </div>
            </form>
          ) : null}

          {readExtras && readExtras.unsupportedRules.length > 0 ? (
            <section className={styles.canvasWeights} aria-label="What the syllabus also said">
              <h2 className={styles.sectionTitle}>What the syllabus also said</h2>
              <Notice tone="warning">
                The syllabus has grading rules Priority cannot calculate automatically. Account for these
                yourself when you check your grades:
              </Notice>
              <ul className={styles.weightList}>
                {readExtras.unsupportedRules.map((rule, index) => (
                  // The AI can repeat a rule, so the text alone isn't a unique key.
                  <li key={`${index}-${rule}`}>{rule}</li>
                ))}
              </ul>
            </section>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

function ConfirmedSummary({
  course,
  message,
  onEdit,
}: {
  course: GradeSetupCourse;
  message: { tone: "success" | "error"; text: string } | null;
  onEdit: () => void;
}) {
  const saved = course.gradeSetup;
  if (!saved) {
    return null;
  }
  const missing = assignmentsMissingFromSetup(course);
  const confirmedOn = new Date(saved.confirmedAt);
  const fromCanvas = saved.source === "canvas";
  const fromSyllabus = saved.source === "syllabus";
  // Rules a syllabus read couldn't turn into math, kept when sync applied it.
  const notes = saved.classDetails.gradingNotes;
  const gradingNotes = typeof notes === "string" ? notes.split("\n").filter((rule) => rule.trim() !== "") : [];
  const cutoffs = Object.entries(saved.cutoffs)
    .sort(([, a], [, b]) => b - a)
    .map(([label, value]) => `${label} ${value}`)
    .join(" · ");
  return (
    <section className={styles.canvasWeights} aria-labelledby="confirmed-setup">
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      <div className={styles.formHeading}>
        <div className={styles.headingRow}>
          <h2 className={styles.sectionTitle} id="confirmed-setup">
            Confirmed setup
          </h2>
          {fromCanvas ? (
            <span className={styles.sourceTag}>From Canvas, edit anytime</span>
          ) : fromSyllabus ? (
            <span className={styles.sourceTag}>From your syllabus, check it</span>
          ) : null}
        </div>
        <p className={styles.description}>
          {fromSyllabus
            ? Number.isNaN(confirmedOn.getTime())
              ? "Read from the syllabus your professor posted on Canvas. Your grade for this class uses these weights, so check they match."
              : `Read from your Canvas syllabus ${confirmedDateFormatter.format(confirmedOn)}. Your grade for this class uses these weights, so check they match.`
            : fromCanvas
            ? Number.isNaN(confirmedOn.getTime())
              ? "Your professor's Canvas weights. Your grade for this class uses them."
              : `Imported from Canvas ${confirmedDateFormatter.format(confirmedOn)}. Your grade for this class uses them.`
            : Number.isNaN(confirmedOn.getTime())
              ? "Your grade for this class uses these weights."
              : `Confirmed ${confirmedDateFormatter.format(confirmedOn)}. Your grade for this class uses these weights.`}
        </p>
      </div>
      <ul className={styles.weightList} aria-label="Confirmed weights">
        {saved.categories.map((category) => (
          <li key={category.name}>
            <span>{category.name}</span>
            <span>{category.extraCredit === true ? `+${category.weight}% extra credit` : `${category.weight}%`}</span>
          </li>
        ))}
        {saved.finalExamWeight > 0 ? (
          <li>
            <span>Final exam</span>
            <span>{saved.finalExamWeight}%</span>
          </li>
        ) : null}
      </ul>
      {cutoffs ? <p className={styles.description}>Cutoffs: {cutoffs}</p> : null}
      {gradingNotes.length > 0 ? (
        <section aria-label="What the syllabus also said">
          <Notice tone="warning">
            The syllabus has grading rules Priority cannot calculate automatically. Account for these
            yourself when you check your grades:
          </Notice>
          <ul className={styles.weightList}>
            {gradingNotes.map((rule, index) => (
              <li key={`${index}-${rule}`}>{rule}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {missing > 0 && fromSyllabus ? (
        <Notice tone="warning">
          {missing === 1 ? "1 assignment doesn’t" : `${missing} assignments don’t`} match anything in the syllabus, so{" "}
          {missing === 1 ? "it doesn’t" : "they don’t"} count toward your grade. Edit the setup if{" "}
          {missing === 1 ? "it belongs" : "they belong"} in a category.
        </Notice>
      ) : missing > 0 ? (
        <Notice tone="warning">
          {missing === 1 ? "1 assignment was" : `${missing} assignments were`} added since you confirmed and{" "}
          {missing === 1 ? "isn’t" : "aren’t"} in a category yet. Edit the setup to add{" "}
          {missing === 1 ? "it" : "them"}.
        </Notice>
      ) : null}
      <div className={styles.actions}>
        <Button onClick={onEdit}>Edit setup</Button>
      </div>
    </section>
  );
}
