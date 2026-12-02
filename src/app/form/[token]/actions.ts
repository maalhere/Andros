"use server";

// ============================================================================
// ANDROS — ENVIAR UN FORMULARIO PÚBLICO (Server Action, sin sesión)
// Punto de entrada abierto a cualquiera: no se confía en nada de lo que llega.
//   1. Token con formato válido, campo trampa vacío y sello firmado (≥ 3 s).
//   2. Límite por dirección (en memoria, sin guardarla) y por formulario.
//   3. Estructura releída de la base y respuestas validadas con los
//      sanitizadores de las fichas.
//   4. `submit_form` (service_role): valida otra vez y descuenta la cuota.
// ============================================================================

import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { createRateLimiter } from "@/lib/net/rateLimit";
import {
  ANSWER_PREFIX,
  FORM_TOKEN_PATTERN,
  HONEYPOT_FIELD,
  SUBMIT_MESSAGES,
  parseAnswers,
} from "@/lib/forms/publicForm";
import { checkFormStamp, hashFormToken, loadPublicForm, savePublicAnswer } from "@/lib/forms/publicFormServer";
import type { PublicFormState } from "./formState";

/** Por persona y formulario; y por formulario, venga de donde venga. */
const perVisitor = createRateLimiter({ max: 5, windowMs: 60_000 });
const perVisitorHour = createRateLimiter({ max: 30, windowMs: 3_600_000 });
const perForm = createRateLimiter({ max: 60, windowMs: 60_000 });

const fail = (message: string, errors: Record<string, string> = {}): PublicFormState => ({
  status: "error",
  message,
  errors,
});

/** Huella efímera de quien llama: solo vive en memoria, para el límite de tasa. */
async function visitorKey(): Promise<string> {
  const list = await headers();
  const address = list.get("x-real-ip") ?? list.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
  return createHash("sha256").update(address).digest("base64url").slice(0, 16);
}

export async function submitPublicForm(_previous: PublicFormState, formData: FormData): Promise<PublicFormState> {
  const text = (name: string): string => {
    const value = formData.get(name);
    return typeof value === "string" ? value : "";
  };

  const token = text("token");
  if (!FORM_TOKEN_PATTERN.test(token)) return fail(SUBMIT_MESSAGES.closed);
  // Un programa automático rellena el campo trampa: se le responde como si nada.
  if (text(HONEYPOT_FIELD) !== "") return { status: "ok" };

  const stamp = checkFormStamp(token, text("stamp"), Date.now());
  if (stamp === "too-fast") return fail("Ha sido muy rápido. Revisa tus respuestas y envíalas otra vez.");
  if (stamp !== "ok") return fail("La página lleva demasiado tiempo abierta. Recárgala y vuelve a enviarlo.");

  const formKey = hashFormToken(token).slice(0, 16);
  const visitor = await visitorKey();
  if (!perVisitor.take(`${visitor}:${formKey}`) || !perVisitorHour.take(visitor) || !perForm.take(formKey)) {
    return fail("Demasiados envíos seguidos. Espera un minuto e inténtalo de nuevo.");
  }

  const result = await loadPublicForm(token);
  if (result.status === "unavailable") return fail("No se pudo enviar. Inténtalo de nuevo en un momento.");
  if (result.status !== "open") return fail(SUBMIT_MESSAGES[result.status]);

  const answers = parseAnswers(result.form.fields, (id) => text(`${ANSWER_PREFIX}${id}`));
  const errors = { ...answers.errors };
  if (text("consent") !== "on") errors.consent = "Necesitamos tu aceptación para enviar tus respuestas.";
  if (Object.keys(errors).length > 0) return fail("Revisa los campos marcados.", errors);
  if (answers.formError) return fail(answers.formError);

  const outcome = await savePublicAnswer(token, answers.values);
  if (outcome === "ok") return { status: "ok" };
  return fail(outcome ? SUBMIT_MESSAGES[outcome] : "No se pudo enviar. Inténtalo de nuevo en un momento.");
}
