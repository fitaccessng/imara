CREATE TYPE "DeviceBackupPlatform" AS ENUM ('ANDROID', 'IOS');
CREATE TYPE "DeviceBackupAssetStatus" AS ENUM ('PENDING', 'UPLOADING', 'UPLOADED');

CREATE TABLE "DeviceBackupSettings" (
    "userId" UUID NOT NULL,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeviceBackupSettings_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE "DeviceBackupAsset" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "deviceId" VARCHAR(128) NOT NULL,
    "platform" "DeviceBackupPlatform" NOT NULL,
    "sourceAssetId" VARCHAR(255) NOT NULL,
    "originalName" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(255) NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "sha256" CHAR(64) NOT NULL,
    "category" "FileCategory" NOT NULL DEFAULT 'OTHER',
    "metadata" JSONB,
    "status" "DeviceBackupAssetStatus" NOT NULL DEFAULT 'PENDING',
    "progressPercent" INTEGER NOT NULL DEFAULT 0,
    "storedFileId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeviceBackupAsset_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeviceBackupAsset_userId_deviceId_platform_sourceAssetId_key"
    ON "DeviceBackupAsset"("userId", "deviceId", "platform", "sourceAssetId");
CREATE INDEX "DeviceBackupAsset_userId_status_updatedAt_idx"
    ON "DeviceBackupAsset"("userId", "status", "updatedAt");
CREATE INDEX "DeviceBackupAsset_userId_createdAt_idx"
    ON "DeviceBackupAsset"("userId", "createdAt");
CREATE INDEX "DeviceBackupAsset_storedFileId_idx"
    ON "DeviceBackupAsset"("storedFileId");

ALTER TABLE "DeviceBackupSettings"
    ADD CONSTRAINT "DeviceBackupSettings_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DeviceBackupAsset"
    ADD CONSTRAINT "DeviceBackupAsset_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DeviceBackupAsset"
    ADD CONSTRAINT "DeviceBackupAsset_storedFileId_fkey"
    FOREIGN KEY ("storedFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
