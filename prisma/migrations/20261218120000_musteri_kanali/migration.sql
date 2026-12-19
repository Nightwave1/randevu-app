-- Müşterinin seçtiği mesaj kanalı (WhatsApp ya da SMS); boşsa dükkânın varsayılanı
ALTER TABLE "Customer" ADD COLUMN "notifyChannel" "NotificationChannel";

-- Doğrulama kodunun gittiği kanal: WhatsApp ile giden kod SMS hakkına sayılmaz
ALTER TABLE "OtpCode" ADD COLUMN "channel" "NotificationChannel" NOT NULL DEFAULT 'SMS';
