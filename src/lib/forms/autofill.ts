// ============================================================================
// ANDROS — AUTO-LLENADO DE FICHAS: CONTRATO Y VALIDACIÓN (cliente y servidor)
//
// El modelo recibe la información en bruto + el esquema de cada ficha pedida
// y devuelve SOLO valores. Aquí se valida todo lo que devuelve:
//   · solo claves (`fieldKey`) que existen en la ficha; nunca campos «foto»;
//   · tipos correctos (número, fecha ISO, opción válida de la lista, sí/no);
//   · comprobación anti-invención: un número, fecha o texto que no aparece en
//     la información original se marca `needsReview` para que el usuario lo
//     confirme (p. ej. «próxima cita en 1 semana» → fecha calculada → revisar).
//   · valores plausibles para campos vacíos: se CONSERVAN marcados «Revisar»
//     (nunca se vacían); los rellenos genéricos («N/A», «Sin dato») se rechazan;
//   · fichas existentes: lo que el usuario ya escribió se conserva salvo que
//     la información pida cambiarlo explícitamente;
//   · `updateExisting` (por `nodeId`) y `createNew` (por `templateId`) van
//     separados: actualizar nunca crea nodos y solo lo marcado crea fichas.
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
  /**
   * Solo en fichas ya existentes: el valor que el usuario ya escribió. Se
   * conserva salvo que la información pida cambiarlo de forma explícita.
   */
  current?: FormFieldValue;
}

export interface AutofillSheetSchema {
  /** «F1», «F2»… (plantilla → ficha nueva) o «C1», «C2»… (ficha ya en el lienzo). */
  ref: string;
  title: string;
  category: string;
  /** `true` si es una ficha que ya está en el lienzo (se actualiza, nunca se copia). */
  existing: boolean;
  /** Ficha existente: id del nodo del lienzo que se actualiza. */
  nodeId?: string;
  /** Ficha nueva: id de la plantilla de la que se crea. */
  templateId?: string;
  /** `@Área` de la ficha existente (contexto para valores plausibles). */
  area?: string;
  fields: AutofillFieldSchema[];
}

/** Operación «actualizar ficha existente» (se identifica por `nodeId`). */
export type AutofillUpdateSchema = AutofillSheetSchema & { existing: true; nodeId: string };
/** Operación «crear ficha nueva» (se identifica por `templateId`). */
export type AutofillCreateSchema = AutofillSheetSchema & { existing: false; templateId: string };

export interface AutofillRequestBody {
  rawText: string;
  /** Fichas del lienzo que se actualizan en su sitio (0 nodos nuevos). */
  updateExisting: AutofillUpdateSchema[];
  /** Plantillas marcadas explícitamente: cada una crea exactamente 1 ficha. */
  createNew: AutofillCreateSchema[];
  /** Fecha local del usuario (AAAA-MM-DD) para resolver «mañana», «en 1 semana»… */
  today: string;
  /** (Sprint 24) Resumen de los nodos conectados (también son datos válidos). */
  context?: string;
  apiKey?: string;
}

export interface AutofillValue {
  value: FormFieldValue;
  /** `true` = valor inferido/plausible o dudoso: se muestra «Revisar». */
  needsReview: boolean;
}

export interface AutofillSheetResult {
  ref: string;
  /** Expediente / lote (p. ej. el nombre del paciente). Las del mismo grupo se cablean. */
  group: string;
  values: Record<string, AutofillValue>;
}

export interface AutofillUpdateResult extends AutofillSheetResult {
  nodeId: string;
}

export interface AutofillCreateResult extends AutofillSheetResult {
  templateId: string;
}

export interface AutofillResult {
  updateExisting: AutofillUpdateResult[];
  createNew: AutofillCreateResult[];
  notes: string;
}

export type AutofillResponse =
  | ({ ok: true; model: string } & AutofillResult)
  | { ok: false; issue: OracleIssue };

// ----------------------------------------------------------------------------
// Normalización y comprobación anti-invención
// ----------------------------------------------------------------------------

const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase();

const STOPWORDS = new Set([
  "para", "pero", "como", "cada", "desde", "hasta", "entre", "sobre", "tras", "este", "esta", "estos", "estas",
  "tiene", "tenia", "viene", "dias", "horas", "semana", "semanas", "meses", "años", "anos", "paciente", "llenar",
  "ficha", "fichas", "segun", "porque", "cuando", "donde", "también", "tambien", "mismo", "misma", "sera", "solo",
]);

