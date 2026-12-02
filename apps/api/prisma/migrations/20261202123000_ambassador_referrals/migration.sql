CREATE TYPE "AmbassadorStatus" AS ENUM ('ACTIVE', 'SUSPENDED');
CREATE TYPE "AmbassadorCommissionType" AS ENUM ('REGISTRATION', 'ACTIVATION', 'ADJUSTMENT');
CREATE TYPE "AmbassadorCommissionStatus" AS ENUM ('PENDING', 'APPROVED', 'PAID');
CREATE TYPE "AmbassadorPayoutStatus" AS ENUM ('PENDING', 'APPROVED', 'PAID', 'REJECTED');

CREATE TABLE "AmbassadorProgramConfig" (
  "id" VARCHAR(32) NOT NULL DEFAULT 'default',
  "active" BOOLEAN NOT NULL DEFAULT false,
  "linkTemplate" VARCHAR(500) NOT NULL DEFAULT 'https://www.useimara.space/register?ref={code}',
  "registrationRateNaira" BIGINT NOT NULL DEFAULT 0,
  "activationRateNaira" BIGINT NOT NULL DEFAULT 0,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AmbassadorProgramConfig_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "Ambassador" (
  "id" UUID NOT NULL,
  "name" VARCHAR(120) NOT NULL,
  "email" VARCHAR(320) NOT NULL,
  "referralCode" VARCHAR(32) NOT NULL,
  "status" "AmbassadorStatus" NOT NULL DEFAULT 'ACTIVE',
  "linkEnabled" BOOLEAN NOT NULL DEFAULT true,
  "registrationRateNaira" BIGINT NOT NULL DEFAULT 0,
  "activationRateNaira" BIGINT NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "Ambassador_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Ambassador_email_key" ON "Ambassador"("email");
CREATE UNIQUE INDEX "Ambassador_referralCode_key" ON "Ambassador"("referralCode");
CREATE INDEX "Ambassador_status_createdAt_idx" ON "Ambassador"("status", "createdAt");

CREATE TABLE "AmbassadorReferral" (
  "id" UUID NOT NULL,
  "ambassadorId" UUID NOT NULL,
  "referredUserId" UUID NOT NULL,
  "referralCode" VARCHAR(32) NOT NULL,
  "registrationRewardNaira" BIGINT NOT NULL DEFAULT 0,
  "activationRewardNaira" BIGINT NOT NULL DEFAULT 0,
  "registrationIpHash" CHAR(64),
  "suspicious" BOOLEAN NOT NULL DEFAULT false,
  "riskReasons" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "riskReviewedAt" TIMESTAMP(3),
  "riskReviewedById" UUID,
  "riskCleared" BOOLEAN NOT NULL DEFAULT false,
  "activatedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AmbassadorReferral_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AmbassadorReferral_referredUserId_key" ON "AmbassadorReferral"("referredUserId");
CREATE INDEX "AmbassadorReferral_ambassadorId_createdAt_idx" ON "AmbassadorReferral"("ambassadorId", "createdAt");
CREATE INDEX "AmbassadorReferral_registrationIpHash_createdAt_idx" ON "AmbassadorReferral"("registrationIpHash", "createdAt");
ALTER TABLE "AmbassadorReferral"
  ADD CONSTRAINT "AmbassadorReferral_ambassadorId_fkey"
  FOREIGN KEY ("ambassadorId") REFERENCES "Ambassador"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AmbassadorReferral"
  ADD CONSTRAINT "AmbassadorReferral_referredUserId_fkey"
  FOREIGN KEY ("referredUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "AmbassadorPayout" (
  "id" UUID NOT NULL,
  "ambassadorId" UUID NOT NULL,
  "amountNaira" BIGINT NOT NULL,
  "status" "AmbassadorPayoutStatus" NOT NULL DEFAULT 'PENDING',
  "transactionReference" VARCHAR(160),
  "approvedAt" TIMESTAMP(3),
  "approvedById" UUID,
  "paidAt" TIMESTAMP(3),
  "paidById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AmbassadorPayout_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AmbassadorPayout_transactionReference_key" ON "AmbassadorPayout"("transactionReference");
CREATE INDEX "AmbassadorPayout_ambassadorId_status_createdAt_idx" ON "AmbassadorPayout"("ambassadorId", "status", "createdAt");
ALTER TABLE "AmbassadorPayout"
  ADD CONSTRAINT "AmbassadorPayout_ambassadorId_fkey"
  FOREIGN KEY ("ambassadorId") REFERENCES "Ambassador"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "AmbassadorCommission" (
  "id" UUID NOT NULL,
  "ambassadorId" UUID NOT NULL,
  "referralId" UUID,
  "referredUserId" UUID,
  "type" "AmbassadorCommissionType" NOT NULL,
  "amountNaira" BIGINT NOT NULL,
  "status" "AmbassadorCommissionStatus" NOT NULL DEFAULT 'PENDING',
  "reason" VARCHAR(1000),
  "actorId" UUID,
  "payoutId" UUID,
  "approvedAt" TIMESTAMP(3),
  "approvedById" UUID,
  "paidAt" TIMESTAMP(3),
  "paidById" UUID,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AmbassadorCommission_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AmbassadorCommission_referredUserId_type_key" ON "AmbassadorCommission"("referredUserId", "type");
CREATE INDEX "AmbassadorCommission_ambassadorId_status_createdAt_idx" ON "AmbassadorCommission"("ambassadorId", "status", "createdAt");
CREATE INDEX "AmbassadorCommission_payoutId_idx" ON "AmbassadorCommission"("payoutId");
ALTER TABLE "AmbassadorCommission"
  ADD CONSTRAINT "AmbassadorCommission_ambassadorId_fkey"
  FOREIGN KEY ("ambassadorId") REFERENCES "Ambassador"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AmbassadorCommission"
  ADD CONSTRAINT "AmbassadorCommission_referralId_fkey"
  FOREIGN KEY ("referralId") REFERENCES "AmbassadorReferral"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AmbassadorCommission"
  ADD CONSTRAINT "AmbassadorCommission_payoutId_fkey"
  FOREIGN KEY ("payoutId") REFERENCES "AmbassadorPayout"("id") ON DELETE SET NULL ON UPDATE CASCADE;
