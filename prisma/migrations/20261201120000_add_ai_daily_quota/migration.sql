-- Per-student daily AI budget (Ask my classes and Plan tonight), counted per
-- America/New_York day so the limit resets at midnight on campus.
CREATE TABLE "AiDailyQuota" (
    "userId" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "feature" TEXT NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AiDailyQuota_pkey" PRIMARY KEY ("userId","day","feature")
);

-- AddForeignKey
ALTER TABLE "AiDailyQuota" ADD CONSTRAINT "AiDailyQuota_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "AiDailyQuota" ENABLE ROW LEVEL SECURITY;
