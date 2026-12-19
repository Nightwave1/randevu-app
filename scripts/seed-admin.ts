/**
 * Süper Admin ekranını denemek için örnek veri:
 *   - planlar (Tekli, Ekip, Ekip yıllık; fiyatlar ÖRNEKTİR, Planlar ekranından değiştirin)
 *   - farklı durumlarda 6 örnek dükkân: deneme, aktif, ödemesi gecikmiş, pasif; geçmiş ödemeleri ve bu ayki randevularıyla
 *   - SMS geçmişi (Süper Admin → dükkân → SMS kullanımı): ödeme yapan dükkânlara önceki aylardaki randevular, online
 *     randevulara onay + 24 saat + 1 saat SMS'i ve ara sıra doğrulama kodu. Önceden kurulmuş veritabanında da bir kez eklenir.
 *
 *   npm run seed:dukkanlar      (tekrar çalıştırılırsa var olan örnek dükkânlara dokunmaz)
 *
 * Tarihler çalıştırıldığı güne göre kurulur (ör. "deneme 4 gün sonra bitiyor").
 */
import 'dotenv/config';
import { createClients } from '../src/db';
import { hashPassword } from '../src/api/auth';
import { addMonths, addDaysMs, GRACE_DAYS } from '../src/admin/billing';
import { randomShortCode } from '../src/admin/slug';
import { monthStart } from '../src/admin/queries';

const { app, system } = createClients();
const now = new Date();
const DAY = 86_400_000;

const PLANS = [
  { code: 'tekli', name: 'Tekli', priceMinor: 49_900, intervalMonths: 1, maxStaff: 1, smsQuotaMonthly: 150 },
  { code: 'ekip', name: 'Ekip', priceMinor: 99_900, intervalMonths: 1, maxStaff: 5, smsQuotaMonthly: 500 },
  { code: 'ekip-yillik', name: 'Ekip yıllık', priceMinor: 999_000, intervalMonths: 12, maxStaff: 5, smsQuotaMonthly: 500 },
];

type Demo = {
  slug: string;
  name: string;
  staff: string[];
  plan: string;
  perDay: number; // çalışan başına günlük randevu
  kind: 'trial' | 'active' | 'pastDue' | 'lapsed';
  days: number; // trial: kalan gün; active: dönem sonuna kalan gün; pastDue / lapsed: dönemin bitiminden beri geçen gün
  months: number; // kaç dönem ödemiş
  failedLast?: boolean;
  refundOne?: boolean;
  online?: number; // randevuların ne kadarı online (SMS'li); varsayılan 0,75
};

const DEMOS: Demo[] = [
  { slug: 'kuafor-ali', name: 'Kuaför Ali', staff: ['Ali'], plan: 'tekli', perDay: 3, kind: 'trial', days: 4, months: 0 },
  { slug: 'makas-atolyesi', name: 'Makas Atölyesi', staff: ['Selim', 'Barış', 'Okan', 'Kaan'], plan: 'ekip', perDay: 4, kind: 'pastDue', days: 3, months: 6, failedLast: true, online: 0.7 },
  { slug: 'usta-kemal', name: 'Usta Berber Kemal', staff: ['Kemal'], plan: 'tekli', perDay: 5, kind: 'active', days: 11, months: 5 },
  { slug: 'bickin-kuafor', name: 'Bıçkın Kuaför', staff: ['Cem', 'Tuna', 'Efe'], plan: 'ekip', perDay: 0, kind: 'lapsed', days: 17, months: 3, refundOne: true },
  { slug: 'salon-efe', name: 'Salon Efe', staff: ['Efe', 'Sarp'], plan: 'ekip', perDay: 2, kind: 'trial', days: 1, months: 0 },
  { slug: 'berber-kral', name: 'Berber Kral', staff: ['Murat', 'Halil'], plan: 'ekip-yillik', perDay: 4, kind: 'active', days: 300, months: 1, online: 0.55 },
];

/** Pazar hariç her gün, her çalışana perDay randevu (09:00'dan itibaren 75 dakikada bir). */
function dayRows(demo: Demo, shopId: string, staff: { id: string }[], service: { id: string; name: string; priceMinor: number }, customers: { id: string }[], from: number, to: number) {
  const rows = [];
  for (let t = from; t + DAY <= to; t += DAY) {
    if (new Date(t + 12 * 3600_000).getUTCDay() === 0) continue;
    for (const [si, st] of staff.entries()) {
      for (let k = 0; k < demo.perDay; k++) {
        const startsAt = new Date(t + (9 * 60 + k * 75 + si * 15) * 60_000);
        rows.push({
          shopId,
          staffId: st.id,
          serviceId: service.id,
          customerId: customers[(rows.length * 7 + si) % customers.length].id,
          startsAt,
          endsAt: new Date(startsAt.getTime() + 30 * 60_000),
          status: (rows.length % 13 === 5 ? 'NO_SHOW' : 'COMPLETED') as 'NO_SHOW' | 'COMPLETED',
          source: (rows.length % 4 === 3 ? 'WALK_IN' : 'ONLINE') as 'WALK_IN' | 'ONLINE',
          serviceName: service.name,
          durationMin: 30,
          priceMinor: service.priceMinor,
        });
      }
    }
  }
  return rows;
}

