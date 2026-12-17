DROP TABLE "OnlyOfficeEditorSession";

CREATE TABLE "ZohoOfficeEditorSession" (
    "id" UUID NOT NULL,
    "storedFileId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "workspaceId" UUID,
    "baseObjectKey" VARCHAR(512) NOT NULL,
    "originalName" VARCHAR(255) NOT NULL,
    "mimeType" VARCHAR(255) NOT NULL,
    "canEdit" BOOLEAN NOT NULL DEFAULT true,
    "lastSaveHash" CHAR(64),
    "lastSavedAt" TIMESTAMP(3),
    "lastSaveError" VARCHAR(255),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ZohoOfficeEditorSession_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ZohoOfficeEditorSession_storedFileId_expiresAt_idx"
    ON "ZohoOfficeEditorSession"("storedFileId", "expiresAt");
CREATE INDEX "ZohoOfficeEditorSession_expiresAt_idx"
    ON "ZohoOfficeEditorSession"("expiresAt");

ALTER TABLE "ZohoOfficeEditorSession"
    ADD CONSTRAINT "ZohoOfficeEditorSession_storedFileId_fkey"
    FOREIGN KEY ("storedFileId") REFERENCES "StoredFile"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
