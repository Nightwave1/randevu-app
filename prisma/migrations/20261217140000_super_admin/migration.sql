-- Süper Admin: doğrulama kodunun tekrar kullanılmasını engelleme, elle ödeme kaydı, raporlama indeksleri
ALTER TABLE "User" ADD COLUMN "totpLastStep" INTEGER;

ALTER TABLE "Payment" ADD COLUMN "method" TEXT,
  ADD COLUMN "note" TEXT,
  ADD COLUMN "recordedById" UUID;

CREATE INDEX "Payment_status_paidAt_idx" ON "Payment"("status", "paidAt");
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");
