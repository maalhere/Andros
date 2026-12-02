// ============================================================================
// ANDROS — DESHACER UN CAMBIO SIN PISAR LO QUE VINO DESPUÉS (función pura)
// Con el contenido de antes, el que dejamos y el actual, devuelve a su sitio
// SOLO lo que sigue como lo dejamos: si otra persona cambió después un campo,
// una celda o un evento, ese se respeta.
// ============================================================================

import { computeSheet, rawOfCells } from "@/lib/canvas/sheet";
import type { SpreadsheetCell } from "@/types/workspace";

type Payload = Record<string, unknown>;

/** Listas con elementos identificados: se deshacen elemento a elemento. */
const LISTS = new Set(["fields", "events", "checklistItems", "textBlocks"]);

const equal = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);

const isRecord = (v: unknown): v is Payload => typeof v === "object" && v !== null && !Array.isArray(v);

interface Item {
  id: string;
}

const asItems = (v: unknown): Item[] | null =>
  Array.isArray(v) && v.every((x) => isRecord(x) && typeof x.id === "string") ? (v as Item[]) : null;

function revertList(before: Item[], after: Item[], current: Item[]): { next: Item[]; kept: number } {
  let kept = 0;
  const old = new Map(before.map((x) => [x.id, x]));
  const ours = new Map(after.map((x) => [x.id, x]));
  const next: Item[] = [];
  for (const item of current) {
    const was = old.get(item.id);
    const made = ours.get(item.id);
    if (!made || equal(was, made)) next.push(item); // No lo tocamos.
    else if (!equal(item, made)) {
      kept += 1; // Alguien lo cambió después.
      next.push(item);
    } else if (was) next.push(was);
    // Sin «antes»: lo creamos nosotros y se quita.
  }
  // Lo que quitamos vuelve a su posición.
  before.forEach((item, index) => {
    if (!ours.has(item.id) && !current.some((x) => x.id === item.id)) next.splice(Math.min(index, next.length), 0, item);
  });
  return { next, kept };
}

type Cells = Record<string, SpreadsheetCell>;

/** Celdas de una hoja: se compara lo escrito (`raw`); lo calculado se recalcula. */
function revertCells(beforeCells: Cells, afterCells: Cells, currentCells: Cells): { next: Cells; kept: number } {
  let kept = 0;
  const [before, after, current] = [beforeCells, afterCells, currentCells].map(rawOfCells);
  const next = { ...current };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[key] === after[key]) continue;
    if (current[key] !== after[key]) kept += 1;
    else if (key in before) next[key] = before[key];
    else delete next[key];
  }
  return { next: computeSheet(next), kept };
}

export interface RevertResult {
  patch: Payload;
  /** Cambios posteriores de otra persona que se respetaron. */
  kept: number;
}

export function revertPayload(before: Payload, after: Payload, current: Payload): RevertResult {
  const patch: Payload = {};
  let kept = 0;
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [was, made, now] = [before[key], after[key], current[key]];
    if (equal(was, made)) continue;
    const lists = LISTS.has(key) ? [asItems(was ?? []), asItems(made ?? []), asItems(now ?? [])] : null;
    if (lists && lists[0] && lists[1] && lists[2]) {
      const result = revertList(lists[0], lists[1], lists[2]);
      patch[key] = result.next;
      kept += result.kept;
    } else if (key === "gridCells" && isRecord(was) && isRecord(made) && isRecord(now)) {
      const result = revertCells(was as Cells, made as Cells, now as Cells);
      patch[key] = result.next;
      kept += result.kept;
    } else if (equal(now, made)) patch[key] = was;
    else kept += 1;
  }
  // Nunca se esconden filas donde alguien escribió después.
  if (typeof patch.rows === "number") {
    const cells = (patch.gridCells ?? current.gridCells) as Cells | undefined;
    for (const address of Object.keys(cells ?? {})) patch.rows = Math.max(patch.rows as number, Number(/\d+$/.exec(address)?.[0] ?? 0));
  }
  return { patch, kept };
}
