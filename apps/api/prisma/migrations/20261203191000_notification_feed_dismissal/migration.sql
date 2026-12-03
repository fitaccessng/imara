ALTER TABLE "PlatformAnnouncementDelivery"
ADD COLUMN "dismissedAt" TIMESTAMP(3);

CREATE INDEX "PlatformAnnouncementDelivery_userId_dismissedAt_createdAt_idx"
ON "PlatformAnnouncementDelivery"("userId", "dismissedAt", "createdAt");

ALTER TABLE "Notification"
ADD COLUMN "dismissedAt" TIMESTAMP(3);

CREATE INDEX "Notification_userId_dismissedAt_createdAt_idx"
ON "Notification"("userId", "dismissedAt", "createdAt");
