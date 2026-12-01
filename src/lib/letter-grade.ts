import type { WeightedGradeResult } from "./weighted-grade";

// Grades are floating-point sums, so a comparison to the exact boundary value
// allows the same drift the rest of the grade math does.
export const CUTOFF_TOLERANCE = 1e-9;

// The one cutoff comparison the letter scale uses: an exact boundary counts as
// reached, and so does a hair of floating-point drift below it, so every
// consumer asking "does this percentage reach this cutoff?" asks the same way
// the letter does.
export function cutoffReached(percentage: number, cutoff: number): boolean {
  return cutoff <= percentage + CUTOFF_TOLERANCE;
}

// The letter a calculated grade earns: the label of the highest saved cutoff the
// percentage reaches. An exact cutoff counts as reached. When every cutoff sits
// above the grade, the lowest label only applies if its own cutoff is 0, so a
// scale without an F-at-0 leaves the letter as null. Cutoffs may be stored in any
// order and are sorted here, and non-numeric or non-finite values are ignored.
export function letterGrade(percentage: number, cutoffs: Record<string, number>): string | null {
  if (!Number.isFinite(percentage)) {
    return null;
  }
  const entries = Object.entries(cutoffs).filter(
    (entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]),
  );
  if (entries.length === 0) {
    return null;
  }
  // Equal cutoffs under different labels resolve by label, so the answer never
  // depends on the order the setup happened to store them in.
  entries.sort(([labelA, a], [labelB, b]) => b - a || (labelA < labelB ? -1 : labelA > labelB ? 1 : 0));
  const reached = entries.find(([, cutoff]) => cutoffReached(percentage, cutoff));
  return reached ? reached[0] : null;
}

// Convenience wrapper for a whole grade response: only a calculated grade has a
// letter; insufficient-data and unsupported never do.
export function letterForGrade(grade: WeightedGradeResult, cutoffs: Record<string, number>): string | null {
  return grade.status === "calculated" ? letterGrade(grade.percentage, cutoffs) : null;
}

export type LetterTier = "top" | "good" | "fair" | "low";

// Where a letter sits in the class's own scale, for coloring it. Letters group
// by family (A+, A and A- are one), families rank by their highest cutoff, and
// the top three families are top, good and fair; the rest are low. A family
// with the 0 floor (an F, or the F of a P/F scale) is always low. Null when the
// letter isn't in the scale.
export function letterTier(letter: string | null, cutoffs: Record<string, number>): LetterTier | null {
  if (letter === null || !(letter in cutoffs)) {
    return null;
  }
  const family = (label: string) => label.trim().charAt(0).toUpperCase();
  const best = new Map<string, number>();
  for (const [label, cutoff] of Object.entries(cutoffs)) {
    if (typeof cutoff !== "number" || !Number.isFinite(cutoff)) {
      continue;
    }
    const key = family(label);
    best.set(key, Math.max(best.get(key) ?? -Infinity, cutoff));
  }
  const ranked = [...best.entries()].sort(([, a], [, b]) => b - a).map(([key]) => key);
  const key = family(letter);
  const floor = Object.entries(cutoffs).some(([label, cutoff]) => family(label) === key && cutoff <= 0);
  if (floor && ranked.length > 1) {
    return "low";
  }
  const index = ranked.indexOf(key);
  return index === 0 ? "top" : index === 1 ? "good" : index === 2 ? "fair" : "low";
}
