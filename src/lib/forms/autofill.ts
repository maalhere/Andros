// ============================================================================
// ANDROS — LLENADO DE FICHAS CON IA: CONTRATO Y VALIDACIÓN (cliente y servidor)
//
// El modelo recibe la información en bruto + el esquema de cada ficha pedida
// y devuelve SOLO valores. Nada de lo que devuelve se aplica sin pasar por aquí
// y por la vista previa:
//   · «Fichas existentes» (por `nodeId`) y «fichas nuevas» (por `templateId`)
//     van en listas separadas. Las refs y los ids salen de la PETICIÓN: el
//     modelo no puede elegir otra ficha ni crear de más.
//   · Dentro de una ficha existente, los campos VACÍOS (`newValues`) van aparte
//     de los que YA TIENEN DATO (`existingValues`): estos últimos solo se
//     proponen si la información lo dice, y nunca se aplican solos.
//   · Solo claves que existen, nunca fotos, y con el tipo correcto.
//   · Todo valor que no esté literalmente en la información (deducido,
//     calculado, convertido o propuesto) lleva `suggested: true`.
// ============================================================================

import type { FormFieldType, FormFieldValue } from "@/types/workspace";
import type { OracleIssue } from "@/types/oracle";

/** Tope de la información en bruto (cabe holgada en el contexto de 12 000 caracteres). */
export const AUTOFILL_MAX_RAW_CHARS = 8000;
/** Fichas distintas que se pueden pedir de una vez. */
export const AUTOFILL_MAX_REQUEST_SHEETS = 6;
export const AUTOFILL_MAX_FIELDS = 40;
/** (Sprint 24) Resumen de los nodos conectados a las fichas del lienzo. */
export const AUTOFILL_MAX_CONTEXT_CHARS = 3000;

export interface AutofillFieldSchema {
  key: string;
  label: string;
  type: Exclude<FormFieldType, "photo">;
  unit?: string;
  options?: string[];
  /** Lo que ya hay escrito. Ausente = campo vacío. */
  current?: string | number | boolean;
}

interface SheetSchemaBase {
  /** «C1»… (ficha del lienzo) o «F1»… (plantilla). */
  ref: string;
  title: string;
  category: string;
  fields: AutofillFieldSchema[];
}

export interface AutofillUpdateSchema extends SheetSchemaBase {
  nodeId: string;
}

export interface AutofillCreateSchema extends SheetSchemaBase {
  templateId: string;
}

export interface AutofillRequest {
  updateExisting: AutofillUpdateSchema[];
  createNew: AutofillCreateSchema[];
}

export interface AutofillRequestBody extends AutofillRequest {
  rawText: string;
  /** Fecha local del usuario (AAAA-MM-DD) para resolver «mañana», «en 1 semana»… */
  today: string;
  /** Proponer también un valor para lo que la información no dice (siempre «Sugerido»). */
  suggestMissing: boolean;
  /** (Sprint 24) Resumen de los nodos conectados (también son datos válidos). */
  context?: string;
  apiKey?: string;
}

export interface AutofillValue {
  value: Exclude<FormFieldValue, null>;
  /** No está literalmente en la información: la persona debe confirmarlo. */
  suggested: boolean;
  /** Además, los datos de la información que el modelo ve ambiguos o incompletos. */
  needsReview: boolean;
}

interface SheetResultBase {
  ref: string;
  /** Expediente / lote (p. ej. el nombre del paciente). Las del mismo grupo se cablean. */
  group: string;
  /** Campos que estaban vacíos. */
  newValues: Record<string, AutofillValue>;
}

export interface AutofillUpdateResult extends SheetResultBase {
  nodeId: string;
  /** Campos que YA tenían dato: propuesta de cambio, nunca automática. */
  existingValues: Record<string, AutofillValue>;
}

export interface AutofillCreateResult extends SheetResultBase {
  templateId: string;
}

export interface AutofillResult {
  updateExisting: AutofillUpdateResult[];
  createNew: AutofillCreateResult[];
  notes: string;
}

export type AutofillResponse = ({ ok: true; model: string } & AutofillResult) | { ok: false; issue: OracleIssue };

// ----------------------------------------------------------------------------
// Normalización y comprobación anti-invención
// ----------------------------------------------------------------------------

const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

/** En estas categorías nunca se proponen datos que la información no trae. */
export function allowsPlausibleValues(category: string): boolean {
  return !/\b(salud|clinic\w*|medic\w*|paciente\w*|enfermer\w*|farmac\w*)\b/.test(normalize(category));
}

const STOPWORDS = new Set([
  "para", "pero", "como", "cada", "desde", "hasta", "entre", "sobre", "tras", "este", "esta", "estos", "estas",
  "tiene", "tenia", "viene", "dias", "horas", "semana", "semanas", "meses", "anos", "paciente", "llenar",
  "ficha", "fichas", "segun", "porque", "cuando", "donde", "tambien", "mismo", "misma", "sera", "solo",
]);

