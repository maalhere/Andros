// ============================================================================
// ANDROS — ACCIONES TIPADAS DEL ORÁCULO (funciones puras, cliente y servidor)
//
// Presupuesto, Calendario, Listas y Mensajes programados. El modelo propone;
// aquí se valida la forma (`sanitizeTypedAction`) y se calcula qué cambiaría
// (`planNodeAction`), sin tocar nada. La vista previa enseña ese diff y solo lo
// que la persona acepta llega al lienzo (ver planActions.ts).
// ============================================================================

import type {
  BudgetSheetPayload,
  CalendarCardPayload,
  CalendarOwnEvent,
  EngineeringNodeData,
  SketchNotePayload,
} from "@/types/workspace";
import type { OracleAction } from "@/types/oracle";
import {
  BUDGET_MAX_ROWS,
  evaluateCells,
  rawOfCells,
  shiftFormulaRow,
} from "@/lib/canvas/sheet";
import {
  budgetTotals,
  columnLetter,
  deleteBudgetRow,
  formatBudgetCell,
  isRowEmpty,
  mainTotalColumn,
  setBudgetCell,
} from "@/lib/budget/budgetSheet";
import {
  CALENDAR_MAX_EVENTS,
  draftFromEvent,
  eventFromDraft,
  eventLine,
  isIsoDay,
  validateEventDraft,
  type EventDraft,
} from "@/lib/calendar/calendarCard";

export const MAX_CELLS = 60;
export const MAX_ROWS = 30;
export const MAX_EVENTS = 30;
export const MAX_ITEMS = 40;
export const LIST_MAX_ITEMS = 200;
export const CELL_MAX_CHARS = 120;
export const ITEM_MAX_CHARS = 200;
export const MESSAGE_MAX_CHARS = 2000;

export type BudgetAction = Extract<OracleAction, { type: "budget_update" }>;
export type CalendarAction = Extract<OracleAction, { type: "calendar_update" }>;
export type ListAction = Extract<OracleAction, { type: "list_update" }>;
export type ScheduleAction = Extract<OracleAction, { type: "schedule_message" }>;
export type NodeTypedAction = BudgetAction | CalendarAction | ListAction;

/** Tipo de ficha que admite cada acción. */
export const TYPED_ACTION_NODE = {
  budget_update: "budget-sheet-node",
  calendar_update: "calendar-node",
  list_update: "sketch-note-node",
} as const;

export function isNodeTypedAction(action: OracleAction): action is NodeTypedAction {
  return action.type in TYPED_ACTION_NODE;
}

// ----------------------------------------------------------------------------
// Validación de lo que propone el modelo
// ----------------------------------------------------------------------------

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const cellText = (v: unknown): string =>
  typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.replace(/[\r\n]+/g, " ").trim().slice(0, CELL_MAX_CHARS) : "";
const ADDRESS = /^[A-J](?:[1-9]\d?|1\d\d|200)$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Hora local sin zona, como la de un `<input type="datetime-local">`. */
export const LOCAL_DATETIME = /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/;

/** Campos de un evento que el modelo puede mandar (solo los presentes). */
function eventFields(raw: unknown): Partial<EventDraft> {
  const r = obj(raw);
  const out: Partial<EventDraft> = {};
  if (str(r.title, 120)) out.title = str(r.title, 120);
  if (isIsoDay(r.date)) out.date = r.date;
  for (const key of ["startTime", "endTime"] as const) {
    if (r[key] === "" || r[key] === null) out[key] = "";
    else if (typeof r[key] === "string" && TIME.test(r[key])) out[key] = r[key];
  }
  if (typeof r.notes === "string") out.notes = r.notes.trim().slice(0, 400);
  return out;
}

/**
 * Valida una acción tipada. `typeOf` dice qué ficha es cada id del CONTEXTO
 * enviado (así una restringida, que nunca se envía, tampoco se puede nombrar).
 * `null` = no es utilizable.
 */
