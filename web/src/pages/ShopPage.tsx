import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, errorText, getShop } from '../api';
import { timeOf } from '../format';
import type { Booked, Shop } from '../api';
import { setLastShop, clearSession, getSession, saveAppointment, setSession } from '../storage';
import type { CustomerSession } from '../storage';
import { Loading, Notice, Page, ScissorsIcon, ShopHeader } from '../ui';
import { ConfirmStep } from '../steps/ConfirmStep';
import { DoneStep } from '../steps/DoneStep';
import { ServiceStep } from '../steps/ServiceStep';
import { StaffStep } from '../steps/StaffStep';
import { TimeStep } from '../steps/TimeStep';
import { VerifyStep } from '../steps/VerifyStep';

type Step = 'service' | 'staff' | 'time' | 'verify' | 'confirm' | 'done';
const STEP_NUMBER: Record<Step, number | undefined> = { service: 1, staff: 2, time: 3, verify: 4, confirm: 4, done: undefined };

export function ShopPage({ slug }: { slug: string }) {
  const [shop, setShop] = useState<Shop | null>(null);
  const [loadError, setLoadError] = useState<{ notFound: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    getShop(slug)
      .then((s) => {
        if (!alive) return;
        // Eski adresle gelindiyse adres çubuğu yeni adrese güncellenir
        if (s.slug !== slug) history.replaceState(history.state, '', `/${s.slug}${location.search}`);
        setShop(s);
      })
      .catch((e) => alive && setLoadError({ notFound: e instanceof ApiError && e.status === 404, text: errorText(e) }));
    return () => {
      alive = false;
    };
  }, [slug]);

  // Dükkâna özel başlık ve ana ekran manifesti
  useEffect(() => {
    if (!shop) return;
    document.title = `${shop.name} · Randevu`;
    setLastShop(shop.slug, shop.name);
    let link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) {
      link = document.createElement('link');
      link.rel = 'manifest';
      document.head.appendChild(link);
    }
    link.href = `/public/shops/${encodeURIComponent(shop.slug)}/manifest.webmanifest`;
    document.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', shop.name);
  }, [shop]);

  if (loadError) {
    return (
      <Page>
        <div className="empty">
          <div className="logo big" aria-hidden="true">
            <ScissorsIcon size={28} />
          </div>
          <h1>{loadError.notFound ? 'Berber bulunamadı' : 'Sayfa açılamadı'}</h1>
          <p className="muted">{loadError.notFound ? 'Bağlantıyı kontrol et ya da QR kodunu yeniden okut.' : loadError.text}</p>
          {!loadError.notFound && (
            <button type="button" className="btn" onClick={() => location.reload()}>
              Tekrar dene
            </button>
          )}
        </div>
      </Page>
    );
  }
  if (!shop) {
    return (
      <Page>
        <Loading />
      </Page>
    );
  }
  if (!shop.bookingOpen) {
    return (
      <Page>
        <ShopHeader shop={shop} />
        <div className="body">
          <Notice tone="info">Bu dükkân şu anda online randevu almıyor.</Notice>
          {shop.phone && (
            <a className="btn" href={`tel:${shop.phone}`}>
              Dükkânı ara
            </a>
          )}
          {shop.address && <p className="muted">{shop.address}</p>}
        </div>
      </Page>
    );
  }
  return <Booking key={shop.id} shop={shop} />;
}

