import { create } from "zustand";

// ============================================================================
// ANDROS — MODAL «COMPARTIR FORMULARIO» (qué ficha está abierta)
// ============================================================================

interface FormShareState {
  nodeId: string | null;
  openFor: (nodeId: string) => void;
  close: () => void;
}

export const useFormShareStore = create<FormShareState>((set) => ({
  nodeId: null,
  openFor: (nodeId) => set({ nodeId }),
  close: () => set({ nodeId: null }),
}));