export function sanitizeTypedAction(raw: unknown, typeOf: (id: string) => EngineeringNodeData["type"] | undefined): OracleAction | null {
  const a = obj(raw);
  const nodeId = str(a.nodeId, 200);
  const expected = TYPED_ACTION_NODE[a.type as keyof typeof TYPED_ACTION_NODE];
  if (expected && typeOf(nodeId) !== expected) return null;

  switch (a.type) {
    case "budget_update": {
      const seen = new Set<string>();
      const setCells: BudgetAction["setCells"] = [];
      for (const item of list(a.setCells, MAX_CELLS)) {
        const c = obj(item);
        const address = str(c.address, 4).toUpperCase();
        if (!ADDRESS.test(address) || seen.has(address) || (typeof c.value !== "string" && typeof c.value !== "number")) continue;
        seen.add(address);
        setCells.push({ address, value: cellText(c.value) });
      }
      const addRows = list(a.addRows, MAX_ROWS)
        .map((item) =>
          Object.fromEntries(
            Object.entries(obj(item))
              .map(([k, v]) => [k.trim().toUpperCase(), cellText(v)] as const)
              .filter(([k, v]) => /^[A-J]$/.test(k) && v !== "")
          )
        )
        .filter((row) => Object.keys(row).length > 0);
      const removeRows = [...new Set(list(a.removeRows, MAX_ROWS).map(Number))].filter(
        (n) => Number.isInteger(n) && n >= 1 && n <= BUDGET_MAX_ROWS
      );
      return setCells.length + addRows.length + removeRows.length > 0 ? { type: "budget_update", nodeId, setCells, addRows, removeRows } : null;
    }
    case "calendar_update": {
      const add: CalendarAction["add"] = [];
      for (const item of list(a.add, MAX_EVENTS)) {
        const f = eventFields(item);
        if (f.title && f.date) add.push({ title: f.title, date: f.date, startTime: f.startTime ?? "", endTime: f.endTime ?? "", notes: f.notes ?? "" });
      }
      const update = list(a.update, MAX_EVENTS)
        .map((item) => ({ eventId: str(obj(item).eventId, 80), changes: eventFields(obj(item).changes) }))
        .filter((u) => u.eventId && Object.keys(u.changes).length > 0);
      const remove = [...new Set(list(a.remove, MAX_EVENTS).map((v) => str(v, 80)))].filter(Boolean);
      return add.length + update.length + remove.length > 0 ? { type: "calendar_update", nodeId, add, update, remove } : null;
    }
    case "list_update": {
      const add = list(a.add, MAX_ITEMS).map((v) => str(v, ITEM_MAX_CHARS)).filter(Boolean);
      const ids = (v: unknown) => [...new Set(list(v, MAX_ITEMS).map((x) => str(x, 80)))].filter(Boolean);
      const check = ids(a.check);
      const uncheck = ids(a.uncheck).filter((id) => !check.includes(id));
      const remove = ids(a.remove);
      return add.length + check.length + uncheck.length + remove.length > 0
        ? { type: "list_update", nodeId, add, check, uncheck, remove }
        : null;
    }
    case "schedule_message": {
      const body = typeof a.body === "string" ? a.body.replace(/\r\n/g, "\n").trim().slice(0, MESSAGE_MAX_CHARS) : "";
      const at = str(a.at, 20).slice(0, 16);
      return body && LOCAL_DATETIME.test(at) && isIsoDay(at.slice(0, 10)) ? { type: "schedule_message", body, at } : null;
    }
    default:
      return null;
  }
}

// ----------------------------------------------------------------------------
// Diff
// ----------------------------------------------------------------------------

export interface DiffLine {
  kind: "add" | "change" | "remove" | "info";
  label: string;
  from: string;
  to: string;
}

export interface NodePlan {
  lines: DiffLine[];
  /** Cambio a aplicar (`null` = nada que hacer). */
  patch: Record<string, unknown> | null;
  /** Lo que no se puede hacer y por qué. */
  problems: string[];
}

