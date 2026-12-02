// ============================================================================
// ANDROS — FICHA «PRESUPUESTO» (`budget-sheet-node`): funciones puras
//   · Los encabezados viven en `columns`; los datos empiezan en la fila 1, así
//     que A1 es el primer concepto y las fórmulas usan direcciones normales.
//   · Una columna puede traer `formula` (escrita para la fila 1): al escribir en
//     una fila vacía se copia sola a esa fila. La persona puede sobrescribirla.
//   · Ordenar y filtrar NO cambia los datos: solo decide qué filas se ven y en
//     qué orden (vista local de cada persona, ver useBudgetViewStore).
// ============================================================================

import type { BudgetColumn, BudgetColumnFormat, BudgetSheetPayload, SpreadsheetCell } from "@/types/workspace";
import { cardAppearance } from "@/lib/canvas/cardColors";
import {
  BUDGET_MAX_COLUMNS,
  BUDGET_MAX_ROWS,
  SHEET_COLUMN_LETTERS,
  computeSheet,
  evaluateCells,
  formatSheetNumber,
  formatSheetValue,
  rawOfCells,
  removeSheetRow,
  shiftFormulaRow,
  type EvaluatedCell,
} from "@/lib/canvas/sheet";

export const BUDGET_CODE_TAG = "PRESUPUESTO";
export const BUDGET_MIN_ROWS = 3;
const MAX_CELL_CHARS = 120;
const MAX_LABEL_CHARS = 40;

export const BUDGET_CURRENCIES = ["USD", "MXN", "EUR", "COP", "ARS", "CLP", "PEN", "GTQ", "BRL"] as const;
const DEFAULT_CURRENCY = "USD";

export const BUDGET_FORMATS: readonly { id: BudgetColumnFormat; label: string }[] = [
  { id: "text", label: "Texto" },
  { id: "number", label: "Número" },
  { id: "currency", label: "Moneda" },
  { id: "percent", label: "Porcentaje" },
];
const FORMATS = new Set<unknown>(BUDGET_FORMATS.map((f) => f.id));

export const columnLetter = (index: number): string => SHEET_COLUMN_LETTERS[index];
export const isNumericFormat = (format: BudgetColumnFormat): boolean => format !== "text";

// ----------------------------------------------------------------------------
// Plantilla inicial
// ----------------------------------------------------------------------------

const TEMPLATE_COLUMNS: BudgetColumn[] = [
  { label: "Concepto", format: "text", total: false },
  { label: "Categoría", format: "text", total: false },
  { label: "Cant.", format: "number", total: false },
  { label: "Unitario", format: "currency", total: false },
  { label: "Total", format: "currency", total: true, formula: "=C1*D1" },
  { label: "Pagado", format: "currency", total: true },
  {
    label: "Estado",
    format: "text",
    total: false,
    formula: '=SI(E1=0;"";SI(F1>=E1;"Pagado";SI(F1>0;"Parcial";"Pendiente")))',
  },
];

/** Los datos de ejemplo se marcan como «ejemplo» (regla de contenido de Andros). */
const TEMPLATE_ROWS: string[][] = [
  ["Renta del lugar (ejemplo)", "Lugar", "1", "1200", "", "600"],
  ["Comida por persona (ejemplo)", "Comida", "40", "15", "", "0"],
  ["Papelería (ejemplo)", "Materiales", "25", "3", "", "75"],
];

export function createBudgetPayload(): BudgetSheetPayload {
  let data: BudgetSheetPayload = {
    columns: TEMPLATE_COLUMNS.map((c) => ({ ...c })),
    gridCells: {},
    rows: 8,
    currency: DEFAULT_CURRENCY,
  };
  TEMPLATE_ROWS.forEach((row, r) =>
    row.forEach((text, c) => {
      if (text) data = { ...data, gridCells: setBudgetCell(data, `${columnLetter(c)}${r + 1}`, text) };
    })
  );
  return data;
}

// ----------------------------------------------------------------------------
// Validación de datos externos (nube, sala, .andros.zip)
// ----------------------------------------------------------------------------

