ALTER TABLE "StoredFile"
ADD COLUMN "scanSourceFileId" UUID;

CREATE INDEX "StoredFile_scanSourceFileId_idx" ON "StoredFile"("scanSourceFileId");

ALTER TABLE "StoredFile"
ADD CONSTRAINT "StoredFile_scanSourceFileId_fkey"
FOREIGN KEY ("scanSourceFileId") REFERENCES "StoredFile"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "StoredFile"
ADD CONSTRAINT "StoredFile_scanSourceFileId_not_self_check"
CHECK ("scanSourceFileId" IS NULL OR "scanSourceFileId" <> "id");
