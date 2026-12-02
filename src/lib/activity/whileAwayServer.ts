// ============================================================================
// ANDROS — «MIENTRAS NO ESTABAS»: LECTURA CON LA SESIÓN DE QUIEN PREGUNTA
// Todo pasa por SU RLS (nunca service_role). Además, a la IA solo llegan las
// fichas que hoy están abiertas a todo el espacio: es una lista blanca, así que
// quedan fuera las restringidas (también las que sí puede ver) y las borradas.
// ============================================================================

import type { SupabaseClient } from "@supabase/supabase-js";
import { sanitizeActivity, type ActivityEntry } from "./activityModel";
import { sanitizeChatMessage, type ChatMessage } from "@/lib/cde/chatModel";
import {
  WHILE_AWAY_MAX_ACTIVITY,
  WHILE_AWAY_MAX_MESSAGES,
  effectiveSince,
  messageCards,
  relevantActivity,
  relevantMessages,
} from "./whileAway";

const MISSING_CODES = new Set(["42P01", "42703", "42883", "PGRST204", "PGRST205"]);

/** Falta §24, §25 o §26 en la base. */
export class WhileAwaySetupError extends Error {}

export interface WhileAwayData {
  since: string | null;
  activity: ActivityEntry[];
  messages: ChatMessage[];
  openCards: Set<string>;
}

function check(error: { code?: string; message?: string } | null): void {
  if (!error) return;
  if (error.code && MISSING_CODES.has(error.code)) throw new WhileAwaySetupError(error.code);
  throw new Error(error.message || "Error de lectura");
}

export async function collectWhileAway(
  supabase: SupabaseClient,
  userId: string,
  workspaceId: string,
  requestedSince: unknown,
  now = Date.now()
): Promise<WhileAwayData> {
  const visit = await supabase.from("space_visits").select("last_seen_at").eq("workspace_id", workspaceId).eq("user_id", userId).maybeSingle();
  check(visit.error);
  const lastSeen = (visit.data as { last_seen_at?: unknown } | null)?.last_seen_at;
  // Sin visita anotada no es miembro (o es su primera vez): no hay nada que resumir.
  const since = typeof lastSeen === "string" ? effectiveSince(requestedSince, lastSeen, now) : null;
  if (!since) return { since: null, activity: [], messages: [], openCards: new Set() };
  const until = new Date(now).toISOString();

  const [activity, messages] = await Promise.all([
    supabase
      .from("card_activity")
      .select("id, node_id, node_type, node_title, actor_id, actor_name, changes, edit_count, last_at")
      .eq("workspace_id", workspaceId)
      // También lo de cuentas que ya no existen (actor_id nulo).
      .or(`actor_id.neq.${userId},actor_id.is.null`)
      .gt("last_at", since)
      .lte("last_at", until)
      .order("last_at", { ascending: false })
      .limit(WHILE_AWAY_MAX_ACTIVITY * 2),
    supabase
      .from("workspace_chat_messages")
      .select("id, workspace_id, author_id, author_name, author_area, body, mentions, linked_node_id, kind, alert, created_at, visible_at")
      .eq("workspace_id", workspaceId)
      .neq("author_id", userId)
      .gt("visible_at", since)
      .lte("visible_at", until)
      .order("visible_at", { ascending: false })
      .limit(WHILE_AWAY_MAX_MESSAGES),
  ]);
  check(activity.error);
  check(messages.error);

  const entries = ((activity.data ?? []) as unknown[]).map(sanitizeActivity).filter((e): e is ActivityEntry => e !== null);
  const chat = ((messages.data ?? []) as unknown[]).map(sanitizeChatMessage).filter((m): m is ChatMessage => m !== null);

  const ids = [...new Set([...entries.map((e) => e.nodeId), ...chat.flatMap(messageCards)])];
  const openCards = new Set<string>();
  if (ids.length > 0) {
    const cards = await supabase.from("workspace_nodes").select("id").eq("workspace_id", workspaceId).eq("visibility", "space").in("id", ids);
    check(cards.error);
    for (const row of (cards.data ?? []) as { id?: unknown }[]) if (typeof row.id === "string") openCards.add(row.id);
  }

  return {
    since,
    activity: relevantActivity(entries, openCards, userId, since, now),
    messages: relevantMessages(chat, openCards, userId, since, now),
    openCards,
  };
}
