import { useState } from 'react';
import type { AdminApi } from './api';
import type { Go } from './AdminApp';
import { actionText, dateTime, errorText, relative } from './format';
import { BarChart, Loading, PageHead, StatCard, useLoad } from './ui';

const nf = new Intl.NumberFormat('tr-TR');
const dayFmt = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', weekday: 'short', timeZone: 'UTC' });
const ymd = (s: string) => new Date(`${s}T12:00:00Z`);

export function SystemScreen({ api, go }: { api: AdminApi; go: Go }) {
  const s = useLoad(() => api.system(), [api]);
  if (!s.data) return <Loading error={s.error} onRetry={s.reload} />;
  const x = s.data;
  const n = x.notifications;
  const by = (status: string, channel: string) => n.last30.find((j) => j.status === status && j.channel === channel)?.count ?? 0;

  return (
    <>
      <PageHead title="Sistem">
        <button type="button" className="a-btn a-btn-secondary" onClick={s.reload} disabled={s.loading}>
          {s.loading ? 'Yenileniyor…' : 'Yenile'}
        </button>
      </PageHead>

      <div className="a-stats a-stats-5">
        <StatCard label="Dükkân" value={nf.format(x.totals.shops)} />
        <StatCard label="Aktif çalışan" value={nf.format(x.totals.staff)} />
        <StatCard label="Müşteri" value={nf.format(x.totals.customers)} />
        <StatCard label="Son 30 gün randevu" value={nf.format(x.appointments.last30)} note={`Online ${nf.format(x.appointments.bySource.ONLINE ?? 0)} · kapıdan ${nf.format(x.appointments.bySource.WALK_IN ?? 0)}`} />
        <StatCard
          label="Gelmeme oranı"
          value={x.appointments.noShowRate === null ? '—' : `%${(x.appointments.noShowRate * 100).toLocaleString('tr-TR', { maximumFractionDigits: 1 })}`}
          note="Son 30 gün, tamamlanan + gelmeyen içinde"
        />
      </div>

      <VerificationCard api={api} onChanged={s.reload} />

      <section className="a-card a-pad" aria-labelledby="h-daily">
        <h2 id="h-daily" className="a-card-title">
          Günlük randevu, son 30 gün
        </h2>
        <p className="a-muted">Tüm dükkânlar; iptaller hariç, randevu gününe göre.</p>
        <BarChart
          caption="Son 30 günün günlük randevu sayısı"
          bars={x.appointments.daily.map((d) => ({ key: d.day, label: String(Number(d.day.slice(8))), title: dayFmt.format(ymd(d.day)), value: d.count }))}
          format={(v) => `${nf.format(v)} randevu`}
          formatAxis={(v) => nf.format(v)}
          everyNthLabel={5}
          height={200}
        />
      </section>

      <div className="a-detail">
        <section className="a-card a-pad" aria-labelledby="h-audit">
          <h2 id="h-audit" className="a-card-title">
            İşlem geçmişi
          </h2>
          <ol className="a-timeline">
            {x.audit.map((a) => (
              <li key={a.id}>
                <span className="a-time" title={dateTime(a.at)}>
                  {relative(a.at) === 'bugün' ? dateTime(a.at).split(' ').pop() : dateTime(a.at)}
                </span>
                <span>
                  {actionText(a)}
                  {a.shop && (
                    <>
                      {' · '}
                      <a
                        href={`/admin?s=sistem&d=${a.shop.id}`}
                        onClick={(e) => {
                          e.preventDefault();
                          go({ shopId: a.shop!.id });
                        }}
                      >
                        {a.shop.name}
                      </a>
                    </>
                  )}
                  <span className="a-sub block">{a.actor ? a.actor.name : 'Sistem'}</span>
                </span>
              </li>
            ))}
          </ol>
        </section>
        <section className="a-card a-pad" aria-labelledby="h-notify">
          <h2 id="h-notify" className="a-card-title">
            Bildirimler
          </h2>
          <p className={n.workerHealthy ? 'a-ok' : 'a-warn'} role="status">
            {n.workerHealthy
              ? `Bildirim işçisi çalışıyor.${n.lastSentAt ? ` Son gönderim ${dateTime(n.lastSentAt)}.` : ''}`
              : n.stuck > 0
                ? `${n.stuck} mesaj gönderilirken takıldı; işçi 5 dakika içinde yeniden dener. Sürerse işçinin penceresine bakın.`
                : `Vadesi gelmiş ${n.dueNow} mesaj ${n.oldestDueMinutes} dakikadır bekliyor: bildirim işçisi çalışmıyor olabilir (npm run worker).`}
          </p>
          <table className="a-table a-table-compact">
            <thead>
              <tr>
                <th scope="col">Son 30 gün</th>
                <th scope="col" className="num">
                  SMS
                </th>
                <th scope="col" className="num">
                  WhatsApp
                </th>
                <th scope="col" className="num">
                  Bildirim
                </th>
              </tr>
            </thead>
            <tbody>
              {[
                ['SENT', 'Gönderildi'],
                ['SKIPPED', 'Gerek kalmadı'],
                ['PENDING', 'Sırada'],
                ['FAILED', 'Gönderilemedi'],
              ].map(([k, label]) => (
                <tr key={k}>
                  <th scope="row">{label}</th>
                  <td className="num">{nf.format(by(k, 'SMS'))}</td>
                  <td className="num">{nf.format(by(k, 'WHATSAPP'))}</td>
                  <td className="num">{nf.format(by(k, 'WEB_PUSH'))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="a-muted">
            Şu an vadesi gelmiş: {n.dueNow} · son 7 günde gönderilemeyen: {n.failedLast7}. "Gerek kalmadı": randevu iptal edildi ya da müşteri zaten geldi. Bildirim (Web Push) ücretsizdir ve SMS'in yanında gider; müşteri cihazında kapattıysa "gerek kalmadı" sayılır.
          </p>
        </section>

      </div>
    </>
  );
}

/**
 * Müşteri doğrulama kodu (platform geneli). Kapalıyken müşteri ad ve telefonla randevu alır; açıkken telefonuna
 * gelen 6 haneli kodu girer. Değişiklik hemen geçerli olur.
 */
function VerificationCard({ api, onChanged }: { api: AdminApi; onChanged: () => void }) {
  const st = useLoad(() => api.settings(), [api]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const on = st.data?.phoneVerification ?? false;

  const toggle = async (next: boolean) => {
    setBusy(true);
    setNote(null);
    try {
      await api.saveSettings({ phoneVerification: next });
      st.reload();
      onChanged();
      setNote({
        tone: 'ok',
        text: next
          ? 'Doğrulama kodu açıldı: müşteri randevu alırken telefonuna gelen kodu girecek.'
          : 'Doğrulama kodu kapatıldı: müşteri ad ve telefonla randevu alacak.',
      });
    } catch (e) {
      setNote({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="a-card a-pad" aria-labelledby="h-verify">
      <h2 id="h-verify" className="a-card-title">
        Müşteri doğrulama kodu
      </h2>
      {!st.data ? (
        <Loading error={st.error} onRetry={st.reload} />
      ) : (
        <>
          <label className="a-switch-row">
            <input type="checkbox" role="switch" checked={on} disabled={busy} onChange={(e) => void toggle(e.target.checked)} />
            <span>
              Randevu alırken telefona doğrulama kodu gönder
              <small>
                {on
                  ? "Açık: müşteri telefonuna (SMS ya da WhatsApp) gelen 6 haneli kodu girmeden randevu alamaz. Kod SMS ile giderse dükkânın SMS hakkından düşer."
                  : 'Kapalı: müşteri yalnızca adını ve telefonunu yazar; onay ve hatırlatmalar o numaraya gider. Doğrulama SMS\'i gitmez.'}
              </small>
            </span>
          </label>
          {!on && (
            <p className="a-muted a-verify-note">
              Kod yokken numara denetlenmez: yanlış ya da başkasının numarası yazılabilir. Bu yüzden kodsuz bir numara bir dükkânda
              aynı anda en fazla 3 bekleyen randevu tutabilir ve aynı adresten saatte en fazla 10 kayıt açılabilir. Sahte randevu
              artarsa kodu açın; kodsuz açılmış oturumlar o an yeniden doğrulama ister.
            </p>
          )}
          {note && (
            <p className={note.tone === 'ok' ? 'a-ok' : 'a-error'} role="status">
              {note.text}
            </p>
          )}
        </>
      )}
    </section>
  );
}
