CREATE TYPE "PersonalBackupStatus" AS ENUM ('QUEUED', 'RUNNING', 'COMPLETED', 'FAILED');
CREATE TYPE "PersonalBackupItemStatus" AS ENUM ('PENDING', 'COMPLETED', 'FAILED');

CREATE TABLE "PersonalBackupSettings" (
    "userId" UUID NOT NULL,
    "mode" VARCHAR(16) NOT NULL DEFAULT 'manual',
    "frequency" VARCHAR(16) NOT NULL DEFAULT 'weekly',
    "retentionDays" INTEGER NOT NULL DEFAULT 30,
    "includeFileTypes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "includeFolderIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "notificationsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "nextBackupAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PersonalBackupSettings_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE "PersonalBackupSession" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "idempotencyKey" VARCHAR(128),
    "requestHash" CHAR(64),
    "status" "PersonalBackupStatus" NOT NULL DEFAULT 'QUEUED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "fileCount" INTEGER NOT NULL DEFAULT 0,
    "sizeBytes" BIGINT NOT NULL DEFAULT 0,
    "reservedBytes" BIGINT NOT NULL DEFAULT 0,
    "error" TEXT,
    "scheduledFor" TIMESTAMP(3),
    "leaseToken" VARCHAR(36),
    "leaseUntil" TIMESTAMP(3),

    CONSTRAINT "PersonalBackupSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PersonalBackupItem" (
    "id" UUID NOT NULL,
    "backupId" UUID NOT NULL,
    "sourceFileId" UUID NOT NULL,
    "sourceObjectKey" VARCHAR(512) NOT NULL,
    "sourceUpdatedAt" TIMESTAMP(3) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(255) NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "sourceContentHash" CHAR(64),
    "contentHash" CHAR(64),
    "objectKey" VARCHAR(512),
    "status" "PersonalBackupItemStatus" NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PersonalBackupItem_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PersonalBackupRestoreReservation" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "folderKey" VARCHAR(36) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PersonalBackupRestoreReservation_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PersonalBackupSession_userId_scheduledFor_key" ON "PersonalBackupSession"("userId", "scheduledFor");
CREATE UNIQUE INDEX "PersonalBackupSession_userId_idempotencyKey_key" ON "PersonalBackupSession"("userId", "idempotencyKey");
CREATE INDEX "PersonalBackupSession_userId_createdAt_idx" ON "PersonalBackupSession"("userId", "createdAt");
CREATE INDEX "PersonalBackupSession_status_leaseUntil_createdAt_idx" ON "PersonalBackupSession"("status", "leaseUntil", "createdAt");
CREATE UNIQUE INDEX "PersonalBackupItem_objectKey_key" ON "PersonalBackupItem"("objectKey");
CREATE UNIQUE INDEX "PersonalBackupItem_backupId_sourceFileId_key" ON "PersonalBackupItem"("backupId", "sourceFileId");
CREATE INDEX "PersonalBackupItem_backupId_status_idx" ON "PersonalBackupItem"("backupId", "status");
CREATE UNIQUE INDEX "PersonalBackupRestoreReservation_userId_folderKey_name_key" ON "PersonalBackupRestoreReservation"("userId", "folderKey", "name");
CREATE INDEX "PersonalBackupRestoreReservation_userId_expiresAt_idx" ON "PersonalBackupRestoreReservation"("userId", "expiresAt");

ALTER TABLE "PersonalBackupSettings"
    ADD CONSTRAINT "PersonalBackupSettings_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PersonalBackupSession"
    ADD CONSTRAINT "PersonalBackupSession_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PersonalBackupItem"
    ADD CONSTRAINT "PersonalBackupItem_backupId_fkey"
    FOREIGN KEY ("backupId") REFERENCES "PersonalBackupSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PersonalBackupRestoreReservation"
    ADD CONSTRAINT "PersonalBackupRestoreReservation_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
