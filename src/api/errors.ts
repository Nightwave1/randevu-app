/**
 * Hata → HTTP yanıtı eşlemesi. Yanıt gövdesi her zaman { error: KOD, message?, ... } biçimindedir;
 * istemci (PWA, panel) KOD'a göre davranır, mesajı kullanıcıya göstermez.
 */
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';
import { NotCancellableError, SlotUnavailableError } from '../calendar.service';
import { AnotherInProgressError, StaleRevisionError, UndoExpiredError } from '../queue.service';
import { TransitionError } from '../queue';
import { TenantError } from '../tenant';

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra?: Record<string, unknown>;
  constructor(status: number, code: string, extra?: Record<string, unknown>) {
    super(code);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** Prisma'nın sürücü hatasındaki PostgreSQL kodu (örn. 42501, 23P01). Mesaj dili değişse de kod değişmez. */
function pgCode(err: unknown): string | null {
  const m = /Code: `([0-9A-Z]{5})`/.exec(String((err as Error)?.message ?? ''));
  return m ? m[1] : null;
}

export function errorHandler(err: FastifyError | Error, req: FastifyRequest, reply: FastifyReply) {
  const send = (status: number, code: string, extra?: Record<string, unknown>) => reply.status(status).send({ error: code, ...extra });

  if (err instanceof HttpError) {
    if (err.status === 429 && typeof err.extra?.retryAfterSec === 'number') reply.header('retry-after', String(err.extra.retryAfterSec));
    return send(err.status, err.code, err.extra);
  }
  if (err instanceof ZodError) return send(400, 'VALIDATION', { issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
  if (err instanceof SlotUnavailableError) return send(409, 'SLOT_UNAVAILABLE');
  if (err instanceof NotCancellableError) return send(409, 'NOT_CANCELLABLE');
  if (err instanceof StaleRevisionError) return send(409, 'STALE_REVISION');
  if (err instanceof UndoExpiredError) return send(409, 'UNDO_EXPIRED');
  if (err instanceof AnotherInProgressError) return send(409, 'ANOTHER_IN_PROGRESS', { current: err.current });
  if (err instanceof TransitionError) return send(422, 'INVALID_TRANSITION', { from: err.from, action: err.action });
  if (err instanceof TenantError) return send(404, 'NOT_FOUND');
  if (err instanceof RangeError) return send(400, 'VALIDATION', { message: err.message });

  const prismaCode = (err as { code?: unknown }).code;
  if (prismaCode === 'P2025') return send(404, 'NOT_FOUND');
  if (prismaCode === 'P2002') return send(409, 'CONFLICT');
  const pg = pgCode(err);
  if (pg === '42501') return send(403, 'FORBIDDEN'); // RLS: başka dükkânın verisi
  if (pg === '23P01') return send(409, 'SLOT_UNAVAILABLE'); // veritabanı çift randevuyu engelledi

  const fe = err as FastifyError;
  if (fe.validation) return send(400, 'VALIDATION', { message: fe.message });
  if (fe.statusCode && fe.statusCode >= 400 && fe.statusCode < 500) return send(fe.statusCode, fe.code ?? 'BAD_REQUEST');

  req.log.error(err);
  return send(500, 'INTERNAL');
}
