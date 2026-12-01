import { formatContacts } from "@/lib/class-details";
import { parseGradeSetup, type GradeSetupPayload } from "@/lib/grade-setup";
import type { SyllabusSuggestions } from "@/lib/syllabus-reader";

export type SyllabusSetupInput = {
  suggestions: SyllabusSuggestions;
  // Canvas assignment groups; a drop rule is one the grade engine can't apply.
  groups: { name: string; hasDropRules: boolean }[];
  assignments: { id: string; title: string; pointsPossible: number; groupName: string | null }[];
};

// "Quizzes" and "Quiz 3" should meet, so words are compared in a rough
// singular form.
function stem(word: string): string {
  return word
    .replace(/zzes$/, "z")
    .replace(/(ch|sh|x|ss)es$/, "$1")
    .replace(/ies$/, "y")
    .replace(/s$/, "");
}

// Short forms professors use in assignment titles.
const ALIASES: Record<string, string> = { hw: "homework", hwk: "homework", proj: "project", assn: "assignment" };

// "Quiz5" and "HW2" are a word and a number, the same as "Quiz 5".
function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/([a-z])(\d)/g, "$1 $2")
    .replace(/(\d)([a-z])/g, "$1 $2")
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0)
    .map((word) => stem(ALIASES[word] ?? word));
}

function nameKey(text: string): string {
  return words(text).join(" ");
}

// The category an assignment belongs to, or null when no single category
// fits. Its Canvas group decides first, since that is how the professor filed
// it; otherwise the title must name exactly one category ("Homework 3" in
// Homework). When two categories both fit a title the one with more words
// wins ("Final Exam" over "Exams"); a tie is a guess, so nothing is chosen.
function categoryFor(
  assignment: SyllabusSetupInput["assignments"][number],
  categories: { name: string; key: string; words: string[] }[],
): string | null {
  if (assignment.groupName !== null) {
    const groupKey = nameKey(assignment.groupName);
    const byGroup = categories.filter((category) => category.key === groupKey);
    if (byGroup.length === 1) {
      return byGroup[0].name;
    }
  }
  const titleWords = new Set(words(assignment.title));
  const fits = categories.filter(
    (category) => category.words.length > 0 && category.words.every((word) => titleWords.has(word)),
  );
  if (fits.length === 0) {
    // A longer category name ("Homework Assignments") still fits a title
    // that shares only some of its words ("Homework4"), when exactly one
    // category shares the most.
    const shared = categories.map((category) => category.words.filter((word) => titleWords.has(word)).length);
    const top = Math.max(0, ...shared);
    const leaders = categories.filter((_, index) => shared[index] === top);
    return top > 0 && leaders.length === 1 ? leaders[0].name : null;
  }
  const most = Math.max(...fits.map((category) => category.words.length));
  const best = fits.filter((category) => category.words.length === most);
  return best.length === 1 ? best[0].name : null;
}

// A setup the syllabus states completely, ready to save without the student:
// every category has a stated weight, they total 100, nothing needs a rule the
// grade engine can't apply, and every assignment worth points lands in one
// category without guessing. Anything less is null and the student confirms
// by hand as before.
export function buildSyllabusSetup(input: SyllabusSetupInput): GradeSetupPayload | null {
  const { suggestions } = input;
  if (suggestions.unsupportedRules.length > 0 || input.groups.some((group) => group.hasDropRules)) {
    return null;
  }
  if (suggestions.categories.length === 0 || suggestions.categories.some((category) => category.weight === null)) {
    return null;
  }
  // A final exam weight held outside the categories needs the student to pick
  // which assignment is the final.
  if ((suggestions.finalExamWeight ?? 0) > 0) {
    return null;
  }
  const categories = suggestions.categories.map((category) => ({
    name: category.name.trim(),
    key: nameKey(category.name),
    words: words(category.name),
  }));
  // Two categories that read the same would make every mapping a coin flip.
  if (new Set(categories.map((category) => category.key)).size !== categories.length) {
    return null;
  }

  const assignmentMappings: { assignmentId: string; category: string }[] = [];
  for (const assignment of input.assignments) {
    const category = categoryFor(assignment, categories);
    if (category !== null) {
      assignmentMappings.push({ assignmentId: assignment.id, category });
    } else if (assignment.pointsPossible > 0) {
      return null;
    }
    // An unplaced assignment worth no points changes no grade, so it may stay out.
  }

  const classDetails: Record<string, string | null> = {};
  if (suggestions.officeHours) {
    classDetails.officeHours = suggestions.officeHours;
  }
  if (suggestions.latePolicy) {
    classDetails.latePolicy = suggestions.latePolicy;
  }
  const contacts = formatContacts(suggestions.contacts);
  if (contacts) {
    classDetails.contacts = contacts;
  }
  const candidate = {
    categories: suggestions.categories.map((category) => ({ name: category.name.trim(), weight: category.weight })),
    assignmentMappings,
    finalExamWeight: 0,
    cutoffs: suggestions.cutoffs,
    classDetails,
    unsupportedRules: [],
  };
  // The same check the confirm route makes; cutoffs the syllabus got wrong
  // are dropped rather than costing the whole setup.
  const parsed = parseGradeSetup(candidate);
  if (parsed.ok) {
    return { ...parsed.data, unsupportedRules: [] };
  }
  const withoutCutoffs = parseGradeSetup({ ...candidate, cutoffs: {} });
  return withoutCutoffs.ok ? { ...withoutCutoffs.data, unsupportedRules: [] } : null;
}
