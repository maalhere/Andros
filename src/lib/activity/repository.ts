// ============================================================================
// ANDROS — ACCESO A SUPABASE DE LA ACTIVIDAD (supabase/schema.sql §25)
// Todo con la sesión y la RLS de quien llama.
// ============================================================================

import type { SupabaseClient } from "@supabase/supabase-js";
import { sanitizeActivity, type ActivityEntry } from "./activityModel";

export const ACTIVITY_SETUP_HINT =
  "La actividad del espacio necesita la sección 25 de supabase/schema.sql. Ejecútala en el SQL Editor de Supabase.";

export class ActivitySetupError extends Error {
  constructor() {
    super(ACTIVITY_SETUP_HINT);
    this.name = "ActivitySetupError";
  }
}

const MISSING_CODES = new Set(["42P01", "42703", "42883", "PGRST202", "PGRST204", "PGRST205"]);
const COLUMNS = "id, node_id, node_type, node_title, actor_id, actor_name, changes, edit_count, last_at";
const MAX_LOADED = 200;

/** Actividad reciente del espacio (la base ya oculta lo de más de 30 días). */
export async function listActivity(supabase: SupabaseClient, workspaceId: string): Promise<ActivityEntry[]> {
  const { data, error } = await supabase
    .from("card_activity")
    .select(COLUMNS)
    .eq("workspace_id", workspaceId)
    .order("last_at", { ascending: false })
    .limit(MAX_LOADED);
  if (error) {
    if (error.code && MISSING_CODES.has(error.code)) throw new ActivitySetupError();
    throw new Error(error.message || "Error desconocido");
  }
  return ((data ?? []) as unknown[]).map(sanitizeActivity).filter((e): e is ActivityEntry => e !== null);
}

/**
 * Anota tu visita (la fecha la pone la base) y devuelve la anterior. `null` la
 * primera vez o si la base aún no tiene §25: nunca interrumpe el guardado.
 */
export async function touchSpaceVisit(supabase: SupabaseClient, workspaceId: string): Promise<string | null> {
  try {
    const { data, error } = await supabase.rpc("touch_space_visit", { ws: workspaceId });
    return error || typeof data !== "string" ? null : data;
  } catch {
    return null;
  }
}
