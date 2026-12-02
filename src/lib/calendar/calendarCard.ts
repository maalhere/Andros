// ============================================================================
// ANDROS — FICHA «CALENDARIO» (`calendar-node`): funciones puras
//   · Solo se guardan los eventos PROPIOS. Los de las demás fichas (fechas,
//     cronogramas, notas) se derivan en vivo con `extractCalendarEvents()`, así
//     que nunca hay una copia que se quede vieja.
//   · Las fechas son días locales `YYYY-MM-DD`, sin zona horaria.
// ============================================================================

import type { CalendarCardPayload, CalendarOwnEvent, EngineeringNodeData } from "@/types/workspace";
import { cardAppearance } from "@/lib/canvas/cardColors";
import { isRestrictedCard } from "@/lib/access/cardAccess";
import {
  CALENDAR_EVENT_TYPES,
  formatEventDate,
  formatEventTime,
  formatIsoDate,
  isValidDate,
  type CalendarEvent,
} from "./extractEvents";
import { addDays } from "./ics";

export const CALENDAR_CODE_TAG = "CALENDARIO";
export const CALENDAR_MAX_EVENTS = 300;
/** La ficha muestra más hitos que el panel de sincronización. */
export const CALENDAR_CARD_LIMIT = 1000;
export const EVENT_TITLE_MAX = 120;
export const EVENT_NOTES_MAX = 400;

export function createCalendarPayload(): CalendarCardPayload {
  return { events: [] };
}

// ----------------------------------------------------------------------------
// Validación
// ----------------------------------------------------------------------------

export interface EventDraft {
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  notes: string;
}

export type EventDraftErrors = Partial<Record<"title" | "date" | "startTime" | "endTime", string>>;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isIsoDay(value: unknown): value is string {
  const m = typeof value === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  return m !== null && isValidDate({ year: Number(m[1]), month: Number(m[2]), day: Number(m[3]) });
}

/** Errores por campo (validación en línea). Vacío = se puede guardar. */
export function validateEventDraft(draft: EventDraft): EventDraftErrors {
  const errors: EventDraftErrors = {};
  if (!draft.title.trim()) errors.title = "Escribe un título.";
  if (!isIsoDay(draft.date)) errors.date = "Elige una fecha válida.";
  if (draft.startTime && !TIME.test(draft.startTime)) errors.startTime = "Hora no válida.";
  if (draft.endTime && !TIME.test(draft.endTime)) errors.endTime = "Hora no válida.";
  else if (draft.endTime && !draft.startTime) errors.startTime = "Falta la hora de inicio.";
  else if (draft.endTime && draft.endTime === draft.startTime) errors.endTime = "Debe ser distinta de la de inicio.";
  return errors;
}

export function eventFromDraft(draft: EventDraft, id: string): CalendarOwnEvent {
  const notes = draft.notes.trim().slice(0, EVENT_NOTES_MAX);
  return {
    id,
    title: draft.title.replace(/\s+/g, " ").trim().slice(0, EVENT_TITLE_MAX),
    date: draft.date,
    startTime: draft.startTime || null,
    endTime: draft.startTime && draft.endTime ? draft.endTime : null,
    ...(notes ? { notes } : {}),
  };
}

export function draftFromEvent(event: CalendarOwnEvent): EventDraft {
  return {
    title: event.title,
    date: event.date,
    startTime: event.startTime ?? "",
    endTime: event.endTime ?? "",
    notes: event.notes ?? "",
  };
}

/** Valida una ficha leída de la nube, de la sala o de un .andros.zip. */
export function sanitizeCalendarCard(raw: unknown): CalendarCardPayload {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const seen = new Set<string>();
  const events: CalendarOwnEvent[] = [];
  for (const item of Array.isArray(r.events) ? r.events : []) {
    if (!item || typeof item !== "object") continue;
    const e = item as Record<string, unknown>;
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    const id = text(e.id).slice(0, 80);
    const draft: EventDraft = {
      title: text(e.title),
      date: text(e.date),
      startTime: TIME.test(text(e.startTime)) ? text(e.startTime) : "",
      endTime: TIME.test(text(e.endTime)) ? text(e.endTime) : "",
      notes: text(e.notes),
    };
    if (!id || seen.has(id) || !draft.title.trim() || !isIsoDay(draft.date)) continue;
    seen.add(id);
    events.push(eventFromDraft(draft, id));
    if (events.length >= CALENDAR_MAX_EVENTS) break;
  }
  return { events, ...cardAppearance(raw) };
}

// ----------------------------------------------------------------------------
// Meses y agenda
// ----------------------------------------------------------------------------

