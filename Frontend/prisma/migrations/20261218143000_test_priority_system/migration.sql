-- Additive migration for Prescription Test Priority System ("টেস্ট যাচাই")
CREATE TABLE IF NOT EXISTS "DiagnosticTestPrice" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "nameEn" TEXT NOT NULL,
    "nameBn" TEXT,
    "aliases" JSONB,
    "department" TEXT,
    "minPriceBdt" INTEGER NOT NULL,
    "maxPriceBdt" INTEGER NOT NULL,
    "sourceName" TEXT NOT NULL,
    "isVerified" BOOLEAN NOT NULL DEFAULT true,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DiagnosticTestPrice_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "DiagnosticTestPrice_code_key" ON "DiagnosticTestPrice"("code");
CREATE INDEX IF NOT EXISTS "DiagnosticTestPrice_nameEn_idx" ON "DiagnosticTestPrice"("nameEn");
CREATE INDEX IF NOT EXISTS "DiagnosticTestPrice_isActive_isVerified_idx" ON "DiagnosticTestPrice"("isActive", "isVerified");

CREATE TABLE IF NOT EXISTS "PrescriptionTestAnalysis" (
    "id" TEXT NOT NULL,
    "ownerId" VARCHAR(191) NOT NULL,
    "healthPassCardId" VARCHAR(191),
    "medicalDocumentId" VARCHAR(191),
    "organizationId" VARCHAR(191) NOT NULL DEFAULT 'org-default',
    "patientAge" INTEGER,
    "patientSex" VARCHAR(32),
    "chiefComplaint" TEXT,
    "diagnosis" TEXT,
    "testsJson" JSONB NOT NULL,
    "medicinesJson" JSONB NOT NULL,
    "includedTestIds" JSONB,
    "imageQuality" JSONB,
    "rawOcrText" TEXT,
    "provider" VARCHAR(128),
    "emergencyFlag" BOOLEAN NOT NULL DEFAULT false,
    "emergencyMessageBn" TEXT,
    "disclaimerBn" TEXT NOT NULL,
    "savedToHealthId" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PrescriptionTestAnalysis_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "PrescriptionTestAnalysis_ownerId_createdAt_idx" ON "PrescriptionTestAnalysis"("ownerId", "createdAt");
CREATE INDEX IF NOT EXISTS "PrescriptionTestAnalysis_healthPassCardId_idx" ON "PrescriptionTestAnalysis"("healthPassCardId");
CREATE INDEX IF NOT EXISTS "PrescriptionTestAnalysis_medicalDocumentId_idx" ON "PrescriptionTestAnalysis"("medicalDocumentId");
