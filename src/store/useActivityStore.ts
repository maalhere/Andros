import { create } from "zustand";
import type { ActivityEntry } from "@/lib/activity/activityModel";

// ============================================================================
// ANDROS — PANEL «ACTIVIDAD» DEL ESPACIO ABIERTO
// `lastVisit` la escribe `useCloudSync` al abrir el espacio (tu visita anterior);
// las entradas las lee el propio panel mientras está abierto.
// ============================================================================

export type ActivityStatus = "idle" | "loading" | "ready" | "setup-missing" | "error";

interface ActivityState {
  open: boolean;
  workspaceId: string | null;
  /** Tu visita anterior a este espacio (ISO) o `null` si es la primera. */
  lastVisit: string | null;
  entries: ActivityEntry[];
  status: ActivityStatus;
  errorMessage: string | null;
  openPanel: () => void;
  closePanel: () => void;
  setVisit: (workspaceId: string, lastVisit: string | null) => void;
  hydrate: (workspaceId: string, entries: ActivityEntry[]) => void;
  setStatus: (status: ActivityStatus, errorMessage?: string | null) => void;
}

export const useActivityStore = create<ActivityState>((set) => ({
  open: false,
  workspaceId: null,
  lastVisit: null,
  entries: [],
  status: "idle",
  errorMessage: null,
  openPanel: () => set({ open: true }),
  closePanel: () => set({ open: false }),
  setVisit: (workspaceId, lastVisit) => set({ workspaceId, lastVisit, entries: [], status: "idle", errorMessage: null }),
  hydrate: (workspaceId, entries) =>
    set((state) =>
      state.workspaceId === null || state.workspaceId === workspaceId
        ? { workspaceId, entries, status: "ready", errorMessage: null }
        : {}
    ),
  setStatus: (status, errorMessage = null) => set({ status, errorMessage }),
}));
