import { create } from "zustand";

// ============================================================================
// ANDROS — VISTA LOCAL DE CADA CALENDARIO (mes o agenda, mes y día abiertos)
// Vive solo en la memoria de esta sesión: cambiar de mes no mueve el de nadie.
// ============================================================================

export interface CalendarView {
  mode: "month" | "agenda";
  /** `YYYY-MM`, o `null` = el mes de hoy. */
  month: string | null;
  /** Día abierto `YYYY-MM-DD`, o `null` = hoy. */
  day: string | null;
}

const DEFAULT_VIEW: CalendarView = { mode: "month", month: null, day: null };

interface CalendarViewState {
  views: Record<string, CalendarView>;
  setView: (nodeId: string, patch: Partial<CalendarView>) => void;
}

export const useCalendarViewStore = create<CalendarViewState>((set) => ({
  views: {},
  setView: (nodeId, patch) =>
    set((state) => ({
      views: { ...state.views, [nodeId]: { ...(state.views[nodeId] ?? DEFAULT_VIEW), ...patch } },
    })),
}));

export const useCalendarView = (nodeId: string): CalendarView =>
  useCalendarViewStore((s) => s.views[nodeId]) ?? DEFAULT_VIEW;
