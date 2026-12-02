// ============================================================================
// ANDROS — PERMISOS POR FICHA EN SUPABASE (supabase/schema.sql §24)
// Todo con la sesión y la RLS de quien llama. Cambiar permisos pasa siempre por
// la RPC `set_card_access` (solo el dueño del espacio, en una transacción).
// ============================================================================

import type { SupabaseClient } from "@supabase/supabase-js";
import type { CardAccess, CardAccessMode, CardGrantLevel, CardVisibility } from "@/types/workspace";
import { CARD_GRANT_LEVELS } from "./cardAccess";

export const CARD_ACCESS_SETUP_HINT =
  "Los permisos por ficha necesitan la sección 24 de supabase/schema.sql. Ejecútala en el SQL Editor de Supabase.";

interface DbError {
  code?: string;
  message?: string;
}

/** Faltan la columna, la tabla o la función de §24. */
export function isMissingCardAccess(error: DbError): boolean {
  return ["42P01", "42703", "42883", "PGRST202", "PGRST204", "PGRST205"].includes(error.code ?? "");
}

const isLevel = (value: unknown): value is CardGrantLevel => CARD_GRANT_LEVELS.includes(value as CardGrantLevel);

/** Tus excepciones en un espacio. Vacío si falla: sin permiso conocido, no se edita. */
export async function readOwnGrants(
  supabase: SupabaseClient,
  workspaceId: string,
  userId: string
): Promise<Map<string, CardGrantLevel>> {
  const grants = new Map<string, CardGrantLevel>();
  if (!userId) return grants;
  const { data, error } = await supabase
    .from("card_grants")
    .select("node_id, level")
    .eq("workspace_id", workspaceId)
    .eq("user_id", userId);
  if (error) return grants;
  for (const row of (data ?? []) as { node_id: string; level: unknown }[]) {
    if (isLevel(row.level)) grants.set(row.node_id, row.level);
  }
  return grants;
}

export interface CardPermissions {
  visibility: CardVisibility;
  mode: CardAccessMode;
  /** Persona → nivel (solo el dueño las lee todas). */
  grants: Map<string, CardGrantLevel>;
}

function fail(error: DbError): never {
  if (isMissingCardAccess(error)) throw new Error(CARD_ACCESS_SETUP_HINT);
  throw new Error(error.message || "Error desconocido");
}

/** Excepciones de todas las personas en una ficha (solo el dueño). */
export async function readCardGrants(
  supabase: SupabaseClient,
  workspaceId: string,
  nodeId: string
): Promise<Map<string, CardGrantLevel>> {
  const { data, error } = await supabase
    .from("card_grants")
    .select("user_id, level")
    .eq("workspace_id", workspaceId)
    .eq("node_id", nodeId);
  if (error) fail(error);
  return new Map(
    ((data ?? []) as { user_id: string; level: unknown }[]).flatMap((r) =>
      isLevel(r.level) ? [[r.user_id, r.level] as const] : []
    )
  );
}

/** Guarda los permisos de una ficha. Devuelve cómo quedan para el dueño. */
export async function saveCardPermissions(
  supabase: SupabaseClient,
  workspaceId: string,
  nodeId: string,
  next: CardPermissions
): Promise<CardAccess> {
  const { error } = await supabase.rpc("set_card_access", {
    ws: workspaceId,
    node: nodeId,
    vis: next.visibility,
    mode: next.mode,
    grants: [...next.grants].map(([user_id, level]) => ({ user_id, level })),
  });
  if (error) fail(error);
  return { visibility: next.visibility, mode: next.mode, grant: null };
}
