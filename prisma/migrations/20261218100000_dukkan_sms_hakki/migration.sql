-- Süper Admin'in dükkâna verdiği aylık SMS hakkı (boşsa planın kotası)

-- AlterTable
ALTER TABLE "Shop" ADD COLUMN     "smsQuotaOverride" INTEGER;
