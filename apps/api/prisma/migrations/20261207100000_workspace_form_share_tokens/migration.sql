CREATE TABLE "WorkspaceFormShareToken" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "formId" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkspaceFormShareToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WorkspaceFormShareToken_tokenHash_key"
    ON "WorkspaceFormShareToken"("tokenHash");

CREATE INDEX "WorkspaceFormShareToken_workspaceId_formId_idx"
    ON "WorkspaceFormShareToken"("workspaceId", "formId");

ALTER TABLE "WorkspaceFormShareToken"
    ADD CONSTRAINT "WorkspaceFormShareToken_workspaceId_formId_fkey"
    FOREIGN KEY ("workspaceId", "formId")
    REFERENCES "WorkspaceForm"("workspaceId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- Preserve existing active bearer hashes when they are first rotated into the
-- multi-token model. No raw bearer tokens are stored by this migration.
INSERT INTO "WorkspaceFormShareToken" ("id", "workspaceId", "formId", "tokenHash", "createdAt")
SELECT gen_random_uuid(), "workspaceId", "id", "tokenHash", CURRENT_TIMESTAMP
FROM "WorkspaceForm"
WHERE "tokenHash" IS NOT NULL AND "revokedAt" IS NULL AND "publishedAt" IS NOT NULL;
