// ============================================================================
// ANDROS — MOTOR MÍNIMO DE HOJA DE CÁLCULO (tarjetas «Cálculo» y «Presupuesto»)
//
// Evalúa lo que la gente escribe en las celdas: números, + − × ÷, %, paréntesis,
// referencias (B2), comparadores (= <> < > <= >=), textos entre comillas y
//   SUMA / SUM · PROMEDIO / AVERAGE · MIN · MAX  (también sobre rangos B2:B6)
//   SI / IF · Y / AND · O / OR · NO / NOT · REDONDEAR / ROUND · CONTAR / COUNT
// Sin `eval`: un analizador recursivo propio. La fórmula se analiza a un árbol
// y se evalúa después, así que SI solo calcula la rama que toca
// (=SI(B1=0;0;A1/B1) nunca da #DIV/0!). Funciona en cliente y servidor.
// ============================================================================

import type { SpreadsheetCell } from "@/types/workspace";

export const SHEET_COLUMN_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
/** Límite de la cuadrícula editable de «Cálculo» (la tarjeta no pretende ser Excel). */
export const SHEET_MAX_ROWS = 14;
export const SHEET_MAX_COLUMNS = 4;
/** «Presupuesto» admite hojas bastante más largas. */
export const BUDGET_MAX_ROWS = 200;
export const BUDGET_MAX_COLUMNS = 10;

type Raw = Record<string, string>;
export type SheetValue = number | string | boolean;
export type EvaluatedCell = { value: SheetValue; error?: string };

class SheetError extends Error {}

const AGGREGATES: Record<string, (values: number[]) => number> = {
  SUM: (v) => v.reduce((a, b) => a + b, 0),
  SUMA: (v) => v.reduce((a, b) => a + b, 0),
  AVERAGE: (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0),
  PROMEDIO: (v) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0),
  MIN: (v) => (v.length ? Math.min(...v) : 0),
  MAX: (v) => (v.length ? Math.max(...v) : 0),
  COUNT: (v) => v.length,
  CONTAR: (v) => v.length,
};

type LogicName = "IF" | "AND" | "OR" | "NOT" | "ROUND";
const LOGIC: Record<string, LogicName> = {
  IF: "IF", SI: "IF",
  AND: "AND", Y: "AND",
  OR: "OR", O: "OR",
  NOT: "NOT", NO: "NOT",
  ROUND: "ROUND", REDONDEAR: "ROUND",
};

/** Número tal como lo escribe una persona: «1.200,50», «1200.5», «$ 300», «15%». */
export function parseLooseNumber(text: string): number | null {
  let t = text.trim().replace(/[$€£\s]/g, "");
  if (!t) return null;
  let percent = false;
  if (t.endsWith("%")) {
    percent = true;
    t = t.slice(0, -1);
  }
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d+,\d+$/.test(t)) t = t.replace(",", ".");
  else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(t)) t = t.replace(/,/g, "");
  if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
  const n = Number(t);
  return Number.isFinite(n) ? (percent ? n / 100 : n) : null;
}

/** Texto corto y legible para un número calculado («1.250», «3,5»). */
export function formatSheetNumber(value: number): string {
  if (!Number.isFinite(value)) return "#ERROR";
  const rounded = Math.round(value * 100) / 100;
  return rounded.toLocaleString("es", { maximumFractionDigits: 2 });
}

/** Texto visible de cualquier valor calculado. */
export function formatSheetValue(value: SheetValue): string {
  if (typeof value === "number") return formatSheetNumber(value);
  if (typeof value === "boolean") return value ? "VERDADERO" : "FALSO";
  return value;
}

interface Token {
  type: "num" | "str" | "ref" | "range" | "name" | "op" | "cmp" | "lp" | "rp" | "comma";
  text: string;
}

