CREATE TYPE "TaskUrgency" AS ENUM ('LOW', 'NORMAL', 'HIGH');

ALTER TABLE "PersonalTask"
ADD COLUMN "urgency" "TaskUrgency" NOT NULL DEFAULT 'NORMAL';

ALTER TABLE "WorkspaceTask"
ADD COLUMN "urgency" "TaskUrgency" NOT NULL DEFAULT 'NORMAL';

ALTER TABLE "PersonalNote"
ADD COLUMN "isFavorite" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "isPinned" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "isArchived" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "deletedAt" TIMESTAMP(3);

ALTER TABLE "WorkspaceNote"
ADD COLUMN "isFavorite" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "isPinned" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "isArchived" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "deletedAt" TIMESTAMP(3);

CREATE INDEX "PersonalNote_userId_deletedAt_isArchived_updatedAt_idx"
ON "PersonalNote"("userId", "deletedAt", "isArchived", "updatedAt");

CREATE INDEX "WorkspaceNote_workspaceId_deletedAt_isArchived_updatedAt_idx"
ON "WorkspaceNote"("workspaceId", "deletedAt", "isArchived", "updatedAt");
