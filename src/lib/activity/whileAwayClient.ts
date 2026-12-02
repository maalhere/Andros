// ============================================================================
// ANDROS — CLIENTE DE /api/ai/while-away (solo cliente)
// Se pide al pulsar, nunca solo: así no gasta cuota ni envía nada sin querer.
// ============================================================================

import { sessionAuthHeader } from "@/lib/supabase/authHeader";
import { getUserAiKey } from "@/store/useAiProvidersStore";
import { recordFreeQuery } from "@/store/useAiQuotaStore";
import { useActivityStore } from "@/store/useActivityStore";
import { useCloudStore } from "@/store/useCloudStore";
import type { WhileAwayResponse } from "./whileAway";

const TIMEOUT_MS = 45_000;

export async function loadWhileAway(): Promise<void> {
  const { workspaceId, user } = useCloudStore.getState();
  const store = useActivityStore.getState();
  if (!workspaceId || !user || store.whileAway.status === "loading") return;
  const since = store.lastVisit;
  const stillHere = () => useCloudStore.getState().workspaceId === workspaceId;
  store.setWhileAway({ status: "loading" });

  let data: WhileAwayResponse | null = null;
  try {
    const apiKey = getUserAiKey("gemini");
    const res = await fetch("/api/ai/while-away", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(await sessionAuthHeader()) },
      body: JSON.stringify({ workspaceId, ...(since ? { since } : {}), ...(apiKey ? { apiKey } : {}) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    data = (await res.json()) as WhileAwayResponse;
  } catch {
    data = null;
  }
  if (!stillHere()) return;
  const set = useActivityStore.getState().setWhileAway;
  if (!data) set({ status: "error", message: "No hay conexión con Andros. Inténtalo de nuevo." });
  else if (!data.ok) set({ status: "error", message: data.issue.message });
  else if (!data.summary) set({ status: "empty" });
  else {
    recordFreeQuery();
    set({ status: "ready", summary: data.summary, counts: data.counts });
  }
}
