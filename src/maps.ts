/**
 * Google Haritalar konumu: berberin panele yapıştırdığı bağlantıdan ya da koordinattan dükkânın yerini bulur.
 *
 * Kabul edilenler:
 *  - Koordinat: "41.0082, 28.9784" (Google Haritalar'da yere basılı tutunca / sağ tıklayınca çıkan)
 *  - Uzun bağlantı: https://www.google.com/maps/place/…/@41.0,28.9,17z/data=…!3d41.0082!4d28.9784
 *  - Kısa paylaşım bağlantısı: https://maps.app.goo.gl/… , https://goo.gl/maps/… , https://g.co/kgs/…
 *    (sunucu yönlendirmeleri izler: en çok 5 adım, yalnızca Google adreslerine, 6 saniye)
 *
 * Müşteri sayfası koordinatla harita gösterir ve yol tarifi açar; bağlantı varsa "Haritada aç" dükkânın Google'daki
 * sayfasını açar. Google Haritalar'ın bağlantı biçimleri (Maps URLs) anahtar istemez.
 */
import { HttpError } from './api/errors';

export interface MapsLocation {
  latitude: number;
  longitude: number;
  /** Müşterinin "Haritada aç" ile açacağı Google Haritalar bağlantısı; koordinat girildiyse boş */
  mapsUrl: string | null;
  /** Bağlantıdan okunan yer adı (ör. "Berber Mehmet"); yalnızca berbere gösterilir */
  name: string | null;
}

export const MAPS_URL_MAX = 500;
const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

function valid(lat: number, lng: number) {
  return Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}

