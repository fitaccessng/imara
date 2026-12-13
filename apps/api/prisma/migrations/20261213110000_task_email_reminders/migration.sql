CREATE TYPE "TaskEmailReminderStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED', 'CANCELLED');

ALTER TABLE "PersonalTask"
ADD COLUMN "emailReminderEnabled" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "WorkspaceTask"
ADD COLUMN "emailReminderEnabled" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "PersonalTaskEmailReminderDelivery" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "taskId" UUID NOT NULL,
  "scheduledFor" TIMESTAMP(3) NOT NULL,
  "status" "TaskEmailReminderStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" VARCHAR(255),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "sentAt" TIMESTAMP(3),
  CONSTRAINT "PersonalTaskEmailReminderDelivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "PersonalTaskEmailReminderDelivery_taskId_fkey"
    FOREIGN KEY ("taskId") REFERENCES "PersonalTask"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE TABLE "WorkspaceTaskEmailReminderDelivery" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "taskId" UUID NOT NULL,
  "scheduledFor" TIMESTAMP(3) NOT NULL,
  "status" "TaskEmailReminderStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "lastError" VARCHAR(255),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "sentAt" TIMESTAMP(3),
  CONSTRAINT "WorkspaceTaskEmailReminderDelivery_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WorkspaceTaskEmailReminderDelivery_taskId_fkey"
    FOREIGN KEY ("taskId") REFERENCES "WorkspaceTask"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "PersonalTaskEmailReminderDelivery_taskId_scheduledFor_key"
ON "PersonalTaskEmailReminderDelivery"("taskId", "scheduledFor");
CREATE INDEX "PersonalTaskEmailReminderDelivery_status_createdAt_id_idx"
ON "PersonalTaskEmailReminderDelivery"("status", "createdAt", "id");
CREATE INDEX "PersonalTaskEmailReminderDelivery_status_updatedAt_idx"
ON "PersonalTaskEmailReminderDelivery"("status", "updatedAt");

CREATE UNIQUE INDEX "WorkspaceTaskEmailReminderDelivery_taskId_scheduledFor_key"
ON "WorkspaceTaskEmailReminderDelivery"("taskId", "scheduledFor");
CREATE INDEX "WorkspaceTaskEmailReminderDelivery_status_createdAt_id_idx"
ON "WorkspaceTaskEmailReminderDelivery"("status", "createdAt", "id");
CREATE INDEX "WorkspaceTaskEmailReminderDelivery_status_updatedAt_idx"
ON "WorkspaceTaskEmailReminderDelivery"("status", "updatedAt");