/** Números escritos en el texto: «400mg» → 400, «120/80» → 120 y 80, «37,5» → 37.5. */
export function numbersInText(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/\d+(?:[.,]\d+)?/g)) {
    const n = Number(m[0].replace(",", "."));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

const WORD_NUMBERS: Record<string, number> = {
  un: 1, uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10,
  once: 11, doce: 12, quince: 15, veinte: 20, treinta: 30, cien: 100,
};

function numberIsGrounded(value: number, source: string, sourceNumbers: number[]): boolean {
  if (sourceNumbers.some((n) => Math.abs(n - value) < 1e-9)) return true;
  const words = normalize(source).split(/[^a-z]+/);
  return words.some((w) => WORD_NUMBERS[w] === value);
}

function textIsGrounded(value: string, sourceNorm: string, sourceNumbers: number[]): boolean {
  const words = normalize(value)
    .split(/[^a-z0-9ñ]+/)
    .filter((w) => w.length >= 4 && !/\d/.test(w) && !STOPWORDS.has(w));
  // Una cifra del texto original («cada 8 horas» ← «cada 8h») también ancla el valor.
  if (numbersInText(value).some((n) => sourceNumbers.includes(n))) return true;
  if (words.length === 0) {
    // Valores cortos («sí», «no», «A+»): basta con que aparezcan tal cual.
    const short = normalize(value).trim();
    return short.length > 0 && sourceNorm.includes(short);
  }
  // Basta con que una palabra significativa venga del texto (puede reformular).
  return words.some((w) => sourceNorm.includes(w.slice(0, Math.max(4, w.length - 2))));
}

function dateIsGrounded(iso: string, source: string, sourceNumbers: number[]): boolean {
  const [y, m, d] = iso.split("-").map(Number);
  // Día y mes escritos en el texto (12/05, 12 de mayo…) o el año completo.
  const hasDay = sourceNumbers.includes(d);
  const hasMonth =
    sourceNumbers.includes(m) ||
    normalize(source).includes(
      ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"][m - 1]
    );
  return (hasDay && hasMonth) || sourceNumbers.includes(y);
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
  const m = /-?\d+(?:[.,]\d+)?/.exec(raw.replace(/\s/g, ""));
  if (!m) return null;
  const n = Number(m[0].replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/** Valida y tipa un valor del modelo; `null` = sin dato utilizable. */
function coerceValue(
  field: AutofillFieldSchema,
  raw: unknown,
  source: string,
  sourceNorm: string,
  sourceNumbers: number[]
): AutofillValue | null {
  if (raw === null || raw === undefined || raw === "") return null;
  switch (field.type) {
    case "number": {
      const n = parseNumber(raw);
      if (n === null) return { value: null, needsReview: true };
      return { value: n, needsReview: !numberIsGrounded(n, source, sourceNumbers) };
    }
    case "date": {
      const iso = typeof raw === "string" ? toIsoDate(raw) : null;
      if (!iso) return { value: "", needsReview: true };
      return { value: iso, needsReview: !dateIsGrounded(iso, source, sourceNumbers) };
    }
    case "checkbox": {
      const truthy = raw === true || (typeof raw === "string" && /^(si|sí|true|yes|x)$/i.test(raw.trim()));
      const falsy = raw === false || (typeof raw === "string" && /^(no|false)$/i.test(raw.trim()));
      if (!truthy && !falsy) return { value: false, needsReview: true };
      return { value: truthy, needsReview: false };
    }
    case "select": {
      const options = field.options ?? [];
      if (options.length === 0) return null;
      const text = typeof raw === "string" ? normalize(raw).trim() : typeof raw === "number" ? String(raw) : "";
      const exact = options.find((o) => normalize(o).trim() === text);
      if (exact) return { value: exact, needsReview: !textIsGrounded(exact, sourceNorm, sourceNumbers) };
      // Opción parecida («pendiente de pago» → «Pendiente»); si no, la primera
      // opción válida. Nunca un valor fuera de la lista; siempre «Revisar».
      const loose = text ? options.find((o) => text.includes(normalize(o).trim()) || normalize(o).includes(text)) : undefined;
      return { value: loose ?? options[0], needsReview: true };
    }
    default: {
      const text = typeof raw === "string" ? raw.trim().slice(0, field.type === "textarea" ? 2000 : 300) : "";
      if (!text) return null;
      // Relleno genérico («N/A», «Sin dato», «Lorem ipsum»…) no es un valor útil.
      if (isPlaceholderText(text)) return { value: "", needsReview: true };
      return { value: text, needsReview: !textIsGrounded(text, sourceNorm, sourceNumbers) };
    }
  }
}

const PLACEHOLDER_PATTERN =
  /^(n\/?a|n\.a\.?|na|nd|n\/d|s\/d|-+|_+|\.+|\?+|x+|tbd|todo|pendiente de dato|sin datos?|sin informacion|no aplica|no especificad[oa]|no disponible|desconocid[oa]|ninguno|valor|texto|ejemplo|placeholder|lorem ipsum.*)$/;

/** `true` si el texto es un relleno genérico sin información. */
export function isPlaceholderText(text: string): boolean {
  return PLACEHOLDER_PATTERN.test(normalize(text).replace(/\s+/g, " ").trim());
}

const hasValue = (v: FormFieldValue | undefined): boolean =>
  v !== undefined && v !== null && v !== false && !(typeof v === "string" && v.trim() === "");

const sameValue = (a: FormFieldValue | undefined, b: FormFieldValue): boolean =>
  typeof a === "string" && typeof b === "string" ? normalize(a).trim() === normalize(b).trim() : a === b;

/** Valida los valores de una ficha contra su esquema. */
function sanitizeValues(
  schema: AutofillSheetSchema,
  valuesRaw: Record<string, unknown>,
  source: string,
  sourceNorm: string,
  sourceNumbers: number[]
): Record<string, AutofillValue> {
  const values: Record<string, AutofillValue> = {};
  for (const field of schema.fields) {
    if (!(field.key in valuesRaw)) continue;
    const entry = valuesRaw[field.key];
    const wrapped = entry && typeof entry === "object" && !Array.isArray(entry) ? (entry as Record<string, unknown>) : null;
    const coerced = coerceValue(field, wrapped ? wrapped.value : entry, source, sourceNorm, sourceNumbers);
    const userValue = schema.existing && hasValue(field.current);
    if (userValue) {
      // Respeto a lo que el usuario ya escribió: solo se cambia si la
      // información lo dice de forma explícita (valor anclado en el texto).
      if (!coerced || coerced.needsReview || !hasValue(coerced.value) || sameValue(field.current, coerced.value)) continue;
      values[field.key] = { value: coerced.value, needsReview: wrapped?.needsReview === true };
      continue;
    }
    if (!coerced) {
      if (wrapped?.needsReview === true) values[field.key] = { value: null, needsReview: true };
      continue;
    }
    // Un valor plausible (no anclado en el texto) se CONSERVA marcado «Revisar».
    values[field.key] = { value: coerced.value, needsReview: coerced.needsReview || wrapped?.needsReview === true };
  }
  return values;
}

const cleanGroup = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 60) : "");

/**
 * Valida la respuesta del modelo contra lo que se pidió. Garantías:
 *   · `updateExisting` solo contiene fichas pedidas como existentes, cada una
 *     UNA vez y con el `nodeId` de la petición (nunca uno que diga el modelo);
 *   · `createNew` contiene exactamente 1 resultado por plantilla marcada, con
 *     el `templateId` de la petición; ninguna plantilla no pedida;
 *   · toda ficha pedida vuelve (vacía si el modelo la omitió).
 * Acepta la forma nueva ({updateExisting, createNew}) y la antigua ({sheets}).
 */
export function sanitizeAutofillResult(
  raw: unknown,
  requested: { updateExisting: readonly AutofillSheetSchema[]; createNew: readonly AutofillSheetSchema[] },
  source: string
): AutofillResult {
  const root = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const list = [
    ...(Array.isArray(root.updateExisting) ? root.updateExisting : []),
    ...(Array.isArray(root.createNew) ? root.createNew : []),
    ...(Array.isArray(root.sheets) ? root.sheets : []),
  ];
  const updates = new Map(
    requested.updateExisting.filter((s) => s.existing && s.nodeId).map((s) => [s.ref, s] as const)
  );
  const creates = new Map(
    requested.createNew.filter((s) => !s.existing && s.templateId).map((s) => [s.ref, s] as const)
  );
  const sourceNorm = normalize(source);
  const sourceNumbers = numbersInText(source);
  const byRef = new Map<string, AutofillSheetResult>();

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const ref = typeof r.ref === "string" ? r.ref.trim() : "";
    const schema = updates.get(ref) ?? creates.get(ref);
    // Ref desconocida o repetida → se descarta (nada de copias inesperadas).
    if (!schema || byRef.has(ref)) continue;
    const valuesRaw = r.values && typeof r.values === "object" ? (r.values as Record<string, unknown>) : {};
    byRef.set(ref, {
      ref,
      group: cleanGroup(r.group) || "Lote",
      values: sanitizeValues(schema, valuesRaw, source, sourceNorm, sourceNumbers),
    });
  }

  const fallbackGroup = byRef.values().next().value?.group ?? "Lote";
  const resultFor = (ref: string): AutofillSheetResult => byRef.get(ref) ?? { ref, group: fallbackGroup, values: {} };
  const notes = typeof root.notes === "string" ? root.notes.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  return {
    updateExisting: [...updates.values()].map((s) => ({ ...resultFor(s.ref), nodeId: s.nodeId as string })),
    createNew: [...creates.values()].map((s) => ({ ...resultFor(s.ref), templateId: s.templateId as string })),
    notes,
  };
}

/** Fecha local AAAA-MM-DD. */
export function localIsoDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Texto del botón principal: dice exactamente qué va a pasar. */
export function autofillActionLabel(existing: number, created: number): string {
  if (existing > 0 && created > 0) {
    return `Llenar ${plural(existing, "existente", "existentes")} y crear ${plural(created, "nueva", "nuevas")}`;
  }
  if (existing > 0) return `Llenar ${plural(existing, "ficha existente", "fichas existentes")}`;
  if (created > 0) return `Crear y llenar ${plural(created, "ficha nueva", "fichas nuevas")}`;
  return "Elige qué fichas llenar";
}
