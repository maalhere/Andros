// ============================================================================
// ANDROS — FORMULARIO PÚBLICO EN EL SERVIDOR (nunca en el navegador)
//   · Lee y guarda con `service_role` (read_form / submit_form): los visitantes
//     no tienen ningún permiso en la base.
//   · Sello firmado con la hora de apertura: permite exigir un tiempo mínimo de
//     llenado sin guardar nada de la persona.
//   · Sin `SUPABASE_SERVICE_ROLE_KEY` en el servidor, los formularios no están
//     disponibles (y se dice con calma).
// ============================================================================

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getServiceClient } from "@/lib/supabase/server";
import type { FormFieldValue } from "@/types/workspace";
import {
  FORM_TOKEN_PATTERN,
  MAX_FILL_MS,
  MIN_FILL_MS,
  sanitizePublicForm,
  type PublicFormResult,
  type SubmitOutcome,
} from "./publicForm";

/** SHA-256 del token en hexadecimal: lo único que conoce la base. */
export function hashFormToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export async function loadPublicForm(token: string): Promise<PublicFormResult> {
  if (!FORM_TOKEN_PATTERN.test(token)) return { status: "closed" };
  const service = getServiceClient();
  if (!service) return { status: "unavailable" };
  const { data, error } = await service.rpc("read_form", { hash: hashFormToken(token) });
  if (error) {
    // Sin el token ni su hash: un registro no debe servir para abrir el formulario.
    console.warn(`[Andros · formularios] read_form falló (${error.code || "sin código"}).`);
    return { status: "unavailable" };
  }
  return sanitizePublicForm(data);
}

const OUTCOMES: readonly SubmitOutcome[] = ["ok", "closed", "expired", "full", "invalid"];

/** Guarda una respuesta. `null` = no se pudo contactar con la base. */
export async function savePublicAnswer(
  token: string,
  values: Record<string, FormFieldValue>
): Promise<SubmitOutcome | null> {
  const service = getServiceClient();
  if (!service) return null;
  const { data, error } = await service.rpc("submit_form", { hash: hashFormToken(token), vals: values });
  if (error) {
    console.warn(`[Andros · formularios] submit_form falló (${error.code || "sin código"}).`);
    return null;
  }
  return OUTCOMES.includes(data as SubmitOutcome) ? (data as SubmitOutcome) : null;
}

// ----------------------------------------------------------------------------
// Sello de apertura
// ----------------------------------------------------------------------------

/** Clave derivada (la de servicio nunca se usa tal cual ni sale del servidor). */
function stampKey(): Buffer | null {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  return secret.length < 20 ? null : createHmac("sha256", secret).update("andros:form-stamp:v1").digest();
}

const sign = (key: Buffer, token: string, at: string): Buffer =>
  createHmac("sha256", key).update(`${hashFormToken(token)}.${at}`).digest();

export function issueFormStamp(token: string, now: number = Date.now()): string {
  const key = stampKey();
  return key ? `${now}.${sign(key, token, String(now)).toString("base64url")}` : "";
}

export type StampCheck = "ok" | "too-fast" | "stale" | "invalid";

export function checkFormStamp(token: string, stamp: string, now: number): StampCheck {
  const key = stampKey();
  const match = /^(\d{10,16})\.([A-Za-z0-9_-]{43})$/.exec(stamp);
  if (!key || !match) return "invalid";
  const expected = sign(key, token, match[1]);
  const given = Buffer.from(match[2], "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return "invalid";
  const age = now - Number(match[1]);
  if (age < MIN_FILL_MS) return "too-fast";
  return age > MAX_FILL_MS ? "stale" : "ok";
}
