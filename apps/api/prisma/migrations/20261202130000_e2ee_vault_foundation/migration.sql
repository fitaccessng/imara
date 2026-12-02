CREATE TYPE "VaultStatus" AS ENUM ('DISABLED', 'MIGRATING', 'COMPLETE');
CREATE TYPE "VaultMigrationUploadStatus" AS ENUM ('OPEN', 'FINALIZING', 'READY', 'EXPIRED');

ALTER TABLE "Folder"
    ADD COLUMN "encryptedName" TEXT,
    ADD COLUMN "encryptionNonce" VARCHAR(128),
    ADD COLUMN "vaultMetadataVersion" INTEGER;

ALTER TABLE "StoredFile"
    ADD COLUMN "encryptedMetadata" TEXT,
    ADD COLUMN "encryptionNonce" VARCHAR(128),
    ADD COLUMN "encryptedFileKeyEnvelope" TEXT,
    ADD COLUMN "vaultMetadataVersion" INTEGER,
    ADD COLUMN "encrypted" BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE "PublicFileShare"
    ADD COLUMN "encryptedKeyEnvelope" TEXT;

ALTER TABLE "FileRequest"
    ADD COLUMN "encryptedTitle" TEXT,
    ADD COLUMN "encryptedMessage" TEXT,
    ADD COLUMN "encryptedFolderName" TEXT,
    ADD COLUMN "encryptedUploadPublicKey" TEXT;

CREATE TABLE "VaultAccount" (
    "userId" UUID NOT NULL,
    "status" "VaultStatus" NOT NULL DEFAULT 'DISABLED',
    "publicKey" TEXT,
    "keyAlgorithm" VARCHAR(64),
    "keyVersion" INTEGER NOT NULL DEFAULT 1,
    "migrationStartedAt" TIMESTAMP(3),
    "migrationCompletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "VaultAccount_pkey" PRIMARY KEY ("userId")
);

CREATE TABLE "VaultMigrationUpload" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "userId" UUID NOT NULL,
    "fileId" UUID,
    "folderId" UUID,
    "storedFileId" UUID,
    "migration" BOOLEAN NOT NULL DEFAULT TRUE,
    "sourceUpdatedAt" TIMESTAMP(3),
    "expectedSizeBytes" BIGINT NOT NULL,
    "actualSizeBytes" BIGINT NOT NULL DEFAULT 0,
    "partSizeBytes" INTEGER NOT NULL,
    "objectKey" VARCHAR(512) NOT NULL,
    "previousObjectKey" VARCHAR(512),
    "encryptedMetadata" TEXT NOT NULL,
    "encryptionNonce" VARCHAR(128) NOT NULL,
    "encryptedFileKeyEnvelope" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL,
    "status" "VaultMigrationUploadStatus" NOT NULL DEFAULT 'OPEN',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "VaultMigrationUpload_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "VaultMigrationPart" (
    "uploadId" UUID NOT NULL,
    "partNumber" INTEGER NOT NULL,
    "objectKey" VARCHAR(512) NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "contentHash" CHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VaultMigrationPart_pkey" PRIMARY KEY ("uploadId", "partNumber")
);

CREATE TABLE "VaultEncryptedFolder" (
    "folderId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "encryptedName" TEXT NOT NULL,
    "encryptionNonce" VARCHAR(128) NOT NULL,
    "keyVersion" INTEGER NOT NULL,
    "sourceUpdatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "VaultEncryptedFolder_pkey" PRIMARY KEY ("folderId")
);

CREATE TABLE "VaultCleanupArtifact" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "userId" UUID NOT NULL,
    "objectKey" VARCHAR(512) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "VaultCleanupArtifact_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "VaultMigrationUpload_objectKey_key"
    ON "VaultMigrationUpload"("objectKey");
CREATE UNIQUE INDEX "VaultMigrationUpload_userId_fileId_key"
    ON "VaultMigrationUpload"("userId", "fileId");
CREATE UNIQUE INDEX "VaultMigrationUpload_storedFileId_key"
    ON "VaultMigrationUpload"("storedFileId");
CREATE INDEX "VaultMigrationUpload_userId_status_expiresAt_idx"
    ON "VaultMigrationUpload"("userId", "status", "expiresAt");
CREATE UNIQUE INDEX "VaultMigrationPart_objectKey_key"
    ON "VaultMigrationPart"("objectKey");
CREATE INDEX "VaultMigrationPart_uploadId_createdAt_idx"
    ON "VaultMigrationPart"("uploadId", "createdAt");
CREATE INDEX "VaultEncryptedFolder_userId_updatedAt_idx"
    ON "VaultEncryptedFolder"("userId", "updatedAt");
CREATE INDEX "VaultAccount_status_updatedAt_idx"
    ON "VaultAccount"("status", "updatedAt");
CREATE UNIQUE INDEX "VaultCleanupArtifact_objectKey_key"
    ON "VaultCleanupArtifact"("objectKey");
CREATE INDEX "VaultCleanupArtifact_userId_createdAt_idx"
    ON "VaultCleanupArtifact"("userId", "createdAt");

ALTER TABLE "VaultAccount"
    ADD CONSTRAINT "VaultAccount_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VaultMigrationUpload"
    ADD CONSTRAINT "VaultMigrationUpload_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "VaultMigrationUpload_fileId_fkey"
    FOREIGN KEY ("fileId") REFERENCES "StoredFile"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "VaultMigrationUpload_storedFileId_fkey"
    FOREIGN KEY ("storedFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE,
    ADD CONSTRAINT "VaultMigrationUpload_folderId_fkey"
    FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "VaultMigrationPart"
    ADD CONSTRAINT "VaultMigrationPart_uploadId_fkey"
    FOREIGN KEY ("uploadId") REFERENCES "VaultMigrationUpload"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VaultEncryptedFolder"
    ADD CONSTRAINT "VaultEncryptedFolder_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    ADD CONSTRAINT "VaultEncryptedFolder_folderId_fkey"
    FOREIGN KEY ("folderId") REFERENCES "Folder"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "VaultCleanupArtifact"
    ADD CONSTRAINT "VaultCleanupArtifact_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