const line = (kind: DiffLine["kind"], label: string, from: string, to: string): DiffLine => ({ kind, label, from, to });

/** Una fórmula (o `=…`) se enseña tal cual junto a su resultado. */
function cellShown(data: BudgetSheetPayload, address: string): string {
  const raw = data.gridCells[address]?.raw ?? "";
  if (!raw) return "";
  const index = address.charCodeAt(0) - 65;
  const shown = data.columns[index] ? formatBudgetCell(evaluateCells(data.gridCells)[address], data.columns[index], data.currency) : raw;
  return raw.startsWith("=") ? `${shown} (${raw})` : shown;
}

function planBudget(data: BudgetSheetPayload, action: BudgetAction, fillOnly: boolean): NodePlan {
  const lines: DiffLine[] = [];
  const problems: string[] = [];
  let next = data;
  const letters = data.columns.map((_, i) => columnLetter(i));
  const labelOf = (address: string) => `${address} · ${data.columns[address.charCodeAt(0) - 65]?.label ?? ""}`;
  const autoFormula = (letter: string, row: number) => {
    const formula = data.columns[letters.indexOf(letter)]?.formula;
    return formula ? shiftFormulaRow(formula, 1, row) : null;
  };
  /** Espejo de private.fill_card_values: con «Solo llenar», las fórmulas no se tocan. */
  const formulaBlocked = (address: string, value: string): boolean => {
    if (!fillOnly) return false;
    const current = next.gridCells[address]?.raw ?? "";
    const auto = autoFormula(address[0], Number(address.slice(1)));
    return value.startsWith("=") ? value !== auto || (current !== "" && current !== value) : current.startsWith("=") && current !== value;
  };
  const put = (address: string, value: string): boolean => {
    if (!letters.includes(address[0]) || Number(address.slice(1)) > BUDGET_MAX_ROWS) {
      problems.push(`${address}: esa celda no existe en este presupuesto.`);
      return false;
    }
    if (formulaBlocked(address, value)) {
      problems.push(`${address}: tu permiso «Solo llenar contenido» no cambia fórmulas.`);
      return false;
    }
    next = { ...next, gridCells: setBudgetCell(next, address, value) };
    return true;
  };

  for (const { address, value } of action.setCells) {
    if (Number(address.slice(1)) > next.rows) {
      problems.push(`${address}: el presupuesto llega hasta la fila ${next.rows}.`);
      continue;
    }
    const raw = next.gridCells[address]?.raw ?? "";
    if (raw === value) continue;
    const from = cellShown(next, address);
    if (put(address, value)) lines.push(line(value === "" ? "remove" : raw === "" ? "add" : "change", labelOf(address), from, cellShown(next, address)));
  }

  for (const row of action.addRows) {
    let target = 0;
    for (let r = next.rows; r >= 1 && isRowEmpty(next, r); r -= 1) target = r;
    if (target === 0) {
      if (fillOnly || next.rows >= BUDGET_MAX_ROWS) {
        problems.push(fillOnly ? "No quedan filas vacías y tu permiso no añade filas." : `Un presupuesto admite hasta ${BUDGET_MAX_ROWS} filas.`);
        break;
      }
      target = next.rows + 1;
      next = { ...next, rows: target };
    }
    const written = Object.entries(row).filter(([letter, value]) => put(`${letter}${target}`, value));
    if (written.length === 0) continue;
    const text = letters
      .map((letter, i) => ({ label: data.columns[i].label, text: formatBudgetCell(evaluateCells(next.gridCells)[`${letter}${target}`], data.columns[i], data.currency) }))
      .filter((c) => c.text !== "")
      .map((c) => `${c.label}: ${c.text}`)
      .join(" · ");
    lines.push(line("add", `Fila ${target}`, "", text));
  }

  if (action.removeRows.length > 0 && fillOnly) problems.push("Tu permiso «Solo llenar contenido» no quita filas.");
  else {
    // De abajo arriba: quitar una fila desplaza las siguientes. Los números son los del contexto.
    for (const row of [...action.removeRows].sort((a, b) => b - a)) {
      if (row > data.rows || isRowEmpty(data, row)) {
        problems.push(`Fila ${row}: no tiene datos que quitar.`);
        continue;
      }
      const text = letters.map((l) => cellShown(data, `${l}${row}`)).filter(Boolean).join(" · ");
      lines.push(line("remove", `Fila ${row}`, text, ""));
      next = { ...next, ...deleteBudgetRow(next, row) };
    }
  }

  if (lines.length === 0) return { lines, patch: null, problems };
  // Ningún cambio debe dejar una fórmula rota sin decirlo.
  const errorsBefore = Object.values(evaluateCells(data.gridCells)).filter((c) => c.error).length;
  const broken = Object.entries(evaluateCells(next.gridCells)).filter(([, c]) => c.error);
  if (broken.length > errorsBefore) problems.push(`Deja una fórmula con error en ${broken.map(([a]) => a).slice(0, 4).join(", ")}.`);
  const main = mainTotalColumn(data);
  if (main >= 0) {
    const [before, after] = [budgetTotals(data)[main]?.text ?? "", budgetTotals(next)[main]?.text ?? ""];
    if (before !== after) lines.push(line("info", `Total · ${data.columns[main].label}`, before, after));
  }
  const patch: Record<string, unknown> = { gridCells: next.gridCells };
  if (next.rows !== data.rows) patch.rows = next.rows;
  return { lines, patch, problems };
}