/** «45,000» o «1.234.567»: separadores de miles. */
const THOUSANDS = /^\d{1,3}(?:[.,]\d{3})+$/;

/** Números escritos en el texto: «400mg» → 400, «120/80» → 120 y 80, «37,5» → 37.5, «45,000» → 45000. */
export function numbersInText(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(?<![\p{L}\d.,-])-\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*/gu)) {
    const raw = m[0];
    const n = Number(raw.replace(",", "."));
    if (Number.isFinite(n)) out.push(n);
    const digits = raw.replace("-", "");
    if (THOUSANDS.test(digits)) out.push(Number(digits.replace(/[.,]/g, "")) * (raw.startsWith("-") ? -1 : 1));
  }
  return out;
}

const WORD_NUMBERS: Record<string, number> = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
  once: 11, doce: 12, quince: 15, veinte: 20, treinta: 30, cien: 100,
};

/** Información original ya preparada para comparar. */
interface Source {
  norm: string;
  words: Set<string>;
  numbers: number[];
}

function prepareSource(text: string): Source {
  const norm = normalize(text);
  return { norm, words: new Set(norm.split(/[^a-z0-9ñ]+/)), numbers: numbersInText(text) };
}

const hasNumber = (source: Source, value: number) =>
  source.numbers.some((n) => Math.abs(n - value) < 1e-9) ||
  Object.entries(WORD_NUMBERS).some(([word, n]) => n === value && source.words.has(word));

/** Un texto es literal si TODAS sus cifras y la mayoría de sus palabras salen de la información. */
function textIsGrounded(value: string, source: Source): boolean {
  if (numbersInText(value).some((n) => !hasNumber(source, n))) return false;
  const words = normalize(value)
    .split(/[^a-z0-9ñ]+/)
    .filter((w) => w.length >= 4 && !/\d/.test(w) && !STOPWORDS.has(w));
  if (words.length === 0) {
    // Valores cortos («sí», «A+», «400 mg»): cada trozo debe aparecer tal cual.
    const parts = normalize(value).split(/\s+/).filter(Boolean);
    return parts.length > 0 && parts.every((p) => (/^[a-z]{1,3}$/.test(p) ? source.words.has(p) : source.norm.includes(p)));
  }
  const found = words.filter((w) => source.norm.includes(w.slice(0, Math.max(4, w.length - 2))));
  return found.length / words.length >= 0.6;
}

const MONTHS = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
];

/** Día y mes escritos (12/05, 12 de mayo) y, si el texto da años, uno de ellos. */
function dateIsGrounded(iso: string, source: Source): boolean {
  const [y, m, d] = iso.split("-").map(Number);
  const years = source.numbers.filter((n) => Number.isInteger(n) && n >= 1900 && n <= 2200);
  if (years.length > 0 && !years.includes(y)) return false;
  return source.numbers.includes(d) && (source.numbers.includes(m) || source.words.has(MONTHS[m - 1]));
}

