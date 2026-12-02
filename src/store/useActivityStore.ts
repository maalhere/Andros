import { create } from "zustand";
import type { ActivityEntry } from "@/lib/activity/activityModel";
import { visitSince, type WhileAwayCounts, type WhileAwaySummary } from "@/lib/activity/whileAway";

// ============================================================================
// ANDROS — PANEL «ACTIVIDAD» DEL ESPACIO ABIERTO
// `lastVisit` la escribe `useCloudSync` al abrir el espacio (tu visita anterior);
// las entradas las lee el propio panel mientras está abierto.
// ============================================================================

export type ActivityStatus = "idle" | "loading" | "ready" | "setup-missing" | "error";

/** Resumen «¿Qué pasó mientras no estabas?» del espacio abierto. */
export type WhileAwayState =
  | { status: "idle" | "loading" | "empty" }
  | { status: "error"; message: string }
  | { status: "ready"; summary: WhileAwaySummary; counts: WhileAwayCounts };

const VISIT_KEY = "andros:visit:";

/** Recargar la página no borra «desde tu última visita» (solo esta pestaña). */
function rememberVisit(workspaceId: string, lastVisit: string | null): string | null {
  if (lastVisit === null || typeof window === "undefined") return lastVisit;
  try {
    const since = visitSince(lastVisit, window.sessionStorage.getItem(VISIT_KEY + workspaceId), Date.now());
    window.sessionStorage.setItem(VISIT_KEY + workspaceId, since);
    return since;
  } catch {
    return lastVisit;
  }
}

interface ActivityState {
  open: boolean;
  workspaceId: string | null;
  /** Tu visita anterior a este espacio (ISO) o `null` si es la primera. */
  lastVisit: string | null;
  entries: ActivityEntry[];
  status: ActivityStatus;
  errorMessage: string | null;
  whileAway: WhileAwayState;
  openPanel: () => void;
  closePanel: () => void;
  setVisit: (workspaceId: string, lastVisit: string | null) => void;
  hydrate: (workspaceId: string, entries: ActivityEntry[]) => void;
  setStatus: (status: ActivityStatus, errorMessage?: string | null) => void;
  setWhileAway: (whileAway: WhileAwayState) => void;
}

export const useActivityStore = create<ActivityState>((set) => ({
  open: false,
  workspaceId: null,
  lastVisit: null,
  entries: [],
  status: "idle",
  errorMessage: null,
  whileAway: { status: "idle" },
  openPanel: () => set({ open: true }),
  closePanel: () => set({ open: false }),
  setVisit: (workspaceId, lastVisit) =>
    set({
      workspaceId,
      lastVisit: rememberVisit(workspaceId, lastVisit),
      entries: [],
      status: "idle",
      errorMessage: null,
      whileAway: { status: "idle" },
    }),
  hydrate: (workspaceId, entries) =>
    set((state) =>
      state.workspaceId === null || state.workspaceId === workspaceId
        ? { workspaceId, entries, status: "ready", errorMessage: null }
        : {}
    ),
  setStatus: (status, errorMessage = null) => set({ status, errorMessage }),
  setWhileAway: (whileAway) => set({ whileAway }),
}));
