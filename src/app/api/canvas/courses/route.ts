import { NextResponse } from "next/server";
import { getUserFromRequest, unauthorized } from "@/lib/auth";
import { getCanvasStatus } from "@/lib/canvas-credentials";
import { loadCurrentCourseGradeContexts } from "@/lib/course-grade-context";
import { calculateCourseGradeSummary } from "@/lib/course-grade-data";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const user = await getUserFromRequest(request);
  if (!user) {
    return unauthorized();
  }

  const status = await getCanvasStatus(user.id);
  if (!status.connected) {
    return NextResponse.json({ connected: false, courses: [] });
  }

  const courses = await loadCurrentCourseGradeContexts(user.id);
  return NextResponse.json({
    connected: true,
    courses: courses.map(({ course, ...gradeContext }) => ({
      ...course,
      grade: calculateCourseGradeSummary(gradeContext),
    })),
  });
}