function sanitizeColumn(raw: unknown, index: number): BudgetColumn {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const label = typeof r.label === "string" ? r.label.replace(/\s+/g, " ").trim().slice(0, MAX_LABEL_CHARS) : "";
  const formula = typeof r.formula === "string" && r.formula.startsWith("=") ? r.formula.slice(0, MAX_CELL_CHARS) : "";
  return {
    label: label || `Columna ${columnLetter(index)}`,
    format: FORMATS.has(r.format) ? (r.format as BudgetColumnFormat) : "text",
    total: r.total === true,
    ...(formula ? { formula } : {}),
  };
}

export function sanitizeBudgetSheet(raw: unknown): BudgetSheetPayload {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(r.columns) ? r.columns.slice(0, BUDGET_MAX_COLUMNS) : [];
  const columns = list.length > 0 ? list.map(sanitizeColumn) : TEMPLATE_COLUMNS.map((c) => ({ ...c }));

  const cells = r.gridCells && typeof r.gridCells === "object" ? (r.gridCells as Record<string, unknown>) : {};
  const rawCells: Record<string, string> = {};
  let lastRow = 0;
  for (const [address, cell] of Object.entries(cells)) {
    const m = /^([A-Z])(\d{1,3})$/.exec(address);
    const text = (cell as { raw?: unknown } | null)?.raw;
    if (!m || typeof text !== "string" || text.trim() === "") continue;
    const row = Number(m[2]);
    if (row < 1 || row > BUDGET_MAX_ROWS || SHEET_COLUMN_LETTERS.indexOf(m[1]) >= columns.length) continue;
    rawCells[address] = text.slice(0, MAX_CELL_CHARS);
    lastRow = Math.max(lastRow, row);
  }
  const rows = Math.round(Number(r.rows));
  const currency = BUDGET_CURRENCIES.find((c) => c === r.currency) ?? DEFAULT_CURRENCY;
  return {
    columns,
    // Siempre recalculada: `computed` nunca se toma de fuera.
    gridCells: computeSheet(rawCells),
    rows: Math.min(BUDGET_MAX_ROWS, Math.max(BUDGET_MIN_ROWS, lastRow, Number.isFinite(rows) ? rows : 8)),
    currency,
    ...cardAppearance(raw),
  };
}

// ----------------------------------------------------------------------------
// Edición
// ----------------------------------------------------------------------------

/** Escribe una celda, completa las fórmulas de la fila y recalcula toda la hoja. */
export function setBudgetCell(
  data: Pick<BudgetSheetPayload, "columns" | "gridCells">,
  address: string,
  text: string
): Record<string, SpreadsheetCell> {
  const raw = rawOfCells(data.gridCells);
  const row = Number(/\d+$/.exec(address)?.[0] ?? 0);
  const letters = data.columns.map((_, i) => columnLetter(i));
  const auto = (index: number) => {
    const formula = data.columns[index].formula;
    return formula ? shiftFormulaRow(formula, 1, row) : null;
  };
  const wasEmpty = letters.every((letter) => !raw[`${letter}${row}`]);

  if (text.trim() === "") delete raw[address];
  else raw[address] = text.slice(0, MAX_CELL_CHARS);

  if (raw[address] && wasEmpty) {
    letters.forEach((letter, i) => {
      const formula = auto(i);
      if (formula && !raw[`${letter}${row}`]) raw[`${letter}${row}`] = formula;
    });
  } else if (!raw[address] && letters.every((letter, i) => !raw[`${letter}${row}`] || raw[`${letter}${row}`] === auto(i))) {
    // Solo quedaban las fórmulas automáticas: la fila vuelve a estar vacía.
    for (const letter of letters) delete raw[`${letter}${row}`];
  }
  return computeSheet(raw);
}

export function deleteBudgetRow(data: BudgetSheetPayload, row: number): Pick<BudgetSheetPayload, "gridCells" | "rows"> {
  return {
    gridCells: computeSheet(removeSheetRow(rawOfCells(data.gridCells), row)),
    rows: Math.max(BUDGET_MIN_ROWS, data.rows - 1),
  };
}

