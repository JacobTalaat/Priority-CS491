// The New York calendar day YYYY-MM-DD is the day key everywhere item state is
// read or stored (a skip hides an item for the day it was skipped on), so skip
// and the today list must never disagree on what "today" means.
// en-CA formats Gregorian dates as YYYY-MM-DD.
const NY_DAY_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function nyDayOf(date: Date): string {
  // formatToParts instead of trusting the formatted string's shape, so the
  // day key survives a locale data change reordering the pieces.
  const parts = NY_DAY_FORMATTER.formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes): string => {
    const found = parts.find((entry) => entry.type === type);
    return found ? found.value : "";
  };
  return `${part("year")}-${part("month")}-${part("day")}`;
}

// New York lives on only two offsets, so a day key's midnight is tried under
// both and the first one that reads as that day in New York wins. The EDT
// guess (04:00 UTC) matches exactly when that instant really is 00:00 EDT; on
// a day the zone is on EST it reads as 23:00 of the day before, so it falls
// through to the EST guess. A fall-back day's first instant is 00:00 EDT (the
// hour that repeats is 1 AM, not midnight, so the day has only one midnight),
// and a spring-forward day starts at 00:00 EST, so each changeover is answered
// by the right guess. No arithmetic on the offset is ever done, so neither
// changeover can put the boundary an hour off.
export function nyDayStart(dayKey: string): Date {
  for (const offset of ["-04:00", "-05:00"] as const) {
    const candidate = new Date(`${dayKey}T00:00:00${offset}`);
    if (nyDayOf(candidate) === dayKey) {
      return candidate;
    }
  }
  // Unreachable for a key nyDayOf produced; a plain EST midnight keeps the
  // caller working if the zone rules ever grow a third offset.
  return new Date(`${dayKey}T00:00:00-05:00`);
}

// The day key `days` New York calendar days after another one. The day key is
// read at noon UTC, which is always the same calendar day in New York (7 or 8
// in the morning there), so adding days in UTC's DST-free calendar can never
// drift across a 23- or 25-hour day.
export function nyDayShift(dayKey: string, days: number): string {
  const year = Number(dayKey.slice(0, 4));
  const month = Number(dayKey.slice(5, 7));
  const day = Number(dayKey.slice(8, 10));
  return nyDayOf(new Date(Date.UTC(year, month - 1, day + days, 12)));
}