const COMPARATORS: Record<string, string> = { "≤": "<=", "≥": ">=", "≠": "<>", "!=": "<>" };

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  // «1,5» dentro de SI(…) es ambiguo: ahí la coma separa argumentos, salvo que
  // la fórmula use «;». En SUMA y compañía sigue siendo coma decimal, como siempre.
  const usesSemicolon = source.replace(/"[^"]*"/g, "").includes(";");
  const calls: (string | null)[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "“" || ch === "”") {
      let text = "";
      let j = i + 1;
      for (;;) {
        if (j >= source.length) throw new SheetError("#ERROR");
        const c = source[j];
        if (c === '"' || c === "“" || c === "”") {
          if (c === '"' && source[j + 1] === '"') {
            text += '"';
            j += 2;
            continue;
          }
          break;
        }
        text += c;
        j += 1;
      }
      tokens.push({ type: "str", text });
      i = j + 1;
      continue;
    }
    if (source.startsWith("#REF!", i)) throw new SheetError("#REF!");
    const rest = source.slice(i);
    const range = /^[A-Za-z]{1,2}\d{1,3}:[A-Za-z]{1,2}\d{1,3}/.exec(rest);
    if (range) {
      tokens.push({ type: "range", text: range[0].toUpperCase() });
      i += range[0].length;
      continue;
    }
    const ref = /^[A-Za-z]{1,2}\d{1,3}(?![A-Za-z(])/.exec(rest);
    if (ref) {
      tokens.push({ type: "ref", text: ref[0].toUpperCase() });
      i += ref[0].length;
      continue;
    }
    const name = /^[A-Za-zÁÉÍÓÚáéíóú]+(?=\()/.exec(rest);
    if (name) {
      tokens.push({ type: "name", text: name[0].toUpperCase() });
      i += name[0].length;
      continue;
    }
    const call = calls.filter((c) => c !== null).at(-1);
    const commaSeparates = !usesSemicolon && call != null && LOGIC[call] !== undefined;
    const num = (commaSeparates ? /^(\d+(\.\d+)?|\.\d+)/ : /^(\d+([.,]\d+)?|[.,]\d+)/).exec(rest);
    if (num) {
      tokens.push({ type: "num", text: num[0].replace(",", ".") });
      i += num[0].length;
      continue;
    }
    const cmp = /^(<=|>=|<>|!=|[<>=≤≥≠])/.exec(rest);
    if (cmp) {
      tokens.push({ type: "cmp", text: COMPARATORS[cmp[0]] ?? cmp[0] });
      i += cmp[0].length;
      continue;
    }
    if ("+-*/×÷^%".includes(ch)) tokens.push({ type: "op", text: ch === "×" ? "*" : ch === "÷" ? "/" : ch });
    else if (ch === "(") {
      const previous = tokens.at(-1);
      calls.push(previous?.type === "name" ? previous.text : null);
      tokens.push({ type: "lp", text: ch });
    } else if (ch === ")") {
      calls.pop();
      tokens.push({ type: "rp", text: ch });
    } else if (ch === "," || ch === ";") tokens.push({ type: "comma", text: ch });
    else throw new SheetError("#ERROR");
    i += 1;
  }
  return tokens;
}

function splitAddress(address: string): { col: number; row: number } {
  const m = /^([A-Z]{1,2})(\d{1,3})$/.exec(address);
  if (!m) throw new SheetError("#REF!");
  let col = 0;
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64);
  return { col, row: Number(m[2]) };
}