/** Quita la última columna y sus celdas (quitar una del medio rompería fórmulas). */
export function dropLastColumn(data: BudgetSheetPayload): Pick<BudgetSheetPayload, "columns" | "gridCells"> | null {
  if (data.columns.length <= 1) return null;
  const letter = columnLetter(data.columns.length - 1);
  const raw = rawOfCells(data.gridCells);
  for (const address of Object.keys(raw)) if (address.replace(/\d+$/, "") === letter) delete raw[address];
  return { columns: data.columns.slice(0, -1), gridCells: computeSheet(raw) };
}

// ----------------------------------------------------------------------------
// Formato y totales
// ----------------------------------------------------------------------------

const currencyFormats = new Map<string, Intl.NumberFormat>();

export function formatMoney(value: number, currency: string): string {
  let format = currencyFormats.get(currency);
  if (!format) {
    format = new Intl.NumberFormat("es", {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      useGrouping: "always",
    });
    currencyFormats.set(currency, format);
  }
  return format.format(value);
}

export function formatBudgetNumber(value: number, format: BudgetColumnFormat, currency: string): string {
  if (format === "currency") return formatMoney(value, currency);
  if (format === "percent") return `${formatSheetNumber(value * 100)} %`;
  return formatSheetNumber(value);
}

/** Texto visible de una celda según el formato de su columna. */
export function formatBudgetCell(cell: EvaluatedCell | undefined, column: BudgetColumn, currency: string): string {
  if (!cell) return "";
  if (typeof cell.value === "number" && !cell.error) return formatBudgetNumber(cell.value, column.format, currency);
  return formatSheetValue(cell.value);
}

export interface BudgetTotal {
  /** Suma de la columna, o `null` si alguna celda tiene un error. */
  value: number | null;
  text: string;
}

/** Totales automáticos por columna (`null` en las que no se suman). `rows`: solo esas filas. */
export function budgetTotals(
  data: BudgetSheetPayload,
  rows?: readonly number[],
  cells: Record<string, EvaluatedCell> = evaluateCells(data.gridCells)
): (BudgetTotal | null)[] {
  const wanted = rows ?? Array.from({ length: data.rows }, (_, i) => i + 1);
  return data.columns.map((column, i) => {
    if (!column.total || !isNumericFormat(column.format)) return null;
    let sum = 0;
    for (const row of wanted) {
      const cell = cells[`${columnLetter(i)}${row}`];
      if (cell?.error) return { value: null, text: cell.error };
      if (typeof cell?.value === "number") sum += cell.value;
    }
    return { value: sum, text: formatBudgetNumber(sum, column.format, data.currency) };
  });
}

/** Columna cuyo total representa al presupuesto: la primera de moneda que se suma. */
export function mainTotalColumn(data: BudgetSheetPayload): number {
  const money = data.columns.findIndex((c) => c.total && c.format === "currency");
  return money >= 0 ? money : data.columns.findIndex((c) => c.total && isNumericFormat(c.format));
}

// ----------------------------------------------------------------------------
// Vista local: ordenar y filtrar
// ----------------------------------------------------------------------------

export interface BudgetView {
  sort: { column: number; direction: "asc" | "desc" } | null;
  query: string;
  /** Solo las filas cuyo valor visible en esa columna es exactamente este. */
  filter: { column: number; value: string } | null;
}

export const EMPTY_BUDGET_VIEW: BudgetView = { sort: null, query: "", filter: null };

const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

export function isRowEmpty(data: BudgetSheetPayload, row: number): boolean {
  return data.columns.every((_, i) => !data.gridCells[`${columnLetter(i)}${row}`]);
}

/** ¿Hay un filtro o búsqueda que oculta filas? */
export function isFiltering(view: BudgetView): boolean {
  return view.query.trim() !== "" || view.filter !== null;
}

/**
 * Números de fila que se muestran, en orden. Las vacías quedan al final (o
 * fuera, si se está filtrando): así siempre hay dónde escribir.
 */
