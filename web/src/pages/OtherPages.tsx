import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { errorText, resolveQr } from '../api';
import { linkProps, navigate } from '../router';
import { lastShop } from '../storage';
import { Loading, Page, ScissorsIcon } from '../ui';

/** QR kodundaki kısa bağlantı: /q/K7M2QX → dükkânın güncel adresi. */
export function QrPage({ code }: { code: string }) {
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    resolveQr(code)
      .then((slug) => navigate(`/${slug}`, { replace: true }))
      .catch((e) => setError(errorText(e)));
  }, [code]);
  return (
    <Page>
      {error ? (
        <Empty title="QR kodu tanınmadı" text={error} />
      ) : (
        <Loading label="Berberin sayfası açılıyor…" />
      )}
    </Page>
  );
}

export function HomePage() {
  const last = lastShop();
  return (
    <Page>
      <Empty title="Online berber randevusu" text="Randevu almak için berberinin bağlantısını aç ya da dükkândaki QR kodunu telefonunun kamerasıyla okut.">
        {last && (
          <a className="btn" {...linkProps(`/${last.slug}`)}>
            {last.name} · randevu al
          </a>
        )}
      </Empty>
    </Page>
  );
}

export function NotFoundPage() {
  return (
    <Page>
      <Empty title="Sayfa bulunamadı" text="Bağlantıyı kontrol et ya da QR kodunu yeniden okut." />
    </Page>
  );
}

function Empty({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="logo big" aria-hidden="true">
        <ScissorsIcon size={28} />
      </div>
      <h1>{title}</h1>
      <p className="muted">{text}</p>
      {children}
    </div>
  );
}
