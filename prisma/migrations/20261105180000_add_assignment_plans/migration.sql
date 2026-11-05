-- CreateTable
CREATE TABLE "AssignmentPlan" (
    "userId" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "steps" JSONB NOT NULL,
    "totalMinutes" INTEGER NOT NULL,
    "hoursAvailable" DOUBLE PRECISION,
    "inputHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssignmentPlan_pkey" PRIMARY KEY ("userId","assignmentId")
);

-- AddForeignKey
ALTER TABLE "AssignmentPlan" ADD CONSTRAINT "AssignmentPlan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentPlan" ADD CONSTRAINT "AssignmentPlan_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AssignmentPlan" ENABLE ROW LEVEL SECURITY;
