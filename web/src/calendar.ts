// "Takvime ekle": telefona göre çalışan yol.
//  • Android: Google Takvim "etkinlik ekle" sayfası (Android'deki Google Takvim .ics dosyasını açmaz; indirilen dosya
//    İndirilenler'de kalırdı).
//  • iPhone / iPad: takvim dosyası sunucudan açılır; Safari "Takvime Ekle" penceresini gösterir (sayfada üretilip
//    indirilen dosyayı Safari çoğu zaman Dosyalar'a kaydetmeyi sorar).
//  • Bilgisayar: seçim (Google Takvim ya da .ics ile Outlook / Apple Takvim).
import { isAndroid, isIos } from './install';

export interface CalendarEvent {
  manageToken: string;
  title: string;
  startsAt: string;
  endsAt: string;
  location: string | null;
  details: string;
}

export type CalendarTarget = 'google' | 'ics';

const gStamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

export function googleCalendarUrl(e: CalendarEvent): string {
  const q = new URLSearchParams({ action: 'TEMPLATE', text: e.title, dates: `${gStamp(e.startsAt)}/${gStamp(e.endsAt)}`, details: e.details });
  if (e.location) q.set('location', e.location);
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

export const icsUrl = (token: string) => `/public/appointments/${encodeURIComponent(token)}/calendar.ics`;

/** Bu cihazda doğrudan gidilecek takvim; null ise kullanıcıya sorulur (bilgisayar). */
export function defaultCalendarTarget(): CalendarTarget | null {
  if (isIos()) return 'ics';
  if (isAndroid()) return 'google';
  return null;
}

export function openCalendar(target: CalendarTarget, e: CalendarEvent) {
  if (target === 'google') {
    window.open(googleCalendarUrl(e), '_blank', 'noopener');
    return;
  }
  location.href = icsUrl(e.manageToken);
}