function columnName(col: number): string {
  let name = "";
  let n = col;
  while (n > 0) {
    const r = (n - 1) % 26;
    name = String.fromCharCode(65 + r) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/**
 * Calcula todas las celdas (con referencias entre sí). Una celda con fórmula
 * que falla guarda el error («#REF!», «#DIV/0!», «#CICLO!»); el texto libre
 * se muestra tal cual.
 */
export function computeSheet(raw: Raw): Record<string, SpreadsheetCell> {
  const values = evaluateSheet(raw);
  const out: Record<string, SpreadsheetCell> = {};
  for (const [address, cell] of Object.entries(values)) {
    out[address] = {
      raw: raw[address],
      computed: formatSheetValue(cell.value),
      ...(cell.error ? { error: cell.error } : {}),
    };
  }
  return out;
}

/**
 * Valores numéricos EXACTOS (sin redondear a 2 decimales) de las celdas que
 * resultan en un número. Lo usan las Fichas de Fórmula conectadas a la hoja.
 */
export function sheetNumericValues(cells: Record<string, SpreadsheetCell>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [address, cell] of Object.entries(evaluateSheet(rawOfCells(cells)))) {
    if (!cell.error && typeof cell.value === "number" && Number.isFinite(cell.value)) out[address] = cell.value;
  }
  return out;
}

/** Valor exacto (número, texto o verdadero/falso) de cada celda con contenido. */
export function evaluateCells(cells: Record<string, SpreadsheetCell>): Record<string, EvaluatedCell> {
  return evaluateSheet(rawOfCells(cells));
}

// ----------------------------------------------------------------------------
// Análisis: texto → árbol
// ----------------------------------------------------------------------------

type Ast =
  | { kind: "value"; value: SheetValue }
  | { kind: "ref"; address: string }
  | { kind: "range"; range: string }
  | { kind: "negate"; arg: Ast }
  | { kind: "percent"; arg: Ast }
  | { kind: "binary"; op: string; left: Ast; right: Ast }
  | { kind: "compare"; op: string; left: Ast; right: Ast }
  | { kind: "call"; name: string; args: Ast[] };

function parseFormula(source: string): Ast {
  const tokens = tokenize(source);
  let pos = 0;
  const peek = () => tokens[pos];
  const take = () => tokens[pos++];
  const isOp = (...ops: string[]) => peek()?.type === "op" && ops.includes(peek().text);

  const parseComparison = (): Ast => {
    let left = parseSum();
    while (peek()?.type === "cmp") left = { kind: "compare", op: take().text, left, right: parseSum() };
    return left;
  };
  const parseSum = (): Ast => {
    let left = parseTerm();
    while (isOp("+", "-")) left = { kind: "binary", op: take().text, left, right: parseTerm() };
    return left;
  };
  const parseTerm = (): Ast => {
    let left = parsePower();
    while (isOp("*", "/")) left = { kind: "binary", op: take().text, left, right: parsePower() };
    return left;
  };
  const parsePower = (): Ast => {
    const base = parseUnary();
    if (!isOp("^")) return base;
    take();
    return { kind: "binary", op: "^", left: base, right: parsePower() };
  };
  const parseUnary = (): Ast => {
    if (isOp("-", "+")) return take().text === "-" ? { kind: "negate", arg: parseUnary() } : parseUnary();
    let atom = parseAtom();
    while (isOp("%")) {
      take();
      atom = { kind: "percent", arg: atom };
    }
    return atom;
  };
  const parseAtom = (): Ast => {
    const token = take();
    if (!token) throw new SheetError("#ERROR");
    if (token.type === "num") return { kind: "value", value: Number(token.text) };
    if (token.type === "str") return { kind: "value", value: token.text };
    if (token.type === "ref") return { kind: "ref", address: token.text };
    if (token.type === "range") return { kind: "range", range: token.text };
    if (token.type === "lp") {
      const inner = parseComparison();
      if (take()?.type !== "rp") throw new SheetError("#ERROR");
      return inner;
    }
    if (token.type === "name") {
      const known = AGGREGATES[token.text] !== undefined || LOGIC[token.text] !== undefined;
      if (!known || take()?.type !== "lp") throw new SheetError("#NOMBRE?");
      const args: Ast[] = [];
      if (peek()?.type !== "rp") {
        for (;;) {
          args.push(parseComparison());
          if (peek()?.type !== "comma") break;
          take();
        }
      }
      if (take()?.type !== "rp") throw new SheetError("#ERROR");
      return { kind: "call", name: token.text, args };
    }
    throw new SheetError("#ERROR");
  };

  const ast = parseComparison();
  if (pos < tokens.length) throw new SheetError("#ERROR");
  return ast;
}

// ----------------------------------------------------------------------------
// Evaluación
// ----------------------------------------------------------------------------

/** El texto cuenta como 0 (como en Excel); verdadero/falso, como 1/0. */
function toNumber(value: SheetValue): number {
  if (typeof value === "number") return value;
  return value === true ? 1 : 0;
}

function toBoolean(value: SheetValue): boolean {
  return typeof value === "string" ? value.trim() !== "" : Boolean(value);
}

/** Una celda vacía equivale a 0 y a "". El texto no distingue mayúsculas. */
function compareValues(op: string, a: SheetValue, b: SheetValue): boolean {
  let left = a;
  let right = b;
  if (left === "" && typeof right !== "string") left = typeof right === "boolean" ? false : 0;
  if (right === "" && typeof left !== "string") right = typeof left === "boolean" ? false : 0;
  let order: number;
  if (typeof left === "string" && typeof right === "string") {
    order = left.trim().localeCompare(right.trim(), "es", { sensitivity: "accent" });
  } else if (typeof left === "string") {
    order = 1; // Como en Excel: cualquier texto va después de los números.
  } else if (typeof right === "string") {
    order = -1;
  } else {
    order = toNumber(left) - toNumber(right);
  }
  switch (op) {
    case "=": return order === 0;
    case "<>": return order !== 0;
    case "<": return order < 0;
    case ">": return order > 0;
    case "<=": return order <= 0;
    default: return order >= 0;
  }
}

function evaluateSheet(raw: Raw): Record<string, EvaluatedCell> {
  const cache = new Map<string, EvaluatedCell>();
  const visiting = new Set<string>();

  const evalCell = (address: string): EvaluatedCell => {
    const hit = cache.get(address);
    if (hit) return hit;
    const text = (raw[address] ?? "").trim();
    let result: EvaluatedCell;
    if (!text.startsWith("=")) {
      const n = parseLooseNumber(text);
      result = n !== null ? { value: n } : { value: text };
    } else {
      if (visiting.has(address)) return { value: "#CICLO!", error: "#CICLO!" };
      visiting.add(address);
      try {
        const ast = parseFormula(text.slice(1));
        const value = evaluate(ast);
        // «=B2» con B2 vacía muestra 0, como siempre.
        if (ast.kind === "ref" && value === "") result = { value: 0 };
        else result = { value };
        if (typeof value === "number" && !Number.isFinite(value)) throw new SheetError("#ERROR");
      } catch (error) {
        const code = error instanceof SheetError ? error.message : "#ERROR";
        result = { value: code, error: code };
      } finally {
        visiting.delete(address);
      }
    }
    cache.set(address, result);
    return result;
  };

  const valueOf = (address: string): SheetValue => {
    const cell = evalCell(address);
    if (cell.error) throw new SheetError(cell.error);
    return cell.value;
  };

  const rangeValues = (range: string): number[] => {
    const [a, b] = range.split(":");
    const from = splitAddress(a);
    const to = splitAddress(b);
    const values: number[] = [];
    for (let row = Math.min(from.row, to.row); row <= Math.max(from.row, to.row); row += 1) {
      for (let col = Math.min(from.col, to.col); col <= Math.max(from.col, to.col); col += 1) {
        const address = `${columnName(col)}${row}`;
        if (!(address in raw)) continue;
        // Los rangos solo suman números (el texto se ignora, como en Excel).
        const value = valueOf(address);
        if (typeof value === "number") values.push(value);
      }
    }
    return values;
  };

  const callLogic = (name: LogicName, args: Ast[]): SheetValue => {
    if (args.length === 0) throw new SheetError("#ERROR");
    switch (name) {
      case "IF": {
        if (args.length < 2 || args.length > 3) throw new SheetError("#ERROR");
        // Solo se evalúa la rama elegida.
        if (toBoolean(evaluate(args[0]))) return evaluate(args[1]);
        return args[2] ? evaluate(args[2]) : "";
      }
      case "AND":
        return args.every((arg) => toBoolean(evaluate(arg)));
      case "OR":
        return args.some((arg) => toBoolean(evaluate(arg)));
      case "NOT":
        if (args.length !== 1) throw new SheetError("#ERROR");
        return !toBoolean(evaluate(args[0]));
      case "ROUND": {
        if (args.length > 2) throw new SheetError("#ERROR");
        const digits = args[1] ? Math.trunc(toNumber(evaluate(args[1]))) : 0;
        const factor = 10 ** Math.max(-9, Math.min(9, digits));
        return Math.round(toNumber(evaluate(args[0])) * factor) / factor;
      }
    }
  };

  const evaluate = (ast: Ast): SheetValue => {
    switch (ast.kind) {
      case "value":
        return ast.value;
      case "ref":
        return valueOf(ast.address);
      case "range":
        return rangeValues(ast.range).reduce((a, b) => a + b, 0);
      case "negate":
        return -toNumber(evaluate(ast.arg));
      case "percent":
        return toNumber(evaluate(ast.arg)) / 100;
      case "compare":
        return compareValues(ast.op, evaluate(ast.left), evaluate(ast.right));
      case "binary": {
        const left = toNumber(evaluate(ast.left));
        const right = toNumber(evaluate(ast.right));
        if (ast.op === "+") return left + right;
        if (ast.op === "-") return left - right;
        if (ast.op === "*") return left * right;
        if (ast.op === "^") return left ** right;
        if (right === 0) throw new SheetError("#DIV/0!");
        return left / right;
      }
      case "call": {
        const logic = LOGIC[ast.name];
        if (logic) return callLogic(logic, ast.args);
        return AGGREGATES[ast.name](
          ast.args.flatMap((arg) => (arg.kind === "range" ? rangeValues(arg.range) : [toNumber(evaluate(arg))]))
        );
      }
    }
  };

  const out: Record<string, EvaluatedCell> = {};
  for (const address of Object.keys(raw)) {
    const text = raw[address];
    if (typeof text !== "string" || text.trim() === "") continue;
    out[address] = evalCell(address);
  }
  return out;
}

// ----------------------------------------------------------------------------
// Filas: copiar y quitar conservando las fórmulas
// ----------------------------------------------------------------------------

/** Referencia (B2) o rango (B2:B6) que no forma parte de un nombre ni de una función. */
const REFERENCE = /(^|[^A-Za-z0-9_])([A-Za-z]{1,2})(\d{1,3})(?::([A-Za-z]{1,2})(\d{1,3}))?(?![A-Za-z0-9_(])/g;

/** Aplica `change` a la fórmula sin tocar los textos entre comillas. */
function outsideQuotes(formula: string, change: (part: string) => string): string {
  return formula
    .split(/("[^"]*")/)
    .map((part) => (part.startsWith('"') ? part : change(part)))
    .join("");
}

/**
 * Fórmula de una fila llevada a otra: se mueven las referencias a SU fila
 * (=C1*D1 → =C5*D5) y se dejan las que apuntan a otras, como un tipo de cambio.
 */
export function shiftFormulaRow(formula: string, fromRow: number, toRow: number): string {
  if (!formula.startsWith("=")) return formula;
  return outsideQuotes(formula, (part) =>
    part.replace(REFERENCE, (whole, before: string, c1: string, r1: string, c2?: string, r2?: string) => {
      const move = (row: string) => (Number(row) === fromRow ? toRow : Number(row));
      return c2 && r2 ? `${before}${c1}${move(r1)}:${c2}${move(r2)}` : `${before}${c1}${move(r1)}`;
    })
  );
}

/** Quita una fila: sube las de abajo y corrige las fórmulas (lo perdido da #REF!). */
export function removeSheetRow(raw: Raw, row: number): Raw {
  const fix = (formula: string) =>
    outsideQuotes(formula, (part) =>
      part.replace(REFERENCE, (whole, before: string, c1: string, r1: string, c2?: string, r2?: string) => {
        const a = Number(r1);
        if (!c2 || !r2) return a === row ? `${before}#REF!` : `${before}${c1}${a > row ? a - 1 : a}`;
        const start = Math.min(a, Number(r2));
        const end = Math.max(a, Number(r2));
        const newStart = start > row ? start - 1 : start;
        const newEnd = end >= row ? end - 1 : end;
        return newEnd < newStart ? `${before}#REF!` : `${before}${c1}${newStart}:${c2}${newEnd}`;
      })
    );
  const out: Raw = {};
  for (const [address, text] of Object.entries(raw)) {
    const { row: current } = splitAddress(address);
    if (current === row) continue;
    const target = current > row ? address.replace(/\d+$/, String(current - 1)) : address;
    out[target] = text.startsWith("=") ? fix(text) : text;
  }
  return out;
}

/** Texto crudo de cada celda (lo que la persona escribió). */
export function rawOfCells(cells: Record<string, SpreadsheetCell>): Raw {
  return Object.fromEntries(Object.entries(cells).map(([address, cell]) => [address, cell.raw]));
}

/** Cambia una celda y recalcula toda la hoja (las fórmulas que dependen de ella se actualizan). */
export function setSheetCell(
  cells: Record<string, SpreadsheetCell>,
  address: string,
  text: string
): Record<string, SpreadsheetCell> {
  const raw = rawOfCells(cells);
  if (text.trim() === "") delete raw[address];
  else raw[address] = text.slice(0, 120);
  return computeSheet(raw);
}
