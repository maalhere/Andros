// ============================================================================
// ANDROS — «MIENTRAS NO ESTABAS»: MODELO (funciones puras, sin store ni red)
// Actividad de las fichas + mensajes del chat → texto para la IA, y la respuesta
// de la IA → puntos validados. Cada punto debe citar algo que de verdad se le
// envió: los que no citan nada se descartan.
// ============================================================================

import { ACTIVITY_RETENTION_DAYS, changeLabel, changeValues, type ActivityEntry } from "./activityModel";
import type { ChatMessage } from "@/lib/cde/chatModel";
import { shownAt } from "@/lib/cde/schedule";
import type { OracleIssue } from "@/types/oracle";

export const WHILE_AWAY_MAX_ACTIVITY = 60;
export const WHILE_AWAY_MAX_MESSAGES = 60;
export const WHILE_AWAY_MAX_POINTS = 6;
export const WHILE_AWAY_MAX_CHARS = 11_000;

export interface WhileAwayPoint {
  text: string;
  /** Ficha a la que lleva, si la hay. */
  nodeId: string | null;
  /** Viene (también) de un mensaje del chat. */
  fromChat: boolean;
}

export interface WhileAwaySummary {
  headline: string;
  points: WhileAwayPoint[];
}

export interface WhileAwayCounts {
  cards: number;
  messages: number;
}

export type WhileAwayResponse =
  | { ok: true; since: string | null; counts: WhileAwayCounts; summary: WhileAwaySummary | null; model?: string }
  | { ok: false; issue: OracleIssue };

const DAY_MS = 86_400_000;

/**
 * Desde cuándo resumir. `lastSeen` es `space_visits.last_seen_at`, que se anota
 * al abrir el espacio y cada 5 minutos; por eso el navegador manda además su
 * visita ANTERIOR (la que devolvió touch_space_visit al abrir). Se usa la más
 * antigua de las dos, nunca futura ni de más de 30 días. `null` = primera visita.
 */
export function effectiveSince(requested: unknown, lastSeen: string | null, now: number): string | null {
  const times = [requested, lastSeen]
    .map((v) => (typeof v === "string" ? Date.parse(v) : Number.NaN))
    .filter((t) => Number.isFinite(t) && t <= now);
  if (times.length === 0) return null;
  return new Date(Math.max(Math.min(...times), now - ACTIVITY_RETENTION_DAYS * DAY_MS)).toISOString();
}

/** Recargar a los pocos minutos sigue siendo la misma visita. */
const SAME_VISIT_MS = 30 * 60_000;

/** Visita anterior que se muestra: la recordada en esta pestaña si solo se recargó. */
export function visitSince(lastVisit: string, remembered: string | null, now: number): string {
  const [last, old] = [Date.parse(lastVisit), remembered ? Date.parse(remembered) : Number.NaN];
  return Number.isFinite(old) && old < last && now - last < SAME_VISIT_MS ? (remembered as string) : lastVisit;
}

/** Solo lo de otras personas, dentro del intervalo y en fichas abiertas al espacio. */
export function relevantActivity(
  entries: readonly ActivityEntry[],
  openCards: ReadonlySet<string>,
  me: string,
  since: string,
  now: number
): ActivityEntry[] {
  const from = Date.parse(since);
  return entries
    .filter((e) => e.actorId !== me && openCards.has(e.nodeId) && Date.parse(e.at) > from && Date.parse(e.at) <= now)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, WHILE_AWAY_MAX_ACTIVITY);
}

/** Fichas a las que apunta un mensaje: la enlazada y las que nombra una alerta de @IA. */
export function messageCards(message: ChatMessage): string[] {
  return [...new Set([...(message.linkedNodeId ? [message.linkedNodeId] : []), ...(message.alert?.affectedNodeIds ?? [])])];
}

/**
 * Mensajes de otras personas ya visibles dentro del intervalo. Los que apuntan
 * a una ficha que no está abierta al espacio no entran: su texto habla de ella
 * (una alerta de @IA hasta la nombra).
 */
export function relevantMessages(
  messages: readonly ChatMessage[],
  openCards: ReadonlySet<string>,
  me: string,
  since: string,
  now: number
): ChatMessage[] {
  const from = Date.parse(since);
  return messages
    .filter((m) => m.authorId !== me && shownAt(m) > from && shownAt(m) <= now && messageCards(m).every((id) => openCards.has(id)))
    .sort((a, b) => shownAt(b) - shownAt(a))
    .slice(0, WHILE_AWAY_MAX_MESSAGES);
}

