import { describe, expect, it } from "vitest";
import { nyDayOf, nyDayShift, nyDayStart } from "./ny-day";

// DST checks: New York sprang forward on 2026-03-08 (02:00 EST → 03:00 EDT)
// and fell back on 2026-11-01 (02:00 EDT → 01:00 EST).
describe("nyDayOf", () => {
  it("reads the New York calendar day across both changeovers", () => {
    // 04:00 UTC is 00:00 EDT on the fall-back day, still the previous day EST.
    expect(nyDayOf(new Date("2026-11-01T04:00:00Z"))).toBe("2026-11-01");
    expect(nyDayOf(new Date("2026-11-01T03:59:59.999Z"))).toBe("2026-10-31");
    // 05:00 UTC is 00:00 EST on the spring-forward day.
    expect(nyDayOf(new Date("2026-03-08T05:00:00Z"))).toBe("2026-03-08");
    expect(nyDayOf(new Date("2026-03-08T04:59:59.999Z"))).toBe("2026-03-07");
  });
});

describe("nyDayStart", () => {
  it("returns New York midnight on an ordinary EST day", () => {
    expect(nyDayStart("2026-12-01").toISOString()).toBe("2026-12-01T05:00:00.000Z");
  });

  it("returns New York midnight on an ordinary EDT day", () => {
    expect(nyDayStart("2026-09-15").toISOString()).toBe("2026-09-15T04:00:00.000Z");
  });

  it("starts the spring-forward day at 00:00 EST", () => {
    expect(nyDayStart("2026-03-08").toISOString()).toBe("2026-03-08T05:00:00.000Z");
  });

  it("starts the fall-back day at 00:00 EDT, the day's first midnight", () => {
    expect(nyDayStart("2026-11-01").toISOString()).toBe("2026-11-01T04:00:00.000Z");
  });

  it("always lands on the day it names, with the previous millisecond outside it", () => {
    for (const day of ["2026-01-15", "2026-03-08", "2026-06-20", "2026-11-01", "2026-12-31"]) {
      const start = nyDayStart(day);
      expect(nyDayOf(start)).toBe(day);
      expect(nyDayOf(new Date(start.getTime() - 1))).not.toBe(day);
    }
  });
});

describe("nyDayShift", () => {
  it("moves by calendar days across both changeovers", () => {
    // A 23-hour day: March 8 in New York is still one calendar day.
    expect(nyDayShift("2026-03-07", 1)).toBe("2026-03-08");
    expect(nyDayShift("2026-03-08", 1)).toBe("2026-03-09");
    // A 25-hour day: November 1 in New York is still one calendar day.
    expect(nyDayShift("2026-10-31", 1)).toBe("2026-11-01");
    expect(nyDayShift("2026-11-01", 1)).toBe("2026-11-02");
    expect(nyDayShift("2026-12-01", 14)).toBe("2026-12-15");
    expect(nyDayShift("2026-02-25", 14)).toBe("2026-03-11");
  });
});
