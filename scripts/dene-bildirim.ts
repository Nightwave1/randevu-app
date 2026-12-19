/**
 * Geliştirmede bildirimi hemen görmek için:
 *
 *   npm run dene:bildirim            bekleyen bildirim (Web Push) hatırlatmalarının zamanını şimdiye çeker
 *   npm run dene:bildirim -- --sms   aynı randevuların 1 saat önceki SMS / WhatsApp hatırlatmasını da çeker:
 *                                    "1 saat önceki hatırlatmayı SMS ile gönderme" ayarını denemek için
 *
 * Açık olan işçi birkaç saniye içinde gönderir. --sms gerçek SMS sağlayıcısı bağlıyken (Netgsm, WhatsApp Cloud)
 * çalışmaz: deneme için müşterilere gerçek mesaj gitmesin.
 */
import { createClients } from '../src/db';

const withSms = process.argv.includes('--sms');
const live = (process.env.SMS_PROVIDER ?? 'console').toLowerCase() === 'netgsm' || (process.env.WHATSAPP_PROVIDER ?? 'none').toLowerCase() === 'cloud';
if (withSms && live) {
  console.error('--sms yalnızca deneme kurulumunda çalışır (.env\'de SMS_PROVIDER=netgsm ya da WHATSAPP_PROVIDER=cloud var; gerçek mesaj giderdi).');
  process.exit(1);
}

const { app, system } = createClients();
const now = new Date();
const where = {
  status: 'PENDING' as const,
  kind: { in: ['REMINDER_24H' as const, 'REMINDER_1H' as const] },
  runAt: { gt: now },
  appointment: { startsAt: { gt: new Date(+now + 10 * 60_000) } },
};
const push = await system.notificationJob.findMany({ where: { ...where, channel: 'WEB_PUSH' }, select: { id: true, appointmentId: true } });
await system.notificationJob.updateMany({ where: { id: { in: push.map((j) => j.id) } }, data: { runAt: now } });
let sms = 0;
if (withSms && push.length) {
  sms = (
    await system.notificationJob.updateMany({
      where: { ...where, kind: 'REMINDER_1H', channel: { not: 'WEB_PUSH' }, appointmentId: { in: [...new Set(push.map((j) => j.appointmentId))] } },
      data: { runAt: now },
    })
  ).count;
}
console.log(
  push.length
    ? `${push.length} bildirim hatırlatması${withSms ? ` ve ${sms} SMS hatırlatması` : ''} şimdiye alındı. İşçi penceresine bak.`
    : 'Bekleyen bildirim hatırlatması yok. Önce müşteri sayfasından yarın için randevu al ve "Bildirimleri aç"a dokun.',
);
await Promise.all([app.$disconnect(), system.$disconnect()]);
