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

// A syllabus rule that changes how scores combine (dropping or not counting
// some scores, counting only the best few, curving, replacing one score with
// another). Applying weights without it would give a confidently wrong grade,
// so the student confirms by hand. The reader's wording is free text, so this
// works as an allowlist: a rule becomes a note only when it is about a policy
// the weights already handle (attendance, late work, make-ups, extra credit)
// and says nothing about picking or changing scores. Anything else is left for
// the student to review.

// Policy topics a note can be about without changing how scores combine.
const POLICY_TOPIC =
  /\b(attend|absen|tard|late|lateness|deadline|extension|make-?\s?ups?|missed|miss(es|ing)?|extra\s+credit|bonus|participat|integrity|plagiar|cheat|collaborat|regrade|re-grade|accommodat|disabilit|office\s+hours?|incomplete|calculator|electronic|device|phone|laptop|conduct)/i;

// Wording that sounds like score selection but isn't, removed before the check:
// a grade penalty ("drops your grade by 5%", "drops a letter grade"), extra
// credit "on top of" the grade, extra credit "excluded from the weights", and
// the grading scale itself.
const NEUTRAL_PHRASES = [
  /\bdrop(s|ped|ping)?\s+((your|the|their)\s+((final|overall|course)\s+)?grade\s+)?(by\s+|of\s+)?(a|an|one|two|three|four|five|half\s+a|\d+(\.\d+)?)\s*(full\s+)?(%|percent(age)?(\s+(points?|grades?))?|letter(\s+grades?)?|grade\s+steps?)(?![\w-])/gi,
  /\bon\s+top\s+of\b/gi,
  /\b(is|are)\s+(not\s+)?(included\s+in|excluded\s+from|outside(\s+of)?)\s+(the\s+)?((regular|normal|category)\s+)*(weights?|weighting|total|100\s*%?)/gi,
  /\b(grading|grade|letter)\s+scale\b/gi,
];

