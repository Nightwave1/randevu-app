import { useState } from 'react';
import { defaultCalendarTarget, openCalendar } from './calendar';
import type { CalendarEvent } from './calendar';
import { CalendarIcon } from './ui';

/** "Takvime ekle": Android'de Google Takvim, iPhone'da Takvim uygulaması; bilgisayarda hangisi olduğu sorulur. */
export function CalendarButton({ event }: { event: CalendarEvent }) {
  const [menu, setMenu] = useState(false);
  const target = defaultCalendarTarget();
  return (
    <>
      <button
        type="button"
        className="btn btn-secondary"
        aria-expanded={target ? undefined : menu}
        onClick={() => (target ? openCalendar(target, event) : setMenu((m) => !m))}
      >
        <CalendarIcon /> Takvime ekle
      </button>
      {menu && (
        <div className="cal-menu" role="group" aria-label="Hangi takvime?">
          <button type="button" className="btn btn-secondary btn-small" onClick={() => openCalendar('google', event)}>
            Google Takvim
          </button>
          <button type="button" className="btn btn-secondary btn-small" onClick={() => openCalendar('ics', event)}>
            Apple / Outlook (.ics)
          </button>
        </div>
      )}
    </>
  );
}