function toIsoDate(raw: string): string | null {
  const text = raw.trim();
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(text);
  if (m) return valid(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text);
  if (m) return valid(+m[3], +m[2], +m[1]);
  return null;
  function valid(y: number, mo: number, d: number): string | null {
    const date = new Date(Date.UTC(y, mo - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null;
    return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }
}

function parseNumber(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const m = /-?\d+(?:[.,]\d+)*/.exec(raw.replace(/\s/g, ""));
  if (!m) return null;
  const n = Number(THOUSANDS.test(m[0].replace("-", "")) ? m[0].replace(/[.,]/g, "") : m[0].replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/** Rellenos genéricos que no son un dato. */
export function isPlaceholderText(text: string): boolean {
  const t = normalize(text).replace(/[.\s]+$/g, "").trim();
  return (
    /^(n\/?a|n\.a|no aplica|sin datos?|sin informacion|no especificad[oa]|no disponible|desconocid[oa]|por definir|por confirmar|tbd|xx+|-+|\?+|\[.*\])$/.test(t) ||
    t.startsWith("lorem ipsum")
  );
}

/** Valida y tipa un valor del modelo; `null` = sin dato utilizable. `grounded`: está en la información. */
function coerceValue(
  field: AutofillFieldSchema,
  raw: unknown,
  source: Source
): { value: Exclude<FormFieldValue, null>; grounded: boolean } | null {
  switch (field.type) {
    case "number": {
      const n = parseNumber(raw);
      return n === null ? null : { value: n, grounded: hasNumber(source, n) };
    }
    case "date": {
      const iso = typeof raw === "string" ? toIsoDate(raw) : null;
      return iso ? { value: iso, grounded: dateIsGrounded(iso, source) } : null;
    }
    case "checkbox": {
      const truthy = raw === true || (typeof raw === "string" && /^(si|sí|true|yes|x)$/i.test(raw.trim()));
      const falsy = raw === false || (typeof raw === "string" && /^(no|false)$/i.test(raw.trim()));
      if (!truthy && !falsy) return null;
      return { value: truthy, grounded: textIsGrounded(field.label, source) };
    }
    case "select": {
      const text = typeof raw === "string" ? normalize(raw).trim() : "";
      const option = text ? field.options?.find((o) => normalize(o).trim() === text) : undefined;
      return option ? { value: option, grounded: textIsGrounded(option, source) } : null;
    }
    default: {
      const text = typeof raw === "string" ? raw.trim().slice(0, field.type === "textarea" ? 2000 : 300) : "";
      return !text || isPlaceholderText(text) ? null : { value: text, grounded: textIsGrounded(text, source) };
    }
  }
}

/** ¿El campo tenía dato? (una casilla sin marcar cuenta como vacía). */
function hasCurrent(field: AutofillFieldSchema): boolean {
  const v = field.current;
  if (v === undefined || v === false) return false;
  return typeof v !== "string" || v.trim() !== "";
}

function sameValue(a: unknown, b: unknown): boolean {
  if (typeof a === "string" && typeof b === "string") return normalize(a).trim() === normalize(b).trim();
  return a === b;
}

function readValues(
  raw: unknown,
  schema: SheetSchemaBase,
  source: Source,
  suggestMissing: boolean
): { newValues: Record<string, AutofillValue>; existingValues: Record<string, AutofillValue> } {
  const values = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const plausibleOk = suggestMissing && allowsPlausibleValues(schema.category);
  const newValues: Record<string, AutofillValue> = {};
  const existingValues: Record<string, AutofillValue> = {};
  for (const field of schema.fields) {
    if (!Object.prototype.hasOwnProperty.call(values, field.key)) continue;
    const entry = values[field.key];
    const wrapped = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : null;
    const origin = wrapped?.origin;
    if (origin === "plausible" && !plausibleOk) continue;
    const coerced = coerceValue(field, wrapped ? wrapped.value : entry, source);
    if (!coerced) continue;
    const suggested = !coerced.grounded || origin === "inferred" || origin === "plausible";
    const value: AutofillValue = {
      value: coerced.value,
      suggested,
      needsReview: suggested || wrapped?.needsReview === true,
    };
    if (hasCurrent(field)) {
      // Lo que la persona ya escribió solo se propone cambiar si la información lo dice.
      if (!suggested && !sameValue(value.value, field.current)) existingValues[field.key] = value;
    } else if (value.value !== false) {
      newValues[field.key] = value;
    }
  }
  return { newValues, existingValues };
}

function byRef(raw: unknown): Map<string, Record<string, unknown>> {
  const map = new Map<string, Record<string, unknown>>();
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const ref = typeof r.ref === "string" ? r.ref.trim() : "";
    if (ref && !map.has(ref)) map.set(ref, r);
  }
  return map;
}

/**
 * Valida la respuesta del modelo contra lo que se PIDIÓ. Vuelve exactamente una
 * entrada por ficha pedida (vacía si el modelo la omitió) y ninguna más.
 */
export function sanitizeAutofillResult(
  raw: unknown,
  request: AutofillRequest,
  sourceText: string,
  options: { suggestMissing?: boolean } = {}
): AutofillResult {
  const root = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const updates = byRef(root.updateExisting);
  const creates = byRef(root.createNew);
  const source = prepareSource(sourceText);
  const suggestMissing = options.suggestMissing === true;
  const groupOf = (r: Record<string, unknown> | undefined) =>
    (typeof r?.group === "string" ? r.group.replace(/\s+/g, " ").trim().slice(0, 60) : "") || "Lote";

  return {
    updateExisting: request.updateExisting.map((schema) => {
      const r = updates.get(schema.ref);
      return { ref: schema.ref, nodeId: schema.nodeId, group: groupOf(r), ...readValues(r?.values, schema, source, suggestMissing) };
    }),
    createNew: request.createNew.map((schema) => {
      const r = creates.get(schema.ref);
      const { newValues } = readValues(r?.values, schema, source, suggestMissing);
      return { ref: schema.ref, templateId: schema.templateId, group: groupOf(r), newValues };
    }),
    notes: typeof root.notes === "string" ? root.notes.replace(/\s+/g, " ").trim().slice(0, 300) : "",
  };
}

/** Texto del botón: dice exactamente qué se va a preparar. */
export function autofillActionLabel(existing: number, created: number): string {
  if (existing + created === 0) return "Preparar llenado";
  const part = (n: number, one: string, many: string) => (n > 0 ? `${n} ${n === 1 ? one : many}` : "");
  const parts = [part(existing, "existente", "existentes"), part(created, "nueva", "nuevas")].filter(Boolean);
  return `Preparar ${parts.join(" y ")}`;
}

/** Fecha local AAAA-MM-DD. */
export function localIsoDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