const SCORE_MATH = [
  /\bdrop/i, // drop, drops, dropped, droppable
  /\b(lowest|worst|smallest|weakest|poorest|highest|best|top|strongest)\b/i,
  /\bdiscard/i,
  /\bcurv(e|ed|es|ing)\b/i,
  /\breplac/i, // replace, replaces, replacement
  /\bsubstitut/i,
  /\b(instead|in\s+place)\s+of\b/i,
  /\bscal(e|ed|es|ing)\b/i,
  /\bexclu/i,
  /\bignor/i,
  /\bomit/i,
  /\bremov/i,
  /\bforgiv/i,
  /\boverrid/i,
  /\bsupersed/i,
  /\bround/i,
  /\bweight(ed|s)?\s+(more|less|double|twice)/i,
  /\b(not|n't|never)\s+(be\s+)?count/i,
  /\bcount(s|ed)?\s+(only|double|twice|for\s+(double|twice))\b/i,
  /\bonly\b[^.]*\bcount/i,
];

function changesTheMath(rule: string): boolean {
  if (!POLICY_TOPIC.test(rule)) {
    return true;
  }
  const rest = NEUTRAL_PHRASES.reduce((text, phrase) => text.replace(phrase, " "), rule);
  return SCORE_MATH.some((pattern) => pattern.test(rest));
}

// Groups Canvas makes on its own, which hold every kind of work.
const GENERIC_GROUPS = new Set(["assignment", "imported assignment"]);

// The category an assignment belongs to, or null when no single category
// fits. Its Canvas group decides first, since that is how the professor filed
// it; otherwise the title must name exactly one category ("Homework 3" in
// Homework). When two categories both fit a title the one with more words
// wins ("Final Exam" over "Exams"); a tie is a guess, so nothing is chosen.
function categoryFor(
  assignment: SyllabusSetupInput["assignments"][number],
  categories: { name: string; key: string; words: string[] }[],
): string | null {
  const titleWords = new Set(words(assignment.title));
  // 1. A title that names a category outright ("Midterm 2", "Project Final
  // Report"). The more specific category wins ("Final Exam" over "Exams").
  const fits = categories.filter(
    (category) => category.words.length > 0 && category.words.every((word) => titleWords.has(word)),
  );
  if (fits.length > 0) {
    const most = Math.max(...fits.map((category) => category.words.length));
    const best = fits.filter((category) => category.words.length === most);
    return best.length === 1 ? best[0].name : null;
  }
  const byGroup = (() => {
    if (assignment.groupName === null) {
      return null;
    }
    const groupKey = nameKey(assignment.groupName);
    const matches = categories.filter((category) => category.key === groupKey);
    return matches.length === 1 ? { name: matches[0].name, generic: GENERIC_GROUPS.has(groupKey) } : null;
  })();
  // 2. A group the professor made and named for a category ("Quizzes").
  if (byGroup && !byGroup.generic) {
    return byGroup.name;
  }
  // 3. A longer category name ("Midterm Exam 1") still fits a title that
  // shares only some of its words ("Midterm 1"), when exactly one category
  // shares the most. A shared number alone ("HW1" and "Midterm Exam 1") is
  // no match; numbers only settle a tie between words ("Midterm 1" is Midterm
  // Exam 1, not Midterm Exam 2).
  const shared = categories.map((category) => {
    const common = category.words.filter((word) => titleWords.has(word));
    const named = common.filter((word) => !/^\d+$/.test(word)).length;
    return named === 0 ? 0 : named * 100 + (common.length - named);
  });
  const top = Math.max(0, ...shared);
  const leaders = categories.filter((_, index) => shared[index] === top);
  if (top > 0 && leaders.length === 1) {
    return leaders[0].name;
  }
  // 4. Canvas's catch-all group, last: it holds exams and projects too, so it
  // only decides for work whose title names nothing ("Paper Discussion 1").
  return byGroup ? byGroup.name : null;
}

// Places each assignment in the syllabus category it fits. An assignment the
// syllabus doesn't account for (an "Absences" tracker, a survey) is left out
// and doesn't count toward the grade; the Weights page lists it so the student
// can place it by hand.
export function mapToCategories(
  categoryNames: string[],
  assignments: SyllabusSetupInput["assignments"],
): { assignmentId: string; category: string }[] {
  const categories = categoryNames.map((name) => ({ name: name.trim(), key: nameKey(name), words: words(name) }));
  const mappings: { assignmentId: string; category: string }[] = [];
  for (const assignment of assignments) {
    const category = categoryFor(assignment, categories);
    if (category !== null) {
      mappings.push({ assignmentId: assignment.id, category });
    }
  }
  return mappings;
}

// A setup the syllabus states completely, ready to save without the student:
// every category has a stated weight, they total 100, no Canvas group drops
// scores, and every assignment worth points lands in one category without
// guessing; an assignment the syllabus doesn't mention is left out. Anything
// less is null and the student confirms by hand as before.
// Rules the grade engine can't apply (an absence penalty, extra credit) don't
// stop it, the same as when the student confirms a read by hand: they are kept
// as gradingNotes for the student to account for.
// Many syllabi list the scale down to D and leave F implied. Without a bottom
// at 0, a grade under the lowest listed cutoff would have no letter at all.
function withFloor(cutoffs: Record<string, number>): Record<string, number> {
  const values = Object.values(cutoffs);
  if (values.length === 0 || values.some((value) => value <= 0) || "F" in cutoffs) {
    return cutoffs;
  }
  return { ...cutoffs, F: 0 };
}

export function buildSyllabusSetup(input: SyllabusSetupInput): GradeSetupPayload | null {
  const { suggestions } = input;
  if (input.groups.some((group) => group.hasDropRules) || suggestions.unsupportedRules.some(changesTheMath)) {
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

  const assignmentMappings = mapToCategories(
    suggestions.categories.map((category) => category.name),
    input.assignments,
  );
  // Nothing on Canvas matching anything in the syllabus means the read and
  // the course don't line up; applying it would grade nothing.
  if (input.assignments.length > 0 && assignmentMappings.length === 0) {
    return null;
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
  if (suggestions.unsupportedRules.length > 0) {
    classDetails.gradingNotes = suggestions.unsupportedRules.join("\n");
  }
  const candidate = {
    categories: suggestions.categories.map((category) =>
      category.extraCredit === true
        ? { name: category.name.trim(), weight: category.weight, extraCredit: true as const }
        : { name: category.name.trim(), weight: category.weight },
    ),
    assignmentMappings,
    finalExamWeight: 0,
    cutoffs: withFloor(suggestions.cutoffs),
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