/**
 * SMS geçmişi: ödeme yapan dükkâna önceki aylardaki randevular (en çok 5 ay), sonra geçmişteki online randevuların
 * bir kısmına onay + 24 saat + 1 saat SMS'i (her beş onaydan biri uzun: 2 SMS) ve her üç randevudan birine doğrulama
 * kodu. Dükkânda örnek SMS kaydı varsa hiçbir şey yapmaz.
 */
async function smsHistory(demo: Demo): Promise<boolean> {
  if (demo.perDay === 0) return false;
  const shop = await system.shop.findUnique({
    where: { slug: demo.slug },
    include: { staff: { orderBy: { sortOrder: 'asc' } }, services: { take: 1 }, customers: { orderBy: { createdAt: 'asc' } } },
  });
  if (!shop || !shop.services[0] || shop.customers.length === 0) return false;
  if (await system.notificationJob.count({ where: { shopId: shop.id, dedupeKey: { startsWith: 'ornek-sms:' } } })) return false;

  const past = Math.min(5, demo.months);
  if (past > 0 && (await system.appointment.count({ where: { shopId: shop.id, startsAt: { lt: monthStart(now) } } })) === 0) {
    const rows = dayRows(demo, shop.id, shop.staff, shop.services[0], shop.customers, monthStart(now, -past).getTime(), monthStart(now).getTime());
    if (rows.length) await system.appointment.createMany({ data: rows });
  }
  const appts = await system.appointment.findMany({
    where: { shopId: shop.id, source: 'ONLINE', startsAt: { gte: monthStart(now, -past), lt: now } },
    orderBy: { startsAt: 'asc' },
    select: { id: true, customerId: true, startsAt: true, customer: { select: { phone: true } } },
  });
  const share = demo.online ?? 0.75;
  const jobs = [];
  const codes = [];
  for (const [i, a] of appts.entries()) {
    if ((i * 0.618) % 1 >= share / 0.75) continue; // online payı (varsayılan: hepsi)
    const booked = new Date(+a.startsAt - (1 + (i % 3)) * DAY - (i % 7) * 3600_000);
    const sms = (kind: 'CONFIRMATION' | 'REMINDER_24H' | 'REMINDER_1H', at: Date, parts: number) => ({
      shopId: shop.id,
      appointmentId: a.id,
      customerId: a.customerId,
      kind,
      channel: 'SMS' as const,
      runAt: at,
      status: 'SENT' as const,
      sentAt: at,
      attempts: 1,
      smsParts: parts,
      dedupeKey: `ornek-sms:${a.id}:${kind}`,
    });
    jobs.push(sms('CONFIRMATION', booked, i % 5 === 0 ? 2 : 1));
    if (+a.startsAt - +booked >= 30 * 3600_000) jobs.push(sms('REMINDER_24H', new Date(+a.startsAt - DAY), 1));
    jobs.push(sms('REMINDER_1H', new Date(+a.startsAt - 3600_000), 1));
    if (i % 3 === 0 && a.customer.phone) {
      const at = new Date(+booked - 60_000);
      codes.push({ shopId: shop.id, phone: a.customer.phone, codeHash: 'ornek', attempts: 0, expiresAt: new Date(+at + 5 * 60_000), consumedAt: new Date(+at + 40_000), createdAt: at });
    }
  }
  if (jobs.length) await system.notificationJob.createMany({ data: jobs, skipDuplicates: true });
  if (codes.length) await system.otpCode.createMany({ data: codes });
  return jobs.length > 0;
}

const CUSTOMERS = ['Ahmet Y.', 'Burak D.', 'Can K.', 'Deniz A.', 'Emir Ş.', 'Furkan Ç.', 'Gökhan A.', 'Hakan Ö.', 'İlker K.', 'Kerem A.', 'Mert D.', 'Onur K.'];

