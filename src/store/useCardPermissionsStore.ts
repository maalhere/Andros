import { create } from "zustand";

// ============================================================================
// ANDROS — MODAL «PERMISOS DE LA FICHA» (qué ficha está abierta)
// ============================================================================

interface CardPermissionsState {
  nodeId: string | null;
  openFor: (nodeId: string) => void;
  close: () => void;
}

export const useCardPermissionsStore = create<CardPermissionsState>((set) => ({
  nodeId: null,
  openFor: (nodeId) => set({ nodeId }),
  close: () => set({ nodeId: null }),
}));
