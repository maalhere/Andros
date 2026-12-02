import { create } from "zustand";
import type { DisplayPlanId } from "@/config/pricingDisplay";

// ============================================================================
// ANDROS — VENTANAS DE ARENA (concursos y empleos) Y SUSCRIPCIONES
// Solo guarda si cada ventana está abierta; los datos viven en Supabase.
// ============================================================================

interface MarketState {
  arenaOpen: boolean;
  upgradeOpen: boolean;
  /**
   * (Sprint 21) Motivo por el que se abrió el modal de planes al tocar un
   * límite del Plan Básico («Tu plan permite 2 espacios…»). `null` si se
   * abrió a mano desde el menú.
   */
  upgradeReason: string | null;
  /** Lista de espera / aviso cuando abran los pagos de Andros Pro. */
  waitlistOpen: boolean;
  /**
   * Plan de la portada desde el que se abrió la lista de espera
   * (`src/config/pricingDisplay.ts`). `null` → Andros Pro (dentro de la app).
   */
  waitlistPlan: DisplayPlanId | null;
  setArenaOpen: (open: boolean) => void;
  setUpgradeOpen: (open: boolean) => void;
  /** Abre el modal de planes explicando qué límite se alcanzó. */
  openUpgrade: (reason?: string | null) => void;
  setWaitlistOpen: (open: boolean) => void;
  /** Abre la lista de espera de un plan concreto de la portada. */
  openWaitlistFor: (plan: DisplayPlanId) => void;
}

export const useMarketStore = create<MarketState>((set) => ({
  arenaOpen: false,
  upgradeOpen: false,
  upgradeReason: null,
  waitlistOpen: false,
  waitlistPlan: null,
  setArenaOpen: (arenaOpen) => set({ arenaOpen }),
  setUpgradeOpen: (upgradeOpen) => set(upgradeOpen ? { upgradeOpen } : { upgradeOpen, upgradeReason: null }),
  openUpgrade: (reason = null) => set({ upgradeOpen: true, upgradeReason: reason }),
  // Abrir sin plan (desde la app) es Andros Pro. Al cerrar se conserva el plan
  // para que el texto no cambie durante la animación de salida.
  setWaitlistOpen: (waitlistOpen) => set(waitlistOpen ? { waitlistOpen, waitlistPlan: null } : { waitlistOpen }),
  openWaitlistFor: (waitlistPlan) => set({ waitlistOpen: true, waitlistPlan }),
}));