try {
  const plans = new Map<string, { id: string; priceMinor: number; intervalMonths: number }>();
  for (const p of PLANS) {
    const plan = await system.plan.upsert({ where: { code: p.code }, update: {}, create: { ...p, currency: 'TRY' } });
    plans.set(p.code, plan);
  }
  // Ana deneme dükkânı planı yoksa Ekip denemesi olsun
  await system.subscription.updateMany({ where: { shop: { slug: 'berber-mehmet' }, planId: null }, data: { planId: plans.get('ekip')!.id } });

  const passwordHash = await hashPassword('ornek-sifre-123');
  let created = 0;
  for (const [n, demo] of DEMOS.entries()) {
    if (await system.shop.findUnique({ where: { slug: demo.slug } })) continue;
    const plan = plans.get(demo.plan)!;
    const createdAt = new Date(now.getTime() - (demo.months * 31 + 20) * DAY);

    // Abonelik tarihleri
    let sub: { status: 'TRIAL' | 'ACTIVE'; trialEndsAt: Date | null; currentPeriodStart: Date | null; currentPeriodEnd: Date | null; graceEndsAt: Date | null };
    const periods: { start: Date; end: Date }[] = [];
    if (demo.kind === 'trial') {
      sub = { status: 'TRIAL', trialEndsAt: addDaysMs(now, demo.days), currentPeriodStart: null, currentPeriodEnd: null, graceEndsAt: null };
    } else {
      const end = demo.kind === 'active' ? addDaysMs(now, demo.days) : addDaysMs(now, -demo.days);
      let e = end;
      for (let i = 0; i < demo.months; i++) {
        const s = addMonths(e, -plan.intervalMonths);
        periods.unshift({ start: s, end: e });
        e = s;
      }
      sub = { status: 'ACTIVE', trialEndsAt: periods[0].start, currentPeriodStart: periods[0].start, currentPeriodEnd: end, graceEndsAt: addDaysMs(end, GRACE_DAYS) };
    }

    const shop = await system.shop.create({
      data: {
        slug: demo.slug,
        shortCode: randomShortCode(),
        name: demo.name,
        phone: `+90555000${String(2000 + n).padStart(4, '0')}`,
        address: '[Örnek dükkân]',
        createdAt,
        subscription: { create: { ...sub, planId: plan.id } },
      },
      include: { subscription: true },
    });
    const owner = await system.user.create({
      data: { shopId: shop.id, email: `${demo.slug}@ornek.test`, passwordHash, name: demo.staff[0], role: 'OWNER', createdAt, lastLoginAt: addDaysMs(now, -(n % 3)) },
    });
    const staff = [];
    for (const [i, name] of demo.staff.entries()) {
      staff.push(await system.staff.create({ data: { shopId: shop.id, name, userId: i === 0 ? owner.id : null, sortOrder: i + 1 } }));
    }
    const service = await system.service.create({ data: { shopId: shop.id, name: 'Saç kesimi', durationMin: 30, priceMinor: 40_000 } });
    for (let weekday = 1; weekday <= 7; weekday++) {
      await system.workingDay.create({ data: { shopId: shop.id, weekday, isOpen: weekday !== 7, intervals: { create: [{ startMin: 9 * 60, endMin: 19 * 60 }] } } });
    }

    // Ödemeler: her dönem başında ödenmiş; istenirse biri iade, son deneme başarısız
    for (const [i, per] of periods.entries()) {
      const refunded = demo.refundOne && i === 0;
      await system.payment.create({
        data: {
          shopId: shop.id,
          subscriptionId: shop.subscription!.id,
          amountMinor: plan.priceMinor,
          status: refunded ? 'REFUNDED' : 'PAID',
          provider: i % 2 ? 'manual' : 'pos',
          method: i % 2 ? 'HAVALE' : null,
          periodStart: per.start,
          periodEnd: per.end,
          paidAt: new Date(Math.min(per.start.getTime(), now.getTime())),
          createdAt: new Date(Math.min(per.start.getTime(), now.getTime())),
          failureReason: refunded ? 'Müşteri isteğiyle iade (örnek)' : null,
        },
      });
    }
    if (demo.failedLast) {
      await system.payment.create({
        data: {
          shopId: shop.id,
          subscriptionId: shop.subscription!.id,
          amountMinor: plan.priceMinor,
          status: 'FAILED',
          provider: 'pos',
          failureReason: 'Kart reddedildi (örnek)',
          createdAt: addDaysMs(now, -demo.days),
        },
      });
    }

    // Bu ayki randevular: ayın başından dünkü güne, Pazar hariç, her çalışana günde perDay randevu
    if (demo.perDay > 0) {
      const customers = [];
      for (const [i, name] of CUSTOMERS.entries()) {
        customers.push(await system.customer.create({ data: { shopId: shop.id, name, phone: `+9055500${String(30_000 + n * 100 + i).padStart(5, '0')}`, phoneVerifiedAt: createdAt } }));
      }
      const rows = dayRows(demo, shop.id, staff, service, customers, monthStart(now).getTime(), now.getTime());
      if (rows.length) await system.appointment.createMany({ data: rows });
    }
    created++;
  }
  let withSms = 0;
  for (const demo of DEMOS) if (await smsHistory(demo)) withSms++;
  console.log(`Planlar hazır (${PLANS.map((p) => p.name).join(', ')}; fiyatlar örnek). Örnek dükkân: ${created} yeni, ${DEMOS.length - created} zaten vardı.`);
  if (withSms) console.log(`${withSms} örnek dükkâna SMS geçmişi eklendi (Süper Admin → dükkân → SMS kullanımı).`);
  console.log('Örnek dükkân sahiplerinin şifresi: ornek-sifre-123 (ör. kuafor-ali@ornek.test)');
} finally {
  await Promise.all([app.$disconnect(), system.$disconnect()]);
}
