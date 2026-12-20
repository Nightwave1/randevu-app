-- Gece yarısını aşan mesai: bir günün kapanışı en geç ertesi sabah 06:00 olabilir (Cumartesi 09:00–00:30 → endMin 1470).
-- Açılış yine o günün içinde (00:00–23:59). Gece yarısından sonraki kısım o güne sayılır (src/availability.ts, "iş günü").
ALTER TABLE "WorkingInterval" DROP CONSTRAINT IF EXISTS working_interval_range;
ALTER TABLE "WorkingInterval" ADD CONSTRAINT working_interval_range
  CHECK ("startMin" >= 0 AND "startMin" < 1440 AND "endMin" <= 1800 AND "startMin" < "endMin");