/** "41.0082, 28.9784" / "41.0082 28.9784" / "41,0082; 28,9784" (Türkçe ondalık) */
export function parseCoords(text: string): { latitude: number; longitude: number } | null {
  const t = text.trim();
  let m = /^(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(t);
  if (!m) {
    const tr = /^(-?\d{1,2}(?:,\d+)?)\s*[;\s]\s*(-?\d{1,3}(?:,\d+)?)$/.exec(t);
    if (tr) m = [tr[0], tr[1].replace(',', '.'), tr[2].replace(',', '.')] as unknown as RegExpExecArray;
  }
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  return valid(lat, lng) ? { latitude: round6(lat), longitude: round6(lng) } : null;
}

const GOOGLE_HOST = /^(www\.|maps\.)?google\.(com|[a-z]{2}|com?\.[a-z]{2})$/;

/** Google Haritalar'a ait bir bağlantı mı (müşteriye "Haritada aç" diye gösterilebilir mi). */
export function isGoogleMapsUrl(u: URL): boolean {
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (u.username || u.password || u.port) return false;
  const host = u.hostname.toLowerCase();
  if (host === 'maps.app.goo.gl') return true;
  if (host === 'goo.gl') return u.pathname.startsWith('/maps');
  if (host === 'g.co') return u.pathname.startsWith('/kgs/');
  if (!GOOGLE_HOST.test(host)) return false;
  return host.startsWith('maps.') || u.pathname === '/maps' || u.pathname.startsWith('/maps/');
}

const isShort = (u: URL) => ['maps.app.goo.gl', 'goo.gl', 'g.co'].includes(u.hostname.toLowerCase());

/** Bağlantının içindeki koordinat: önce yerin işareti (!3d…!4d…), sonra sorgu, sonra harita merkezi (@…). */
export function coordsFromUrl(raw: string): { latitude: number; longitude: number } | null {
  let s = raw;
  try {
    s = decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    /* yarım kodlanmış bağlantı: olduğu gibi */
  }
  const num = '(-?\\d{1,3}\\.\\d+)';
  const tries = [
    new RegExp(`!3d${num}!4d${num}`),
    new RegExp(`[?&](?:q|query|ll|sll|center|destination|daddr)=(?:loc:)?\\s*${num}\\s*,\\s*${num}`),
    new RegExp(`/maps/(?:search|place|dir)/(?:[^/]*/)?\\s*${num}\\s*,\\s*${num}`),
    new RegExp(`@${num},${num}`),
  ];
  for (const re of tries) {
    const m = re.exec(s);
    if (m && valid(Number(m[1]), Number(m[2]))) return { latitude: round6(Number(m[1])), longitude: round6(Number(m[2])) };
  }
  return null;
}

/** /maps/place/Berber+Mehmet/@… → "Berber Mehmet" */
export function placeName(raw: string): string | null {
  const m = /\/maps\/place\/([^/@?]+)/.exec(raw);
  if (!m) return null;
  let name = m[1];
  try {
    name = decodeURIComponent(name.replace(/\+/g, ' '));
  } catch {
    return null;
  }
  name = name.trim();
  return name && !parseCoords(name.replace(/°/g, '')) && name.length <= 120 ? name : null;
}

/** Google'ın yer sayfasında harita önizlemesinin merkezi (kısa bağlantı koordinatsız bir adrese açıldıysa). */
function coordsFromPage(html: string): { latitude: number; longitude: number } | null {
  const m = /staticmap\?center=(-?\d{1,3}\.\d+)%2C(-?\d{1,3}\.\d+)/.exec(html) ?? /\[null,null,(-?\d{1,3}\.\d+),(-?\d{1,3}\.\d+)\]/.exec(html);
  return m && valid(Number(m[1]), Number(m[2])) ? { latitude: round6(Number(m[1])), longitude: round6(Number(m[2])) } : null;
}

export type FetchLike = (url: string, init: { redirect: 'manual'; signal: AbortSignal; headers: Record<string, string> }) => Promise<{
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

/** Berberin girdiği metinden konum. Bulunamazsa 422 (LOCATION_NOT_FOUND / MAPS_LINK_INVALID / MAPS_LINK_UNREACHABLE). */
export async function resolveMapsInput(input: string, fetchFn: FetchLike = fetch as unknown as FetchLike): Promise<MapsLocation> {
  const text = input.trim();
  const coords = parseCoords(text);
  if (coords) return { ...coords, mapsUrl: null, name: null };

  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new HttpError(422, 'MAPS_LINK_INVALID');
  }
  if (!isGoogleMapsUrl(url)) throw new HttpError(422, 'MAPS_LINK_INVALID');
  url.protocol = 'https:';
  const keep = url.href.length <= MAPS_URL_MAX ? url.href : null;

  const direct = coordsFromUrl(url.href);
  if (direct) return { ...direct, mapsUrl: keep, name: placeName(url.href) };

  // Kısa bağlantı ya da koordinatsız Google bağlantısı: yönlendirmeleri izle
  let current = url;
  let name: string | null = null;
  for (let hop = 0; hop < 6; hop++) {
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await fetchFn(current.href, {
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; RandevuKonum/1.0)', 'accept-language': 'tr' },
      });
    } catch {
      throw new HttpError(422, 'MAPS_LINK_UNREACHABLE');
    }
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (location) {
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        break;
      }
      // Çerez onayı sayfası: asıl adres "continue" içinde
      if (next.hostname === 'consent.google.com') {
        const cont = next.searchParams.get('continue');
        if (!cont) break;
        try {
          next = new URL(cont);
        } catch {
          break;
        }
      }
      if (!isGoogleMapsUrl(next) && !isShort(next)) break; // yalnızca Google'ın kendi adreslerine gidilir
      name = placeName(next.href) ?? name;
      const c = coordsFromUrl(next.href);
      if (c) return { ...c, mapsUrl: keep, name };
      current = next;
      continue;
    }
    if (res.status >= 200 && res.status < 300) {
      const html = (await res.text().catch(() => '')).slice(0, 2_000_000);
      const c = coordsFromPage(html);
      if (c) return { ...c, mapsUrl: keep, name };
    }
    break;
  }
  throw new HttpError(422, 'LOCATION_NOT_FOUND');
}

/** Kaydedilecek konum: sınırlar ve bağlantı yeniden denetlenir (istemciye güvenilmez). */
export function checkLocation(p: { latitude: number; longitude: number; mapsUrl?: string | null }) {
  if (!valid(p.latitude, p.longitude)) throw new HttpError(400, 'INVALID_LOCATION');
  let mapsUrl: string | null = null;
  if (p.mapsUrl) {
    let u: URL;
    try {
      u = new URL(p.mapsUrl);
    } catch {
      throw new HttpError(400, 'MAPS_LINK_INVALID');
    }
    if (u.protocol !== 'https:' || !isGoogleMapsUrl(u) || u.href.length > MAPS_URL_MAX) throw new HttpError(400, 'MAPS_LINK_INVALID');
    mapsUrl = u.href;
  }
  return { latitude: round6(p.latitude), longitude: round6(p.longitude), mapsUrl };
}