function Booking({ shop }: { shop: Shop }) {
  const [step, setStep] = useState<Step>('service');
  // Sayfa açıkken Süper Admin doğrulama kodunu açtıysa (kodsuz oturum reddedildi) form kod istesin
  const [codeRequired, setCodeRequired] = useState(false);
  const [serviceId, setServiceId] = useState<string | null>(null);
  const [staffId, setStaffId] = useState<string | null>(null);
  const [day, setDay] = useState<string | null>(null);
  const [time, setTime] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [session, setSessionState] = useState<CustomerSession | null>(() => getSession(shop.id));
  const [booked, setBooked] = useState<Booked | null>(null);

  const service = shop.services.find((s) => s.id === serviceId) ?? null;
  const eligible = service ? shop.staff.filter((m) => m.serviceIds.includes(service.id)) : [];

  // Telefonun "geri" tuşu bir önceki adıma dönsün: her adım tarayıcı geçmişine yazılır.
  const state = useRef({ serviceId, time, session, booked });
  state.current = { serviceId, time, session, booked };

  const resolve = useCallback((wanted: Step): Step => {
    const s = state.current;
    if (s.booked) return wanted === 'done' ? 'done' : 'service';
    if (wanted === 'done') return 'service';
    if (wanted !== 'service' && !s.serviceId) return 'service';
    if ((wanted === 'verify' || wanted === 'confirm') && !s.time) return 'time';
    if (wanted === 'verify' && s.session) return 'confirm';
    if (wanted === 'confirm' && !s.session) return 'verify';
    return wanted;
  }, []);

  const reset = useCallback(() => {
    setServiceId(null);
    setStaffId(null);
    setDay(null);
    setTime(null);
    setNotice(null);
    setBooked(null);
    state.current.booked = null;
  }, []);

  useEffect(() => {
    history.replaceState({ step: 'service' }, '');
    const onPop = (e: PopStateEvent) => {
      const wanted = ((e.state as { step?: Step } | null)?.step ?? 'service') as Step;
      if (state.current.booked && wanted !== 'done') {
        reset();
        history.replaceState({ step: 'service' }, '');
        setStep('service');
        return;
      }
      setStep(resolve(wanted));
      window.scrollTo(0, 0);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [resolve, reset]);

  const go = (next: Step, opts: { replace?: boolean } = {}) => {
    if (opts.replace) history.replaceState({ step: next }, '');
    else history.pushState({ step: next }, '');
    setStep(next);
    window.scrollTo(0, 0);
  };
  const back = () => history.back();

  const content = (() => {
    switch (step) {
      case 'service':
        return (
          <ServiceStep
            shop={shop}
            selected={serviceId}
            onPick={(s) => {
              if (s.id !== serviceId) {
                setStaffId(null);
                setDay(null);
                setTime(null);
              }
              setServiceId(s.id);
              state.current.serviceId = s.id;
              const staffFor = shop.staff.filter((m) => m.serviceIds.includes(s.id));
              go(staffFor.length > 1 ? 'staff' : 'time');
            }}
          />
        );
      case 'staff':
        return service ? (
          <StaffStep
            shop={shop}
            service={service}
            staff={eligible}
            selected={staffId}
            onPick={(id) => {
              if (id !== staffId) setTime(null);
              setStaffId(id);
              go('time');
            }}
            onChangeService={() => go('service')}
          />
        ) : null;
      case 'time':
        return service ? (
          <TimeStep
            shop={shop}
            service={service}
            staff={eligible}
            staffId={staffId}
            setStaffId={setStaffId}
            day={day}
            setDay={setDay}
            time={time}
            setTime={setTime}
            notice={notice}
            setNotice={setNotice}
            onChangeService={() => go('service')}
            onNext={() => {
              const s = getSession(shop.id);
              setSessionState(s);
              state.current.session = s;
              go(s ? 'confirm' : 'verify');
            }}
          />
        ) : null;
      case 'verify':
        return (
          <VerifyStep
            shop={codeRequired && !shop.verification ? { ...shop, verification: true } : shop}
            onVerified={(s) => {
              setSession(shop.id, s);
              setSessionState(s);
              state.current.session = s;
              go('confirm', { replace: true }); // geri tuşu doğrulamaya değil saat seçimine dönsün
            }}
          />
        );
      case 'confirm':
        return service && time && session ? (
          <ConfirmStep
            shop={shop}
            service={service}
            staff={eligible}
            staffId={staffId}
            time={time}
            session={session}
            onBooked={(b) => {
              saveAppointment({ manageToken: b.manageToken, slug: shop.slug, startsAt: b.startsAt });
              // Onayda kanalı değiştirdiyse bu cihaz bir dahaki sefere onu hatırlasın
              if (b.notifyChannel !== session.channel) {
                const s = { ...session, channel: b.notifyChannel };
                setSession(shop.id, s);
                setSessionState(s);
                state.current.session = s;
              }
              setBooked(b);
              state.current.booked = b;
              go('done', { replace: true });
            }}
            onSlotTaken={() => {
              setNotice(`Seçtiğin ${timeOf(time, shop.timezone)} az önce doldu. Lütfen başka bir saat seç.`);
              setTime(null);
              back(); // onaydan önceki kayıt her zaman saat seçimidir
            }}
            onNeedVerify={(codeRequired) => {
              // Doğrulama kodu sonradan açıldıysa form kod istesin
              if (codeRequired) setCodeRequired(true);
              clearSession(shop.id);
              setSessionState(null);
              state.current.session = null;
              go('verify', { replace: true });
            }}
            onChangeTime={back}
          />
        ) : null;
      case 'done':
        return booked ? (
          <DoneStep
            shop={shop}
            booked={booked}
            onNew={() => {
              reset();
              go('service', { replace: true });
            }}
          />
        ) : null;
    }
  })();

  return (
    <Page>
      <ShopHeader shop={shop} step={STEP_NUMBER[step]} onBack={step !== 'service' && step !== 'done' ? back : undefined} />
      {content}
    </Page>
  );
}
