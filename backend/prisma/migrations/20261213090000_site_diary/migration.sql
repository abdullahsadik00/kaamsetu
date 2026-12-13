-- Site diary (D-047): stopped-at note, materials and checklist ticks on each visit's report;
-- unit number and outdoor serial on each AC; the owner's checklist per job type.
-- AlterTable
ALTER TABLE "Equipment" ADD COLUMN     "outdoorSerialNumber" TEXT,
ADD COLUMN     "unitNumber" TEXT;

-- AlterTable
ALTER TABLE "ServiceReport" ADD COLUMN     "checks" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "materials" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "stoppedAt" TEXT;

-- CreateTable
CREATE TABLE "ChecklistTemplate" (
    "id" UUID NOT NULL,
    "organizationId" UUID NOT NULL,
    "jobType" "JobType" NOT NULL,
    "items" JSONB NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChecklistTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChecklistTemplate_organizationId_jobType_key" ON "ChecklistTemplate"("organizationId", "jobType");

-- AddForeignKey
ALTER TABLE "ChecklistTemplate" ADD CONSTRAINT "ChecklistTemplate_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Every table has row-level security on (D-040).
ALTER TABLE "ChecklistTemplate" ENABLE ROW LEVEL SECURITY;
