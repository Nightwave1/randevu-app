-- AlterTable
ALTER TABLE "NotificationJob" ADD COLUMN     "lockedAt" TIMESTAMPTZ(3),
ADD COLUMN     "providerRef" TEXT;