function planCalendar(data: CalendarCardPayload, action: CalendarAction, newId: () => string): NodePlan {
  const lines: DiffLine[] = [];
  const problems: string[] = [];
  let events: CalendarOwnEvent[] = data.events;
  const shown = (e: CalendarOwnEvent) => `${eventLine(e)}${e.notes ? ` (${e.notes})` : ""}`;

  for (const { eventId, changes } of action.update) {
    const current = events.find((e) => e.id === eventId);
    if (!current) {
      problems.push("Un evento que se quería cambiar ya no está en este calendario.");
      continue;
    }
    const draft: EventDraft = { ...draftFromEvent(current), ...changes };
    if (!draft.startTime) draft.endTime = "";
    const error = Object.values(validateEventDraft(draft))[0];
    if (error) {
      problems.push(`«${current.title.slice(0, 40)}»: ${error}`);
      continue;
    }
    const next = eventFromDraft(draft, eventId);
    if (shown(next) === shown(current)) continue;
    lines.push(line("change", "Evento", shown(current), shown(next)));
    events = events.map((e) => (e.id === eventId ? next : e));
  }
  for (const eventId of action.remove) {
    const current = events.find((e) => e.id === eventId);
    if (!current) {
      problems.push("Un evento que se quería quitar ya no está en este calendario.");
      continue;
    }
    lines.push(line("remove", "Evento", shown(current), ""));
    events = events.filter((e) => e.id !== eventId);
  }
  for (const draft of action.add) {
    const error = Object.values(validateEventDraft(draft))[0];
    if (error) {
      problems.push(`«${draft.title.slice(0, 40)}»: ${error}`);
      continue;
    }
    if (events.length >= CALENDAR_MAX_EVENTS) {
      problems.push(`Un calendario admite hasta ${CALENDAR_MAX_EVENTS} eventos propios.`);
      break;
    }
    if (events.some((e) => e.title === draft.title && e.date === draft.date && (e.startTime ?? "") === draft.startTime)) {
      problems.push(`«${draft.title.slice(0, 40)}» ya está ese día.`);
      continue;
    }
    const event = eventFromDraft(draft, newId());
    lines.push(line("add", "Evento", "", shown(event)));
    events = [...events, event];
  }
  return { lines, patch: lines.length > 0 ? { events } : null, problems };
}

