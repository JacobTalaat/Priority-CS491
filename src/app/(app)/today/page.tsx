import type { Metadata } from "next";
import { FinalsStrip } from "./finals-strip";
import { SpreadSection } from "./spread-panel";
import { TodayList } from "./today-list";

export const metadata: Metadata = { title: "Today" };

export default function TodayPage() {
  return (
    <>
      {/* The finals strip reads above the list; it never blocks it, so a slow
          or failed fetch leaves the Today list exactly as it was. */}
      <FinalsStrip />
      <TodayList />
      <SpreadSection />
    </>
  );
}
