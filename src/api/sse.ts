/**
 * Server-Sent Events: bir dükkânın değişikliklerini açık ekranlara iletir.
 * Olay yalnızca "değişti" der (ayrıntı yok); ekran güncel veriyi kendi uç noktasından çeker.
 * Sunucu düzenli "ping" gönderir; istemci bir süre hiç veri alamazsa bağlantıyı ölü sayıp yeniden bağlanır.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { RealtimeEvent } from '../realtime';
import type { Deps } from './context';

export const HEARTBEAT_MS = 10_000; // ekran 25 sn hiç veri alamazsa bağlantıyı yeniler

export function openEventStream(d: Deps, req: FastifyRequest, reply: FastifyReply, shopId: string, accept: (e: RealtimeEvent) => boolean = () => true) {
  reply.hijack();
  const res = reply.raw;
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no', // nginx arabelleğe almasın
  });
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  res.write('retry: 5000\n\n'); // tarayıcının EventSource'u koparsa 5 sn sonra yeniden dener
  send('ready', { live: Boolean(d.realtime) });
  const unsubscribe = d.realtime?.subscribe(shopId, (e) => {
    if (e.type === 'resync' || accept(e)) send('change', { type: e.type });
  });
  const ping = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
  const close = () => {
    clearInterval(ping);
    unsubscribe?.();
  };
  req.raw.on('close', close);
  res.on('error', close);
}