const oneLine = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max);

export interface WhileAwayMaterial {
  text: string;
  /** Etiqueta → de dónde salió. */
  refs: Map<string, { nodeId: string | null; fromChat: boolean }>;
}

/** Texto para la IA con etiquetas [A1], [M1]… Lo más reciente primero; se recorta por entradas completas. */
export function buildMaterial(activity: readonly ActivityEntry[], messages: readonly ChatMessage[], openCards: ReadonlySet<string>): WhileAwayMaterial {
  const refs: WhileAwayMaterial["refs"] = new Map();
  const blocks: { title: string; lines: string[] }[] = [
    { title: "CAMBIOS EN FICHAS", lines: [] },
    { title: "MENSAJES DEL CHAT", lines: [] },
  ];
  let room = WHILE_AWAY_MAX_CHARS;
  const add = (block: number, ref: string, line: string, source: { nodeId: string | null; fromChat: boolean }) => {
    if (line.length + 1 > room) return;
    room -= line.length + 1;
    blocks[block].lines.push(line);
    refs.set(ref, source);
  };
  // Alternando: si no cabe todo, ninguna de las dos fuentes se queda fuera.
  for (let i = 0; i < Math.max(activity.length, messages.length); i += 1) {
    const entry = activity[i];
    if (entry) {
      const changes = entry.changes
        .map((c) => {
          const values = changeValues(c);
          return `${changeLabel(c)}${values ? `: ${oneLine(values.from, 60)} → ${oneLine(values.to, 60)}` : c.kind === "add" ? " añadido" : c.kind === "del" ? " quitado" : ""}`;
        })
        .join("; ");
      const ref = `A${i + 1}`;
      add(0, ref, `[${ref}] ${entry.at.slice(0, 16)} ${oneLine(entry.actorName, 60)} en «${oneLine(entry.nodeTitle, 80)}»: ${changes || "editó la ficha"}`, { nodeId: entry.nodeId, fromChat: false });
    }
    const message = messages[i];
    if (message) {
      const ref = `M${i + 1}`;
      const at = new Date(shownAt(message)).toISOString().slice(0, 16);
      add(1, ref, `[${ref}] ${at} ${oneLine(message.authorName, 60)}: ${oneLine(message.body, 400)}`, {
        nodeId: message.linkedNodeId && openCards.has(message.linkedNodeId) ? message.linkedNodeId : null,
        fromChat: true,
      });
    }
  }
  return {
    text: blocks.map((b) => `${b.title}:\n${b.lines.length > 0 ? b.lines.join("\n") : "(ninguno)"}`).join("\n\n"),
    refs,
  };
}

/** Valida la respuesta del modelo. `null` = no es utilizable. */
export function sanitizeSummary(raw: unknown, refs: WhileAwayMaterial["refs"]): WhileAwaySummary | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const points: WhileAwayPoint[] = [];
  for (const item of Array.isArray(o.points) ? o.points : []) {
    if (points.length >= WHILE_AWAY_MAX_POINTS) break;
    if (!item || typeof item !== "object") continue;
    const p = item as Record<string, unknown>;
    const text = typeof p.text === "string" ? oneLine(p.text, 240) : "";
    const cited = (Array.isArray(p.refs) ? p.refs : [])
      .map((r) => (typeof r === "string" ? refs.get(r.replace(/[[\]\s]/g, "").toUpperCase()) : undefined))
      .filter((r): r is { nodeId: string | null; fromChat: boolean } => r !== undefined);
    if (!text || cited.length === 0) continue;
    points.push({ text, nodeId: cited.find((c) => c.nodeId)?.nodeId ?? null, fromChat: cited.some((c) => c.fromChat) });
  }
  if (points.length === 0) return null;
  const headline = typeof o.headline === "string" ? oneLine(o.headline, 160) : "";
  return { headline: headline || "Esto pasó mientras no estabas.", points };
}

/** «12 cambios en fichas y 4 mensajes» */
export function countsLabel(counts: WhileAwayCounts): string {
  const parts = [
    counts.cards > 0 ? `${counts.cards} ${counts.cards === 1 ? "cambio en fichas" : "cambios en fichas"}` : "",
    counts.messages > 0 ? `${counts.messages} ${counts.messages === 1 ? "mensaje" : "mensajes"}` : "",
  ].filter(Boolean);
  return parts.join(" y ") || "sin novedades";
}
