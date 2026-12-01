-- AlterTable
ALTER TABLE "SyncRun" ADD COLUMN     "alertedAt" TIMESTAMP(3);
ALTER TABLE "SyncRun" ADD COLUMN     "crashAlertedAt" TIMESTAMP(3);