function planList(data: SketchNotePayload, action: ListAction, newId: () => string): NodePlan {
  const lines: DiffLine[] = [];
  const problems: string[] = [];
  let items = data.checklistItems;
  const mark = (checked: boolean, text: string) => `${checked ? "Hecha" : "Pendiente"}: ${text}`;

  for (const [ids, checked] of [[action.check, true], [action.uncheck, false]] as const) {
    for (const id of ids) {
      const item = items.find((c) => c.id === id);
      if (!item) {
        problems.push("Una tarea que se quería marcar ya no está en la lista.");
        continue;
      }
      if (item.checked === checked) continue;
      lines.push(line("change", "Tarea", mark(item.checked, item.text), mark(checked, item.text)));
      items = items.map((c) => (c.id === id ? { ...c, checked } : c));
    }
  }
  for (const id of action.remove) {
    const item = items.find((c) => c.id === id);
    if (!item) {
      problems.push("Una tarea que se quería quitar ya no está en la lista.");
      continue;
    }
    lines.push(line("remove", "Tarea", mark(item.checked, item.text), ""));
    items = items.filter((c) => c.id !== id);
  }
  for (const text of action.add) {
    if (items.length >= LIST_MAX_ITEMS) {
      problems.push(`Una lista admite hasta ${LIST_MAX_ITEMS} tareas.`);
      break;
    }
    if (items.some((c) => c.text.toLowerCase() === text.toLowerCase())) {
      problems.push(`«${text.slice(0, 40)}» ya está en la lista.`);
      continue;
    }
    lines.push(line("add", "Tarea", "", text));
    items = [...items, { id: newId(), text, checked: false }];
  }
  return { lines, patch: lines.length > 0 ? { checklistItems: items } : null, problems };
}

/** Qué cambiaría en la ficha. No toca nada. */
export function planNodeAction(
  node: EngineeringNodeData,
  action: NodeTypedAction,
  options: { fillOnly: boolean; newId: () => string }
): NodePlan {
  if (action.type === "budget_update" && node.type === "budget-sheet-node") return planBudget(node.budgetSheetData, action, options.fillOnly);
  if (action.type === "calendar_update" && node.type === "calendar-node") return planCalendar(node.calendarData, action, options.newId);
  if (action.type === "list_update" && node.type === "sketch-note-node") return planList(node.sketchNoteData, action, options.newId);
  return { lines: [], patch: null, problems: ["La ficha ya no es del tipo esperado."] };
}

// ----------------------------------------------------------------------------
// Lo que el modelo necesita para nombrar celdas, eventos y tareas
// ----------------------------------------------------------------------------

/** Contenido direccionable de una ficha (`undefined` si no admite acciones tipadas). */
export function describeEditable(node: EngineeringNodeData): string | undefined {
  if (node.type === "budget-sheet-node") {
    const data = node.budgetSheetData;
    const raw = rawOfCells(data.gridCells);
    const rows: string[] = [];
    for (let r = 1; r <= data.rows; r += 1) {
      if (isRowEmpty(data, r)) continue;
      rows.push(`${r}: ${data.columns.map((_, i) => [`${columnLetter(i)}${r}`, raw[`${columnLetter(i)}${r}`]]).filter(([, v]) => v).map(([a, v]) => `${a}=${v}`).join(" | ")}`);
    }
    return [`Columnas: ${data.columns.map((c, i) => `${columnLetter(i)} «${c.label}» (${c.format}${c.formula ? `, automática ${c.formula}` : ""})`).join("; ")}`, `Filas: ${data.rows}`, ...rows].join("\n");
  }
  if (node.type === "calendar-node") {
    return node.calendarData.events.map((e) => `[${e.id}] ${e.date} ${e.startTime ?? "todo el día"}${e.endTime ? `–${e.endTime}` : ""} ${e.title}`).join("\n") || "(sin eventos)";
  }
  if (node.type === "sketch-note-node") {
    const items = node.sketchNoteData.checklistItems;
    return items.length > 0 ? items.map((c) => `[${c.id}] [${c.checked ? "x" : " "}] ${c.text}`).join("\n") : "(sin tareas)";
  }
  return undefined;
}
