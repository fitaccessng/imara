CREATE TABLE "StoredFileVersion" (
    "id" UUID NOT NULL,
    "storedFileId" UUID NOT NULL,
    "objectKey" VARCHAR(512) NOT NULL,
    "mimeType" VARCHAR(255) NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "contentHash" CHAR(64),
    "createdByUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StoredFileVersion_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "OnlyOfficeEditorSession" (
    "id" UUID NOT NULL,
    "storedFileId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "workspaceId" UUID,
    "documentKey" VARCHAR(128) NOT NULL,
    "baseObjectKey" VARCHAR(512) NOT NULL,
    "lastCallbackId" CHAR(64),
    "completedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OnlyOfficeEditorSession_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "StoredFileVersion_objectKey_key" ON "StoredFileVersion"("objectKey");
CREATE INDEX "StoredFileVersion_storedFileId_createdAt_idx" ON "StoredFileVersion"("storedFileId", "createdAt");
CREATE UNIQUE INDEX "OnlyOfficeEditorSession_documentKey_key" ON "OnlyOfficeEditorSession"("documentKey");
CREATE INDEX "OnlyOfficeEditorSession_storedFileId_expiresAt_idx" ON "OnlyOfficeEditorSession"("storedFileId", "expiresAt");

ALTER TABLE "StoredFileVersion"
    ADD CONSTRAINT "StoredFileVersion_storedFileId_fkey"
    FOREIGN KEY ("storedFileId") REFERENCES "StoredFile"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OnlyOfficeEditorSession"
    ADD CONSTRAINT "OnlyOfficeEditorSession_storedFileId_fkey"
    FOREIGN KEY ("storedFileId") REFERENCES "StoredFile"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
