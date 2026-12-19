-- Dükkân ayarı: bildirimi açık müşteriye 1 saat önceki hatırlatma yalnızca bildirimle (SMS gitmez; bildirim gidemezse gider)

-- AlterTable
ALTER TABLE "Shop" ADD COLUMN     "pushOnlyReminder1h" BOOLEAN NOT NULL DEFAULT false;
