import { NextResponse } from "next/server";
import { getUserFromRequest, unauthorized } from "@/lib/auth";
import { loadCourseGradeContext } from "@/lib/course-grade-context";
import { calculateCourseGradeData, type CourseGradeData } from "@/lib/course-grade-data";

export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ courseId: string }> };

type GradeResponse = {
  course: { id: string; name: string; courseCode: string | null; term: string | null };
} & CourseGradeData;

export async function GET(
  request: Request,
  context: RouteContext,
): Promise<NextResponse<GradeResponse | { error: string }>> {
  const user = await getUserFromRequest(request);
  if (!user) {
    return unauthorized();
  }

  const { courseId } = await context.params;
  const loaded = await loadCourseGradeContext(user.id, courseId);
  if (!loaded) {
    return NextResponse.json({ error: "Current course not found." }, { status: 404 });
  }

  return NextResponse.json({
    course: loaded.course,
    ...calculateCourseGradeData(loaded),
  });
}
