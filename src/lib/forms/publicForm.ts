// ============================================================================
// ANDROS — FORMULARIO PÚBLICO: MODELO Y VALIDACIÓN (funciones puras)
//   · El servidor entrega solo la estructura (`read_form`): título y campos, sin
//     valores ni fotos. Aquí se valida con los sanitizadores de las fichas.
//   · Las respuestas se validan dos veces: aquí (mensajes por campo) y en la
//     base (`submit_form`, que es la que manda).
// ============================================================================

import type { FormFieldType, FormFieldValue } from "@/types/workspace";
import { isIsoDay } from "@/lib/calendar/calendarCard";
import {
  FORM_MAX_FIELDS,
  FORM_MAX_TEXT_CHARS,
  sanitizeFieldDef,
  sanitizeFormField,
  uniqueFieldKeys,
} from "./formSchema";

/** Token del enlace: 32 bytes (256 bits) en base64url → 43 caracteres. */
export const FORM_TOKEN_BYTES = 32;
export const FORM_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43,86}$/;

/** Nombre del campo trampa (invisible para personas). */
export const HONEYPOT_FIELD = "sitio_web";
export const ANSWER_PREFIX = "c:";
/** Una respuesta más rápida que esto no la escribió una persona. */
export const MIN_FILL_MS = 3_000;
/** Un formulario abierto más tiempo que esto pide recargar. */
export const MAX_FILL_MS = 24 * 60 * 60_000;

/** Texto corto: lo mismo que admite el campo dentro de la ficha. */
export const SHORT_TEXT_MAX = 400;

/** Las fotos no se responden desde fuera. */
export type PublicFieldType = Exclude<FormFieldType, "photo">;

export interface PublicFormField {
  id: string;
  label: string;
  type: PublicFieldType;
  unit?: string;
  options?: string[];
}

export interface PublicForm {
  title: string;
  fields: PublicFormField[];
}

export type PublicFormResult =
  | { status: "open"; form: PublicForm }
  | { status: "expired" | "full" | "closed" | "unavailable" };

/** Respuesta de `read_form` → formulario validado. */
export function sanitizePublicForm(raw: unknown): PublicFormResult {
  if (!raw || typeof raw !== "object") return { status: "closed" };
  const o = raw as Record<string, unknown>;
  if (o.status === "expired" || o.status === "full") return { status: o.status };
  if (o.status !== "open") return { status: "closed" };
  const fields = uniqueFieldKeys(
    (Array.isArray(o.fields) ? o.fields : []).flatMap((item) => {
      const def = sanitizeFieldDef(item);
      return def && def.type !== "photo" ? [def] : [];
    })
  )
    .slice(0, FORM_MAX_FIELDS)
    .map(
      (def): PublicFormField => ({
        id: def.id,
        label: def.label,
        type: def.type as PublicFieldType,
        ...(def.unit ? { unit: def.unit } : {}),
        ...(def.type === "select" ? { options: def.options ?? [] } : {}),
      })
    );
  if (fields.length === 0) return { status: "closed" };
  const title = typeof o.title === "string" ? o.title.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  return { status: "open", form: { title: title || "Formulario", fields } };
}

export interface ParsedAnswers {
  values: Record<string, FormFieldValue>;
  /** Error por id de campo. */
  errors: Record<string, string>;
  /** Error del formulario entero (p. ej. nada que enviar). */
  formError: string | null;
}

function parseField(field: PublicFormField, raw: string): { value: FormFieldValue; error?: string } {
  // El sanitizador de las fichas decide el valor; aquí solo se explica el motivo.
  const clean = (value: FormFieldValue): FormFieldValue =>
    sanitizeFormField({ ...field, fieldKey: "campo", value })?.value ?? null;
  const text = raw.trim();
  switch (field.type) {
    case "checkbox":
      return { value: clean(raw === "on") };
    case "number": {
      if (!text) return { value: null };
      const value = clean(text);
      return value === null ? { value, error: "Escribe un número." } : { value };
    }
    case "date":
      if (text && !isIsoDay(text)) return { value: "", error: "Elige una fecha válida." };
      return { value: clean(text) };
    case "select":
      if (text && !(field.options ?? []).includes(text)) return { value: "", error: "Elige una opción de la lista." };
      return { value: clean(text) };
    default: {
      const max = field.type === "textarea" ? FORM_MAX_TEXT_CHARS : SHORT_TEXT_MAX;
      if (text.length > max) return { value: "", error: `Como máximo, ${max} caracteres.` };
      return { value: clean(text) };
    }
  }
}

