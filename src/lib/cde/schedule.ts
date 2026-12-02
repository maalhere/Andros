// ============================================================================
// ANDROS — MENSAJES PROGRAMADOS (funciones puras, sin store ni red)
// La base oculta un mensaje a los demás hasta su `visible_at`
// (supabase/schema.sql §26). Aquí solo se valida la hora elegida, se separa lo
// pendiente propio de lo visible y se calcula cuándo volver a leer.
// ============================================================================

import type { ChatMessage } from "./chatModel";

/** Los mismos límites que la base. */
export const SCHEDULE_MAX_DAYS = 90;
export const SCHEDULE_MIN_MS = 60_000;
/** `setTimeout` admite como mucho 2^31 − 1 ms (~24,8 días). */
const MAX_TIMEOUT_MS = 2_147_483_647;
/** Margen tras la hora: el reloj del servidor manda. */
const REVEAL_MARGIN_MS = 750;
/** Si este equipo va adelantado, se reintenta con calma (nunca en bucle). */
const REVEAL_RETRY_MS = 5_000;

/** Hora en la que un mensaje se ve (los programados, la suya). */
export function shownAt(message: Pick<ChatMessage, "visibleAt" | "createdAt">): number {
  return Date.parse(message.visibleAt) || Date.parse(message.createdAt) || 0;
}

export function isScheduled(message: Pick<ChatMessage, "visibleAt" | "createdAt">, now: number): boolean {
  return shownAt(message) > now;
}

/** Separa lo visible de lo propio que aún no llega a su hora. */
export function splitScheduled(
  messages: readonly ChatMessage[],
  now: number
): { visible: ChatMessage[]; scheduled: ChatMessage[] } {
  const visible: ChatMessage[] = [];
  const scheduled: ChatMessage[] = [];
  for (const message of messages) (isScheduled(message, now) ? scheduled : visible).push(message);
  return { visible, scheduled };
}

/** Valor de `<input type="datetime-local">` (hora local) para una fecha. */
export function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Hora elegida → ISO, o el motivo por el que no vale. */
export function parseSchedule(value: string, now: number): { iso: string } | { error: string } {
  const at = value ? new Date(value).getTime() : Number.NaN;
  if (!Number.isFinite(at)) return { error: "Elige el día y la hora." };
  if (at < now + SCHEDULE_MIN_MS) return { error: "Elige una hora futura (al menos un minuto)." };
  if (at > now + SCHEDULE_MAX_DAYS * 86_400_000) {
    return { error: `Como máximo, ${SCHEDULE_MAX_DAYS} días de antelación.` };
  }
  return { iso: new Date(at).toISOString() };
}

/** Cuánto esperar antes de volver a leer el chat, o `null` si no hay nada programado. */
export function revealDelay(nextAt: string | null, now: number): number | null {
  const at = nextAt ? Date.parse(nextAt) : Number.NaN;
  if (!Number.isFinite(at)) return null;
  return at <= now ? REVEAL_RETRY_MS : Math.min(at - now + REVEAL_MARGIN_MS, MAX_TIMEOUT_MS);
}

/** «vie, 5 dic, 09:00» */
export function formatSchedule(iso: string): string {
  return new Date(iso).toLocaleString("es", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}
