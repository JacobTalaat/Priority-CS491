// New York days name the run rows, nightly claims, and alerts, so both the
// daily-sync tick and the alert functions compute them from a shared helper.
const TIME_ZONE = "America/New_York";

export function dayInNewYork(instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}
