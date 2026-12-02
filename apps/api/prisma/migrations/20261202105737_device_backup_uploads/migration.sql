CREATE TYPE "DeviceBackupUploadStatus" AS ENUM ('OPEN', 'FINALIZING', 'COMPLETED', 'EXPIRED');

CREATE TABLE "DeviceBackupUploadSession" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "idempotencyKey" VARCHAR(128),
    "originalName" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(255) NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "partSizeBytes" INTEGER NOT NULL,
    "objectKey" VARCHAR(512) NOT NULL,
    "status" "DeviceBackupUploadStatus" NOT NULL DEFAULT 'OPEN',
    "storedFileId" UUID,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "artifactsCleanedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeviceBackupUploadSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DeviceBackupUploadPart" (
    "sessionId" UUID NOT NULL,
    "partNumber" INTEGER NOT NULL,
    "objectKey" VARCHAR(512) NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "contentHash" CHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeviceBackupUploadPart_pkey" PRIMARY KEY ("sessionId", "partNumber")
);

CREATE TABLE "DeviceBackupUploadArtifact" (
    "id" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "objectKey" VARCHAR(512) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeviceBackupUploadArtifact_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeviceBackupUploadSession_objectKey_key"
    ON "DeviceBackupUploadSession"("objectKey");
CREATE UNIQUE INDEX "DeviceBackupUploadSession_storedFileId_key"
    ON "DeviceBackupUploadSession"("storedFileId");
CREATE UNIQUE INDEX "DeviceBackupUploadSession_userId_idempotencyKey_key"
    ON "DeviceBackupUploadSession"("userId", "idempotencyKey");
CREATE INDEX "DeviceBackupUploadSession_status_expiresAt_idx"
    ON "DeviceBackupUploadSession"("status", "expiresAt");
CREATE INDEX "DeviceBackupUploadSession_userId_status_expiresAt_idx"
    ON "DeviceBackupUploadSession"("userId", "status", "expiresAt");
CREATE UNIQUE INDEX "DeviceBackupUploadPart_objectKey_key"
    ON "DeviceBackupUploadPart"("objectKey");
CREATE INDEX "DeviceBackupUploadPart_sessionId_createdAt_idx"
    ON "DeviceBackupUploadPart"("sessionId", "createdAt");
CREATE UNIQUE INDEX "DeviceBackupUploadArtifact_objectKey_key"
    ON "DeviceBackupUploadArtifact"("objectKey");
CREATE INDEX "DeviceBackupUploadArtifact_sessionId_createdAt_idx"
    ON "DeviceBackupUploadArtifact"("sessionId", "createdAt");

ALTER TABLE "DeviceBackupUploadSession"
    ADD CONSTRAINT "DeviceBackupUploadSession_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DeviceBackupUploadSession"
    ADD CONSTRAINT "DeviceBackupUploadSession_storedFileId_fkey"
    FOREIGN KEY ("storedFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DeviceBackupUploadPart"
    ADD CONSTRAINT "DeviceBackupUploadPart_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "DeviceBackupUploadSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DeviceBackupUploadArtifact"
    ADD CONSTRAINT "DeviceBackupUploadArtifact_sessionId_fkey"
    FOREIGN KEY ("sessionId") REFERENCES "DeviceBackupUploadSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
