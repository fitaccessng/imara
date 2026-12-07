CREATE TABLE "PersonalDocumentShareToken" (
    "id" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "tokenHash" CHAR(64) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PersonalDocumentShareToken_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "PersonalDocumentShareToken_tokenHash_key"
    ON "PersonalDocumentShareToken"("tokenHash");

CREATE INDEX "PersonalDocumentShareToken_documentId_createdAt_idx"
    ON "PersonalDocumentShareToken"("documentId", "createdAt");

ALTER TABLE "PersonalDocumentShareToken"
    ADD CONSTRAINT "PersonalDocumentShareToken_documentId_fkey"
    FOREIGN KEY ("documentId")
    REFERENCES "PersonalDocument"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
