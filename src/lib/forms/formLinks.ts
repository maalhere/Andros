// ============================================================================
// ANDROS — ENLACES Y RESPUESTAS DE UN FORMULARIO (navegador, con tu sesión)
// El token se genera aquí y solo viaja a la base su SHA-256: el enlace completo
// se muestra una vez, al crearlo, y nadie puede recuperarlo después.
// ============================================================================

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  FORM_TOKEN_BYTES,
  sanitizeFormLink,
  sanitizeSubmission,
  type FormLink,
  type FormSubmission,
} from "./publicForm";

export const FORMS_SETUP_HINT =
  "Los formularios públicos necesitan la sección 27 de supabase/schema.sql. Ejecútala en el SQL Editor de Supabase.";

interface DbError {
  code?: string;
  message?: string;
}

function fail(error: DbError): never {
  if (["42P01", "42703", "42883", "PGRST202", "PGRST204", "PGRST205"].includes(error.code ?? "")) {
    throw new Error(FORMS_SETUP_HINT);
  }
  throw new Error(error.message || "Error desconocido");
}

/** 32 bytes aleatorios en base64url. */
export function generateFormToken(): string {
  const bytes = new Uint8Array(FORM_TOKEN_BYTES);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** El mismo SHA-256 que calcula el servidor (`hashFormToken`). */
export async function hashTokenInBrowser(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function buildFormLink(token: string): string {
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  return `${origin}/form/${token}`;
}

/** Crea un enlace y devuelve su dirección completa (solo se ve esta vez). */
export async function createFormLink(
  supabase: SupabaseClient,
  input: { workspaceId: string; nodeId: string; days: number; maxSubmissions: number }
): Promise<string> {
  const token = generateFormToken();
  const { error } = await supabase.rpc("create_form_link", {
    ws: input.workspaceId,
    node: input.nodeId,
    hash: await hashTokenInBrowser(token),
    expires: new Date(Date.now() + input.days * 86_400_000).toISOString(),
    max_answers: input.maxSubmissions,
  });
  if (error) fail(error);
  return buildFormLink(token);
}

export async function listFormLinks(
  supabase: SupabaseClient,
  workspaceId: string,
  nodeId: string
): Promise<FormLink[]> {
  const { data, error } = await supabase
    .from("form_links")
    .select("id, expires_at, max_submissions, submission_count, revoked_at, created_at")
    .eq("workspace_id", workspaceId)
    .eq("node_id", nodeId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) fail(error);
  return ((data ?? []) as unknown[]).map(sanitizeFormLink).filter((l): l is FormLink => l !== null);
}

export async function revokeFormLink(supabase: SupabaseClient, linkId: string): Promise<void> {
  const { data, error } = await supabase.rpc("revoke_form_link", { link: linkId });
  if (error) fail(error);
  if (data !== true) throw new Error("Este enlace ya estaba desactivado o no puedes cambiarlo.");
}

export const SUBMISSIONS_LIMIT = 200;

export async function listSubmissions(
  supabase: SupabaseClient,
  workspaceId: string,
  nodeId: string
): Promise<{ total: number; list: FormSubmission[] }> {
  const { data, error, count } = await supabase
    .from("form_submissions")
    .select("id, answers, submitted_at", { count: "exact" })
    .eq("workspace_id", workspaceId)
    .eq("node_id", nodeId)
    .order("submitted_at", { ascending: false })
    .limit(SUBMISSIONS_LIMIT);
  if (error) fail(error);
  const list = ((data ?? []) as unknown[]).map(sanitizeSubmission).filter((s): s is FormSubmission => s !== null);
  return { total: count ?? list.length, list };
}

export async function deleteSubmission(supabase: SupabaseClient, id: string): Promise<void> {
  const { data, error } = await supabase.from("form_submissions").delete().eq("id", id).select("id");
  if (error) fail(error);
  if (!Array.isArray(data) || data.length === 0) throw new Error("Tu permiso no permite borrar esta respuesta.");
}