export function isoDayOf(date: Date): string {
  return formatIsoDate({ year: date.getFullYear(), month: date.getMonth() + 1, day: date.getDate() });
}

export const monthOf = (day: string): string => day.slice(0, 7);

export function shiftMonth(month: string, delta: number): string {
  const [year, m] = month.split("-").map(Number);
  const date = new Date(Date.UTC(year, m - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

export function monthLabel(month: string): string {
  const [year, m] = month.split("-").map(Number);
  const text = new Date(year, m - 1, 1).toLocaleDateString("es", { month: "long", year: "numeric" });
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const WEEKDAYS: readonly { short: string; long: string }[] = [
  { short: "lun", long: "lunes" },
  { short: "mar", long: "martes" },
  { short: "mié", long: "miércoles" },
  { short: "jue", long: "jueves" },
  { short: "vie", long: "viernes" },
  { short: "sáb", long: "sábado" },
  { short: "dom", long: "domingo" },
];

/** Semanas completas (lunes a domingo) que cubren el mes `YYYY-MM`. */
export function monthWeeks(month: string): string[][] {
  const [year, m] = month.split("-").map(Number);
  const first = `${month}-01`;
  // getUTCDay: 0 = domingo → se convierte a 0 = lunes.
  const lead = (new Date(Date.UTC(year, m - 1, 1)).getUTCDay() + 6) % 7;
  const daysInMonth = new Date(Date.UTC(year, m, 0)).getUTCDate();
  const total = Math.ceil((lead + daysInMonth) / 7) * 7;
  const days = Array.from({ length: total }, (_, i) => addDays(first, i - lead));
  return Array.from({ length: total / 7 }, (_, w) => days.slice(w * 7, w * 7 + 7));
}

export function eventsByDay(events: readonly CalendarEvent[]): Map<string, CalendarEvent[]> {
  const map = new Map<string, CalendarEvent[]>();
  for (const event of events) {
    const list = map.get(event.date);
    if (list) list.push(event);
    else map.set(event.date, [event]);
  }
  return map;
}

/** Agenda agrupada por día: desde hoy o, con `past`, lo anterior (lo más reciente primero). */
export function agenda(
  events: readonly CalendarEvent[],
  today: string,
  past = false
): { date: string; events: CalendarEvent[] }[] {
  const groups = [...eventsByDay(events.filter((e) => (past ? e.date < today : e.date >= today)))]
    .map(([date, list]) => ({ date, events: list }))
    .sort((a, b) => a.date.localeCompare(b.date));
  return past ? groups.reverse() : groups;
}

/**
 * Fichas que aportan fechas a un calendario: las suyas propias y las de las
 * demás, salvo las restringidas (sus fechas no salen de la ficha).
 */
export function calendarSources(nodes: readonly EngineeringNodeData[], calendarId: string): EngineeringNodeData[] {
  return nodes.filter((n) => CALENDAR_EVENT_TYPES.has(n.type) && (n.id === calendarId || !isRestrictedCard(n)));
}

/** Evento propio de ESTA ficha al que corresponde un hito, o `null` si viene de otra. */
export function ownEventOf(event: CalendarEvent, nodeId: string, data: CalendarCardPayload): CalendarOwnEvent | null {
  if (event.nodeId !== nodeId) return null;
  return data.events.find((e) => event.id === `${nodeId}:${e.id}`) ?? null;
}

/** «sáb, 28 nov 2026 · 18:30–20:00 — Cena» */
export function eventLine(event: Pick<CalendarEvent, "date" | "startTime" | "endTime" | "title">): string {
  return `${formatEventDate(event.date)} · ${formatEventTime(event)} — ${event.title}`;
}

/** Eventos propios como texto para la IA (los de otras fichas llegan por sus propios cables). */
export function serializeCalendar(node: Extract<EngineeringNodeData, { type: "calendar-node" }>): string {
  const events = sortedOwnEvents(node.calendarData);
  if (events.length === 0) return `Calendario «${node.title}»: sin eventos propios.`;
  return [
    `Calendario «${node.title}» · ${events.length} eventos propios`,
    ...events.map((e) => `- ${e.date} ${formatEventTime(e)} — ${e.title}${e.notes ? ` (${e.notes})` : ""}`),
  ].join("\n");
}

export function sortedOwnEvents(data: CalendarCardPayload): CalendarOwnEvent[] {
  return [...data.events].sort((a, b) =>
    `${a.date} ${a.startTime ?? "00:00"}`.localeCompare(`${b.date} ${b.startTime ?? "00:00"}`)
  );
}
