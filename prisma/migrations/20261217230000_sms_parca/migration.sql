-- SMS kullanımı: gönderilen her SMS'in kaç parça (fatura birimi) tuttuğu. Eski kayıtlarda boş; 1 sayılır.

-- AlterTable
ALTER TABLE "NotificationJob" ADD COLUMN     "smsParts" INTEGER;
