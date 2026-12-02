// ============================================================================
// ANDROS — MODELO DE LA ACTIVIDAD DEL ESPACIO (funciones puras, sin store)
// Filas de `card_activity` (supabase/schema.sql §25) → entradas validadas. Las
// escribe un disparador de la base; el navegador solo las lee.
// ============================================================================

import { isNodeArchetype } from "@/lib/canvas/nodePayload";
import type { NodeArchetype } from "@/types/workspace";

/** Los mismos límites que la base: lo que llegue de más se recorta. */
export const ACTIVITY_MAX_CHANGES = 12;
export const ACTIVITY_VALUE_MAX = 120;
export const ACTIVITY_RETENTION_DAYS = 30;

export interface ActivityChange {
  /** Qué cambió: etiqueta del campo, dirección de la celda o clave interna. */
  key: string;
  from: string | null;
  to: string | null;
  kind: "change" | "add" | "del";
}

export interface ActivityEntry {
  id: string;
  nodeId: string;
  nodeType: NodeArchetype | null;
  nodeTitle: string;
  actorId: string | null;
  actorName: string;
  changes: ActivityChange[];
  editCount: number;
  /** ISO 8601 de la última edición del grupo. */
  at: string;
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const value = (v: unknown): string | null => (typeof v === "string" ? v.slice(0, ACTIVITY_VALUE_MAX) : null);

function sanitizeChange(raw: unknown): ActivityChange | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const key = str(o.k, 80).trim();
  if (!key) return null;
  return {
    key,
    from: value(o.from),
    to: value(o.to),
    kind: o.add === true ? "add" : o.del === true ? "del" : "change",
  };
}

export function sanitizeActivity(raw: unknown): ActivityEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const nodeId = str(o.node_id, 120);
  const at = str(o.last_at, 40);
  if ((typeof o.id !== "number" && typeof o.id !== "string") || !nodeId || !Number.isFinite(Date.parse(at))) return null;
  const changes = (Array.isArray(o.changes) ? o.changes : [])
    .map(sanitizeChange)
    .filter((c): c is ActivityChange => c !== null)
    .slice(0, ACTIVITY_MAX_CHANGES);
  return {
    id: String(o.id),
    nodeId,
    nodeType: isNodeArchetype(o.node_type) ? o.node_type : null,
    nodeTitle: str(o.node_title, 200).trim() || "Sin título",
    actorId: typeof o.actor_id === "string" ? o.actor_id : null,
    actorName: str(o.actor_name, 120).trim() || "Persona de Andros",
    changes,
    editCount: Number.isFinite(o.edit_count) ? Math.max(1, Math.round(Number(o.edit_count))) : 1,
    at,
  };
}

/** Nombre visible de las claves internas del contenido. */
const KEY_LABELS: Record<string, string> = {
  title: "Título",
  cardColor: "Color",
  textBlocks: "Texto",
  checklistItems: "Lista de tareas",
  strokes: "Dibujo",
  canvasMode: "Vista",
  canvasSize: "Tamaño del dibujo",
  justificationText: "Explicación",
  latexEquations: "Ecuaciones",
  gridSize: "Tamaño de la hoja",
  url: "Enlace",
  description: "Descripción",
  code: "Código",
  result: "Resultado",
  lastRunAt: "Última ejecución",
  provider: "Proveedor de IA",
  model: "Modelo",
  source: "Conversación importada",
  category: "Categoría",
  attachments: "Adjuntos",
  area: "Área",
  aiFilled: "Llenado con IA",
  batchLabel: "Expediente",
  resolution: "Estado",
  latex: "Fórmula",
  expression: "Expresión",
  variables: "Variables",
  resultLabel: "Nombre del resultado",
  resultUnit: "Unidad del resultado",
  resultDecimals: "Decimales",
  columns: "Columnas",
  rows: "Filas",
  currency: "Moneda",
  events: "Eventos",
  fileName: "Archivo",
  fileSizeBytes: "Tamaño del archivo",
  extension: "Tipo de archivo",
  scale: "Escala",
  autoSupports: "Soportes automáticos",
  modelDimensionsMm: "Medidas",
};

/** «Estado: pendiente → done» con palabras de la app. */
const VALUE_LABELS: Record<string, string> = { pending: "Rojo (Pendiente)", done: "Verde (Completado)" };

export function changeLabel(change: ActivityChange): string {
  return KEY_LABELS[change.key] ?? (/^[A-Z]\d{1,3}$/.test(change.key) ? `Celda ${change.key}` : change.key);
}

/** Antes y después legibles, o `null` si solo se sabe que cambió. */
export function changeValues(change: ActivityChange): { from: string; to: string } | null {
  if (change.kind !== "change" || (change.from === null && change.to === null)) return null;
  const show = (v: string | null) => {
    const text = (change.key === "resolution" && v ? VALUE_LABELS[v] : undefined) ?? v?.trim() ?? "";
    return text || "vacío";
  };
  return { from: show(change.from), to: show(change.to) };
}

/** Entradas por día local, de la más reciente a la más antigua. */
export function groupActivity(entries: readonly ActivityEntry[], now: Date = new Date()): { label: string; entries: ActivityEntry[] }[] {
  const dayOf = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const groups = new Map<string, { label: string; entries: ActivityEntry[] }>();
  for (const entry of [...entries].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    const date = new Date(entry.at);
    const key = dayOf(date);
    let group = groups.get(key);
    if (!group) {
      const label =
        key === dayOf(now)
          ? "Hoy"
          : key === dayOf(yesterday)
            ? "Ayer"
            : date.toLocaleDateString("es", { weekday: "long", day: "numeric", month: "long" });
      group = { label: label.charAt(0).toUpperCase() + label.slice(1), entries: [] };
      groups.set(key, group);
    }
    group.entries.push(entry);
  }
  return [...groups.values()];
}

/** Cambios de OTRAS personas desde tu visita anterior (`null` = primera visita). */
export function isNewSince(entry: ActivityEntry, lastVisit: string | null, myId: string | null): boolean {
  return lastVisit !== null && entry.actorId !== myId && Date.parse(entry.at) > Date.parse(lastVisit);
}
