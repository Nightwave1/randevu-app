// Google Haritalar bağlantıları (Maps URLs: anahtar gerekmez). Telefonda Google Haritalar uygulaması yüklüyse orada açılır.
import type { ShopLocation } from './api';

export function mapsLinks(location: ShopLocation | null, address: string | null) {
  const target = location ? `${location.latitude},${location.longitude}` : (address ?? '').trim();
  if (!target) return null;
  const q = encodeURIComponent(target);
  return {
    /** Yol tarifi: bulunduğu yerden dükkâna */
    directions: `https://www.google.com/maps/dir/?api=1&destination=${q}`,
    /** Dükkânın Google'daki sayfası (berber bağlantı verdiyse) ya da haritada işaret */
    open: location?.mapsUrl ?? `https://www.google.com/maps/search/?api=1&query=${q}`,
    /** Sayfaya gömülü küçük harita (yalnızca koordinat varsa) */
    embed: location ? `https://maps.google.com/maps?q=${q}&z=16&hl=tr&output=embed` : null,
  };
}
