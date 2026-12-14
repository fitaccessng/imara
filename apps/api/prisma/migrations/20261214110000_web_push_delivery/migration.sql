CREATE TYPE "PlatformAnnouncementPushStatus" AS ENUM ('NOT_REQUESTED', 'PENDING', 'SENDING', 'SENT', 'FAILED');

ALTER TABLE "PlatformAnnouncementDelivery"
ADD COLUMN "pushStatus" "PlatformAnnouncementPushStatus" NOT NULL DEFAULT 'NOT_REQUESTED',
ADD COLUMN "pushAttempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "pushSentAt" TIMESTAMP(3),
ADD COLUMN "pushLastError" VARCHAR(255);

ALTER TABLE "DevicePushToken"
ALTER COLUMN "token" TYPE TEXT;

CREATE INDEX "PlatformAnnouncementDelivery_pushStatus_updatedAt_idx"
ON "PlatformAnnouncementDelivery"("pushStatus", "updatedAt");
CREATE INDEX "PlatformAnnouncementDelivery_pushStatus_createdAt_id_idx"
ON "PlatformAnnouncementDelivery"("pushStatus", "createdAt", "id");