export function visibleRows(
  data: BudgetSheetPayload,
  view: BudgetView,
  cells: Record<string, EvaluatedCell> = evaluateCells(data.gridCells)
): number[] {
  const all = Array.from({ length: data.rows }, (_, i) => i + 1);
  const textAt = (row: number, column: number) =>
    formatBudgetCell(cells[`${columnLetter(column)}${row}`], data.columns[column], data.currency);

  const query = normalize(view.query);
  const filter = view.filter && view.filter.column < data.columns.length ? view.filter : null;
  let rows = all;
  if (query || filter) {
    rows = rows.filter(
      (row) =>
        !isRowEmpty(data, row) &&
        (!query || data.columns.some((_, i) => normalize(textAt(row, i)).includes(query))) &&
        (!filter || normalize(textAt(row, filter.column)) === normalize(filter.value))
    );
  }

  const sort = view.sort && view.sort.column < data.columns.length ? view.sort : null;
  if (!sort) return rows;
  const letter = columnLetter(sort.column);
  const factor = sort.direction === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const x = cells[`${letter}${a}`]?.value ?? "";
    const y = cells[`${letter}${b}`]?.value ?? "";
    // Sin dato: siempre al final, en cualquier dirección.
    if (x === "" || y === "") return x === y ? a - b : x === "" ? 1 : -1;
    const order =
      typeof x === "number" && typeof y === "number"
        ? x - y
        : typeof x === "number"
          ? -1
          : typeof y === "number"
            ? 1
            : formatSheetValue(x).localeCompare(formatSheetValue(y), "es", { numeric: true, sensitivity: "base" });
    return order * factor || a - b;
  });
}

/** Valores distintos de las columnas de texto (menos la primera), para el filtro rápido. */
export function filterOptions(
  data: BudgetSheetPayload,
  cells: Record<string, EvaluatedCell> = evaluateCells(data.gridCells)
): { column: number; label: string; values: string[] }[] {
  return data.columns
    .map((column, index) => {
      const seen = new Map<string, string>();
      if (index > 0 && column.format === "text") {
        for (let row = 1; row <= data.rows; row += 1) {
          const text = formatBudgetCell(cells[`${columnLetter(index)}${row}`], column, data.currency).trim();
          if (text && !seen.has(normalize(text))) seen.set(normalize(text), text);
        }
      }
      return { column: index, label: column.label, values: [...seen.values()].sort((a, b) => a.localeCompare(b, "es")) };
    })
    .filter((group) => group.values.length > 0);
}

// ----------------------------------------------------------------------------
// Lectura: IA, plan del día y exportaciones
// ----------------------------------------------------------------------------

export function budgetTable(data: BudgetSheetPayload): { header: string[]; rows: string[][]; total: { label: string; value: string } | null } {
  const cells = evaluateCells(data.gridCells);
  const rows = Array.from({ length: data.rows }, (_, i) => i + 1)
    .filter((row) => !isRowEmpty(data, row))
    .map((row) =>
      data.columns.map((column, i) => formatBudgetCell(cells[`${columnLetter(i)}${row}`], column, data.currency))
    );
  const main = mainTotalColumn(data);
  const total = main >= 0 ? budgetTotals(data, undefined, cells)[main] : null;
  return {
    header: data.columns.map((c) => c.label),
    rows,
    total: total && rows.length > 0 ? { label: "Total", value: total.text } : null,
  };
}

/** Presupuesto como texto para la IA y el detector de impacto. */
export function serializeBudget(title: string, data: BudgetSheetPayload): string {
  const table = budgetTable(data);
  const totals = budgetTotals(data)
    .map((total, i) => (total ? `${data.columns[i].label}: ${total.text}` : null))
    .filter(Boolean);
  return [
    `Presupuesto «${title}» · moneda ${data.currency} · ${table.rows.length} partidas`,
    `Columnas: ${table.header.join(" | ")}`,
    ...table.rows.map((row) => `- ${row.join(" | ")}`),
    ...(totals.length > 0 ? [`Totales automáticos: ${totals.join("; ")}`] : []),
  ].join("\n");
}