const isFilled = (value: FormFieldValue): boolean =>
  value !== null && value !== false && (typeof value !== "string" || value.trim() !== "");

/** Valida lo enviado contra los campos del formulario. Lo que sobra se ignora. */
export function parseAnswers(fields: readonly PublicFormField[], read: (id: string) => string | null): ParsedAnswers {
  const values: Record<string, FormFieldValue> = {};
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const { value, error } = parseField(field, read(field.id) ?? "");
    values[field.id] = value;
    if (error) errors[field.id] = error;
  }
  const nothing = Object.keys(errors).length === 0 && !Object.values(values).some(isFilled);
  return { values, errors, formError: nothing ? "Responde al menos un campo." : null };
}

export type SubmitOutcome = "ok" | "closed" | "expired" | "full" | "invalid";

export const SUBMIT_MESSAGES: Record<Exclude<SubmitOutcome, "ok">, string> = {
  closed: "Este formulario ya no está disponible.",
  expired: "Este formulario ya caducó.",
  full: "Este formulario ya recibió todas las respuestas que admitía.",
  invalid: "El formulario cambió mientras lo llenabas. Recarga la página e inténtalo de nuevo.",
};

// ----------------------------------------------------------------------------
// Respuestas guardadas (vista dentro de la ficha)
// ----------------------------------------------------------------------------

export interface FormAnswer {
  id: string;
  label: string;
  type: PublicFieldType;
  unit?: string;
  value: FormFieldValue;
}

export interface FormSubmission {
  id: string;
  submittedAt: string;
  answers: FormAnswer[];
}

export function sanitizeSubmission(raw: unknown): FormSubmission | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.submitted_at !== "string" || !Number.isFinite(Date.parse(o.submitted_at))) {
    return null;
  }
  const answers = (Array.isArray(o.answers) ? o.answers : []).flatMap((item): FormAnswer[] => {
    const field = sanitizeFormField({ ...(item as object), fieldKey: "campo" });
    if (!field || field.type === "photo") return [];
    return [
      {
        id: field.id,
        label: field.label,
        type: field.type,
        ...(field.unit ? { unit: field.unit } : {}),
        value: field.value,
      },
    ];
  });
  return { id: o.id, submittedAt: o.submitted_at, answers: answers.slice(0, FORM_MAX_FIELDS) };
}

// ----------------------------------------------------------------------------
// Enlaces (modal «Compartir formulario»)
// ----------------------------------------------------------------------------

export interface FormLink {
  id: string;
  expiresAt: string;
  maxSubmissions: number;
  submissionCount: number;
  revoked: boolean;
  createdAt: string;
}

export function sanitizeFormLink(raw: unknown): FormLink | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  if (typeof o.id !== "string" || typeof o.expires_at !== "string") return null;
  return {
    id: o.id,
    expiresAt: o.expires_at,
    maxSubmissions: Number(o.max_submissions) || 0,
    submissionCount: Number(o.submission_count) || 0,
    revoked: o.revoked_at !== null && o.revoked_at !== undefined,
    createdAt: typeof o.created_at === "string" ? o.created_at : o.expires_at,
  };
}

export type FormLinkState = "active" | "revoked" | "expired" | "full";

export function formLinkState(link: FormLink, now: number): FormLinkState {
  if (link.revoked) return "revoked";
  if (Date.parse(link.expiresAt) <= now) return "expired";
  return link.submissionCount >= link.maxSubmissions ? "full" : "active";
}

export const LINK_STATE_LABELS: Record<FormLinkState, string> = {
  active: "Activo",
  revoked: "Desactivado",
  expired: "Caducado",
  full: "Completo",
};

/** Duración del enlace (días) que se ofrece al crearlo. */
export const LINK_DURATIONS: readonly { days: number; label: string }[] = [
  { days: 1, label: "1 día" },
  { days: 7, label: "7 días" },
  { days: 30, label: "30 días" },
  { days: 90, label: "90 días" },
];
export const LINK_MAX_CHOICES: readonly number[] = [10, 50, 100, 500, 1000];
