import { create } from "zustand";
import { EMPTY_BUDGET_VIEW, type BudgetView } from "@/lib/budget/budgetSheet";

// ============================================================================
// ANDROS — VISTA LOCAL DE CADA PRESUPUESTO (orden y filtros)
// Vive solo en la memoria de esta sesión: no se guarda, no viaja a la nube ni a
// la sala. Cada persona ordena y filtra sin mover la hoja de las demás.
// ============================================================================

interface BudgetViewState {
  views: Record<string, BudgetView>;
  setView: (nodeId: string, patch: Partial<BudgetView>) => void;
  resetView: (nodeId: string) => void;
}

export const useBudgetViewStore = create<BudgetViewState>((set) => ({
  views: {},
  setView: (nodeId, patch) =>
    set((state) => ({
      views: { ...state.views, [nodeId]: { ...(state.views[nodeId] ?? EMPTY_BUDGET_VIEW), ...patch } },
    })),
  resetView: (nodeId) =>
    set((state) => {
      const views = { ...state.views };
      delete views[nodeId];
      return { views };
    }),
}));

export const useBudgetView = (nodeId: string): BudgetView =>
  useBudgetViewStore((s) => s.views[nodeId]) ?? EMPTY_BUDGET_VIEW;
