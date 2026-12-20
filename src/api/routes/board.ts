/**
 * Canlı sıra ekranı uç noktaları: tezgâh tableti (butonlu) ve salona dönük TV (yalnızca gösterim).
 *
 *  POST   /board/setup                       dükkân sahibinin e-posta + şifresiyle bu cihazı ekran yap
 *  POST   /board/pairing                     TV: kodla eşleştirme başlat → { code, token, expiresAt }
 *  GET    /board/pairing                     TV: eşleştirme durumu (Bearer: TV'nin belirteci)
 *  POST   /board/pairing/claim               tezgâh: TV'de görünen kodu gir → TV cihazı açılır
 *  GET    /board/me                          bu cihaz ve dükkân
 *  DELETE /board/me                          bu cihazın bağlantısını kaldır
 *  GET    /board/devices                     tezgâh: bağlı ekranlar
 *  POST   /board/devices/:id/revoke          tezgâh: bir ekranın bağlantısını kaldır
 *  GET    /board                             günün sırası (TV'de isimler maskeli, telefon yok)
 *  PATCH  /board/appointments/:id/status     tezgâh: Geldi / İşleme Al / Tamamla / Gelmedi
 *  POST   /board/appointments/:id/undo       tezgâh: son değişikliği geri al (10 sn)
 *  POST   /board/appointments/:id/move       tezgâh: gelmiş müşteriyi boş koltuğa al ve başlat
 *  POST   /board/walk-ins                    tezgâh: kapıdan gelen müşteri (hemen koltuğa ya da sıraya)
 *  POST   /board/chairs                      tezgâh: koltuk (çalışan) ekle
 *  GET    /board/stream                      anlık güncellemeler (Server-Sent Events)
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { businessBounds, businessDate } from '../../availability';
import { actionsFor, buildBoard, maskName } from '../../queue';
import { changeStatus, undoStatus } from '../../queue.service';
import { addChair, addWalkIn, moveToChair } from '../../walkin.service';
import { shopTails } from '../../calendar.service';
import { boardLayout } from '../../board-layout';
import { normalizeTrMobile } from '../phone';
import { forShop, inOrder } from '../../tenant';
import { DUMMY_HASH, verifyPassword } from '../auth';
import type { Deps } from '../context';
import { nowOf } from '../context';
import { newDeviceToken, newPairingCode, requireBoard, sha256 } from '../device';
import type { BoardAuth } from '../device';
import { HttpError } from '../errors';
import { openEventStream } from '../sse';
import { bearer } from '../auth';

const PAIRING_TTL_MS = 10 * 60_000;
const MAX_OPEN_PAIRINGS = 500;
const CLAIM_FAILS = { max: 10, windowMs: 10 * 60_000 };

const Scope = z.enum(['BOARD_COUNTER', 'BOARD_TV']);
const DeviceName = z.string().trim().min(1).max(60);
const Id = z.object({ id: z.uuid() });

export function boardRoutes(d: Deps) {
  // Kod denemelerini sınırla: bir dükkân 10 dakikada en fazla 10 yanlış kod girebilir.
  const claimFails = new Map<string, number[]>();

  return async (f: FastifyInstance) => {
    // ───────────────────────── kurulum ve eşleştirme ─────────────────────────

    f.post('/board/setup', async (req, reply) => {
      const body = z
        .object({ email: z.email().max(200), password: z.string().min(1).max(200), scope: Scope, name: DeviceName })
        .parse(req.body);
      const email = body.email.trim().toLowerCase();
      const user = await d.system.user.findUnique({ where: { email } });
      const ok = await verifyPassword(body.password, user?.passwordHash ?? DUMMY_HASH);
      if (!user || !ok || !user.isActive || !user.shopId) throw new HttpError(401, 'INVALID_CREDENTIALS');
      if (user.role !== 'OWNER') throw new HttpError(403, 'OWNER_REQUIRED');
      const token = newDeviceToken();
      const shopId = user.shopId;
      const device = await forShop(d.app, shopId).run(async (tx) => {
        const dev = await tx.device.create({ data: { shopId, name: body.name, scope: body.scope, tokenHash: sha256(token) } });
        await tx.auditLog.create({ data: { shopId, actorId: user.id, action: 'device.setup', entity: 'Device', entityId: dev.id, data: { scope: dev.scope } } });
        return dev;
      });
      return reply.code(201).send({ token, device: { id: device.id, name: device.name, scope: device.scope } });
    });

    f.post('/board/pairing', async (_req, reply) => {
      const now = nowOf(d);
      await d.system.devicePairing.deleteMany({ where: { expiresAt: { lt: now } } });
      const open = await d.system.devicePairing.count({ where: { deviceId: null } });
      if (open >= MAX_OPEN_PAIRINGS) throw new HttpError(429, 'TOO_MANY_PAIRINGS');
      const token = newDeviceToken();
      const expiresAt = new Date(+now + PAIRING_TTL_MS);
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = newPairingCode();
        try {
          await d.system.devicePairing.create({ data: { codeHash: sha256(code), tokenHash: sha256(token), expiresAt } });
          return reply.code(201).send({ code, token, expiresAt });
        } catch (e) {
          if ((e as { code?: string }).code !== 'P2002') throw e; // aynı kod açık bir eşleştirmede var: yenisini dene
        }
      }
      throw new HttpError(503, 'PAIRING_BUSY');
    });

    f.get('/board/pairing', async (req) => {
      const token = bearer(req.headers.authorization);
      if (!token) throw new HttpError(401, 'UNAUTHORIZED');
      const p = await d.system.devicePairing.findUnique({ where: { tokenHash: sha256(token) } });
      if (p?.deviceId) return { status: 'PAIRED' };
      if (!p || p.expiresAt <= nowOf(d)) throw new HttpError(404, 'PAIRING_EXPIRED');
      return { status: 'PENDING', expiresAt: p.expiresAt };
    });

    f.post('/board/pairing/claim', async (req, reply) => {
      const b = await requireBoard(d, req, ['BOARD_COUNTER']);
      const body = z.object({ code: z.string().trim().regex(/^\d{3}\s?\d{3}$/), name: DeviceName.default('Salon ekranı') }).parse(req.body);
      const now = nowOf(d);
      const fails = (claimFails.get(b.shopId) ?? []).filter((t) => +now - t < CLAIM_FAILS.windowMs);
      if (fails.length >= CLAIM_FAILS.max) throw new HttpError(429, 'TOO_MANY_ATTEMPTS');
      const fail = () => {
        claimFails.set(b.shopId, [...fails, +now]);
        return new HttpError(404, 'PAIRING_NOT_FOUND');
      };
      const p = await d.system.devicePairing.findUnique({ where: { codeHash: sha256(body.code.replace(/\s/g, '')) } });
      if (!p || p.deviceId || p.expiresAt <= now) throw fail();
      // Eşleştirme kaydı dükkândan bağımsız olduğu için tek transaction sistem istemcisiyle yapılır;
      // cihaz, oturumdaki dükkâna (b.shopId) açılır.
      const device = await d.system.$transaction(async (tx) => {
        const taken = await tx.devicePairing.updateMany({ where: { id: p.id, deviceId: null, expiresAt: { gt: now } }, data: { claimedAt: now, shopId: b.shopId } });
        if (taken.count === 0) return null;
        const dev = await tx.device.create({ data: { shopId: b.shopId, name: body.name, scope: 'BOARD_TV', tokenHash: p.tokenHash } });
        await tx.devicePairing.update({ where: { id: p.id }, data: { deviceId: dev.id } });
        await tx.auditLog.create({
          data: { shopId: b.shopId, actorId: b.userId, action: 'device.pair', entity: 'Device', entityId: dev.id, data: { scope: dev.scope, by: b.deviceId } },
        });
        return dev;
      });
      if (!device) throw fail();
      return reply.code(201).send({ device: { id: device.id, name: device.name, scope: device.scope } });
    });

    // ───────────────────────── cihaz ─────────────────────────

    f.get('/board/me', async (req) => {
      const b = await requireBoard(d, req);
      return b.db.run(async (tx) => {
        const shop = await tx.shop.findUniqueOrThrow({ where: { id: b.shopId }, select: { name: true, slug: true, shortCode: true, timezone: true, logoUrl: true } });
        const device = b.deviceId ? await tx.device.findUniqueOrThrow({ where: { id: b.deviceId }, select: { id: true, name: true, scope: true } }) : null;
        return { device, scope: b.scope, shop };
      });
    });

    f.delete('/board/me', async (req, reply) => {
      const b = await requireBoard(d, req);
      if (b.deviceId) await revoke(b, b.deviceId);
      return reply.code(204).send();
    });

    f.get('/board/devices', async (req) => {
      const b = await requireBoard(d, req, ['BOARD_COUNTER']);
      const rows = await b.db.run((tx) =>
        tx.device.findMany({ where: { revokedAt: null }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, scope: true, lastSeenAt: true, createdAt: true, screen: true } }),
      );
      return { devices: rows.map((r) => ({ ...r, current: r.id === b.deviceId })) };
    });

    f.post('/board/devices/:id/revoke', async (req, reply) => {
      const b = await requireBoard(d, req, ['BOARD_COUNTER']);
      const { id } = Id.parse(req.params);
      if (!(await revoke(b, id))) throw new HttpError(404, 'NOT_FOUND');
      return reply.code(204).send();
    });

    async function revoke(b: BoardAuth, deviceId: string): Promise<boolean> {
      return b.db.run(async (tx) => {
        const r = await tx.device.updateMany({ where: { id: deviceId, revokedAt: null }, data: { revokedAt: nowOf(d) } });
        if (r.count > 0) {
          await tx.auditLog.create({ data: { shopId: b.shopId, actorId: b.userId, action: 'device.revoke', entity: 'Device', entityId: deviceId, data: { by: b.deviceId } } });
        }
        return r.count > 0;
      });
    }

    // ───────────────────────── günün sırası ─────────────────────────

    f.get('/board', async (req) => {
      const b = await requireBoard(d, req);
      const now = nowOf(d);
      const tv = b.scope === 'BOARD_TV';
      return b.db.run(async (tx) => {
        const shop = await tx.shop.findUniqueOrThrow({ where: { id: b.shopId }, select: { name: true, slug: true, shortCode: true, timezone: true, logoUrl: true } });
        // İş günü: dükkân gece yarısından sonra da açıksa (Cumartesi 09:00–00:30) o saatler hâlâ "bugün"dür
        const tails = await shopTails(tx);
        const date = businessDate(+now, shop.timezone, tails);
        const { start, end } = businessBounds(date, shop.timezone, tails);
        const [staff, rows, services, links] = await inOrder(
          () => tx.staff.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, color: true } }),
          () => tx.appointment.findMany({
            // Bugünün randevuları + dünden "işlemde" kalmış (tamamlanmayı unutulmuş) olanlar
            where: { status: { not: 'CANCELED' }, OR: [{ startsAt: { gte: new Date(start), lt: new Date(end) } }, { status: 'IN_PROGRESS' }] },
            orderBy: { startsAt: 'asc' },
            include: { customer: { select: { name: true, phone: true } } },
          }),
          // Tezgâh: kapıdan gelen müşteri için hizmetler ve hangi çalışanın verdiği (boş liste = herkes)
          () => (tv ? Promise.resolve([]) : tx.service.findMany({ where: { isActive: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], select: { id: true, name: true, durationMin: true, priceMinor: true } })),
          () => (tv ? Promise.resolve([]) : tx.staffService.findMany({ select: { serviceId: true, staffId: true } })));
        const byId = new Map(rows.map((r) => [r.id, r]));
        const board = buildBoard(
          rows.map((r) => ({ id: r.id, staffId: r.staffId, status: r.status, startsAt: +r.startsAt, durationMin: r.durationMin, startedAt: r.startedAt ? +r.startedAt : null })),
          +now,
        );
        // Salon ekranı müşterinin tam adını ve telefonunu hiç almaz (yalnızca "Ahmet Y.")
        const view = (id: string) => {
          const r = byId.get(id)!;
          const common = {
            id: r.id,
            staffId: r.staffId,
            status: r.status,
            startsAt: r.startsAt,
            durationMin: r.durationMin,
            startedAt: r.startedAt,
            serviceName: r.serviceName,
            customerName: tv ? maskName(r.customer.name) : r.customer.name,
          };
          return tv
            ? common
            : { ...common, serviceId: r.serviceId, phone: r.customer.phone, note: r.note, source: r.source, revision: r.revision, statusChangedAt: r.statusChangedAt, actions: actionsFor(r.status) };
        };
        return {
          now,
          date,
          scope: b.scope,
          shop,
          staff,
          inChair: board.inChair.map((a) => ({ ...view(a.id), estimatedEnd: new Date(a.estimatedEnd), overrunMin: a.overrunMin })),
          queue: board.queue.map((a) => ({ ...view(a.id), estimatedStart: new Date(a.estimatedStart), delayMin: a.delayMin })),
          done: tv ? [] : board.done.slice(0, 30).map((a) => view(a.id)),
          doneCount: board.done.length,
          ...(tv
            ? { layout: await boardLayout(d.system) } // salon ekranı: Süper Admin'in çözünürlüğe göre görünüm profilleri
            : {
                services: services.map((s) => {
                  const who = links.filter((l) => l.serviceId === s.id).map((l) => l.staffId);
                  return { ...s, staffIds: who.length ? who : null };
                }),
              }),
        };
      });
    });

    const StatusBody = z.object({
      action: z.enum(['CHECK_IN', 'START', 'COMPLETE', 'NO_SHOW']),
      revision: z.number().int().min(0),
      completeCurrent: z.boolean().optional(),
    });

    f.patch('/board/appointments/:id/status', async (req) => {
      const b = await requireBoard(d, req, ['BOARD_COUNTER']);
      const { id } = Id.parse(req.params);
      const body = StatusBody.parse(req.body);
      return changeStatus(b.db, { appointmentId: id, ...body, actorId: b.userId, deviceId: b.deviceId });
    });

    f.post('/board/appointments/:id/undo', async (req) => {
      const b = await requireBoard(d, req, ['BOARD_COUNTER']);
      const { id } = Id.parse(req.params);
      const body = z.object({ revision: z.number().int().min(0) }).parse(req.body);
      return undoStatus(b.db, { appointmentId: id, revision: body.revision, actorId: b.userId, deviceId: b.deviceId });
    });

    // Gelmiş müşteriyi boş koltuğa al (başka çalışanı bekliyordu) ve işlemi başlat
    f.post('/board/appointments/:id/move', async (req) => {
      const b = await requireBoard(d, req, ['BOARD_COUNTER']);
      const { id } = Id.parse(req.params);
      const body = z.object({ staffId: z.uuid(), revision: z.number().int().min(0) }).parse(req.body);
      return moveToChair(b.db, { appointmentId: id, ...body, actorId: b.userId, deviceId: b.deviceId, now: nowOf(d) });
    });

    // Kapıdan gelen müşteri: ad (telefon isteğe bağlı), hizmet, koltuk; hemen başla ya da sıraya ekle
    f.post('/board/walk-ins', async (req, reply) => {
      const b = await requireBoard(d, req, ['BOARD_COUNTER']);
      const body = z
        .object({
          name: z.string().trim().min(2).max(80),
          phone: z.string().trim().max(20).optional().default(''),
          serviceId: z.uuid(),
          staffId: z.uuid(),
          start: z.enum(['now', 'queue']),
        })
        .parse(req.body);
      const phone = body.phone ? normalizeTrMobile(body.phone) : null;
      if (body.phone && !phone) throw new HttpError(400, 'INVALID_PHONE');
      const r = await addWalkIn(b.db, { ...body, phone, actorId: b.userId, deviceId: b.deviceId, now: nowOf(d) });
      return reply.code(201).send(r);
    });

    // Koltuk (çalışan) ekle: bütün hizmetleri verir, dükkân saatlerinde çalışır; plan sınırı geçerli
    f.post('/board/chairs', async (req, reply) => {
      const b = await requireBoard(d, req, ['BOARD_COUNTER']);
      // Dükkânın tableti (sahibi kurdu) ya da sahibin panel girişi; çalışan girişi koltuk açamaz
      if (b.role === 'STAFF') throw new HttpError(403, 'OWNER_REQUIRED');
      const body = z.object({ name: z.string().trim().min(2).max(40) }).parse(req.body);
      const r = await addChair(b.db, { name: body.name, actorId: b.userId, now: nowOf(d) });
      return reply.code(201).send(r);
    });

    // ───────────────────────── anlık güncellemeler ─────────────────────────
    //
    // Olay yalnızca "bir şey değişti" der; ekran güncel listeyi GET /board ile çeker. Böylece TV hiçbir
    // zaman maskelenmemiş veri almaz ve kaçan olay olsa bile ekran doğru kalır.
    f.get('/board/stream', async (req, reply) => {
      const b = await requireBoard(d, req);
      // Yeni randevu, iptal, durum değişikliği, kapatma… hepsi sırayı etkileyebilir; ayrıntı gönderilmez.
      openEventStream(d, req, reply, b.shopId);
    });
  };
}
