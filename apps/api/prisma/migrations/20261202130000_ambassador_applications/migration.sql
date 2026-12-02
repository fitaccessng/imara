CREATE TYPE "AmbassadorApplicationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

ALTER TABLE "Ambassador"
  ADD COLUMN "userId" UUID;
CREATE UNIQUE INDEX "Ambassador_userId_key" ON "Ambassador"("userId");
ALTER TABLE "Ambassador"
  ADD CONSTRAINT "Ambassador_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "AmbassadorApplication" (
  "id" UUID NOT NULL,
  "applicantId" UUID NOT NULL,
  "ambassadorId" UUID,
  "message" VARCHAR(1000),
  "status" "AmbassadorApplicationStatus" NOT NULL DEFAULT 'PENDING',
  "reviewNote" VARCHAR(1000),
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewedAt" TIMESTAMP(3),
  "reviewedById" UUID,
  CONSTRAINT "AmbassadorApplication_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AmbassadorApplication_applicantId_key" ON "AmbassadorApplication"("applicantId");
CREATE UNIQUE INDEX "AmbassadorApplication_ambassadorId_key" ON "AmbassadorApplication"("ambassadorId");
CREATE INDEX "AmbassadorApplication_status_submittedAt_idx" ON "AmbassadorApplication"("status", "submittedAt");
ALTER TABLE "AmbassadorApplication"
  ADD CONSTRAINT "AmbassadorApplication_applicantId_fkey"
  FOREIGN KEY ("applicantId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AmbassadorApplication"
  ADD CONSTRAINT "AmbassadorApplication_ambassadorId_fkey"
  FOREIGN KEY ("ambassadorId") REFERENCES "Ambassador"("id") ON DELETE SET NULL ON UPDATE CASCADE;
