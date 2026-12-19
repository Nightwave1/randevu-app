-- Tezgâhtan "kapıdan gelen" müşteri telefonsuz eklenebilir: ona mesaj gitmez.
-- (shopId, phone) tekilliği sürer; boş telefonlar birbirini engellemez.
ALTER TABLE "Customer" ALTER COLUMN "phone" DROP NOT NULL;
