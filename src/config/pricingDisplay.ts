// ============================================================================
// ANDROS — PLANES PARA MOSTRAR EN LA PORTADA («lanzamiento próximo»)
//
// SOLO presentación. No cobra nada ni cambia límites:
//   · Los límites reales siguen en `src/lib/billing/planLimits.ts` y el cobro
//     en `src/lib/billing/subscriptionClient.ts` (no se tocan desde aquí).
//   · «Libre» es el Plan Básico actual: sus filas salen de `FREE_PLAN`
//     (`src/lib/plans.ts`), que ya verifica `npm run verify:billing`.
//   · Los planes de pago abren la lista de espera (`ProWaitlistModal`).
//
// Regla legal (CLAUDE.md): nada de promesas que la app no cumpla. Las filas
// de Equipo describen lo que hoy ya hace el plan Pro en el código; Firma y
// Campus solo dicen lo que es cierto hoy («todo lo de Equipo») y que las
// condiciones se confirman al abrir los pagos.
// ============================================================================

import { FREE_PLAN } from "@/lib/plans";
import { PLAN_LIMITS } from "@/lib/billing/planLimits";
import { PRO_DAILY_LIMIT } from "@/lib/ai/freeQuota";

export type DisplayPlanId = "libre" | "equipo" | "firma" | "campus";

export interface DisplayPlan {
  id: DisplayPlanId;
  name: string;
  /** Precio principal, p. ej. «$19». */
  price: string;
  /** Periodo del precio principal, p. ej. «USD / mes». */
  period: string;
  /** Segunda forma de pago o `null`. */
  altPrice: string | null;
  tagline: string;
  features: string[];
  /** `true` en los planes de pago: se muestran como «lanzamiento próximo». */
  comingSoon: boolean;
  /** Plan destacado (borde de acento). */
  highlight: boolean;
}

/** Texto de la insignia de los planes de pago. */
export const COMING_SOON_LABEL = "Lanzamiento próximo";

const TEAM = PLAN_LIMITS.pro;

export const DISPLAY_PLANS: readonly DisplayPlan[] = [
  {
    id: "libre",
    name: "Libre",
    price: "$0",
    period: "USD · para siempre",
    altPrice: null,
    tagline: FREE_PLAN.tagline,
    features: FREE_PLAN.features,
    comingSoon: false,
    highlight: false,
  },
  {
    id: "equipo",
    name: "Equipo",
    price: "$19",
    period: "USD / mes",
    altPrice: "o $190 USD / año",
    tagline: "Para equipos que coordinan muchas personas a la vez.",
    features: [
      "Espacios ilimitados",
      `Hasta ${TEAM.maxLiveParticipants} participantes en vivo por espacio`,
      "Plantillas personalizadas ilimitadas",
      `${PRO_DAILY_LIMIT} consultas IA al día`,
      "Modo Experto completo",
    ],
    comingSoon: true,
    highlight: true,
  },
  {
    id: "firma",
    name: "Firma",
    price: "$480",
    period: "USD / año",
    altPrice: null,
    tagline: "Para despachos y empresas con varios equipos.",
    features: ["Todo lo de Equipo", "Condiciones para tu organización, confirmadas al abrir los pagos"],
    comingSoon: true,
    highlight: false,
  },
  {
    id: "campus",
    name: "Campus",
    price: "$2,400",
    period: "USD / año",
    altPrice: null,
    tagline: "Para escuelas y universidades.",
    features: ["Todo lo de Equipo", "Condiciones para tu institución, confirmadas al abrir los pagos"],
    comingSoon: true,
    highlight: false,
  },
];

/** Plan de pago por id (lista de espera). */
export function displayPlanById(id: DisplayPlanId | null | undefined): DisplayPlan | null {
  return DISPLAY_PLANS.find((p) => p.id === id) ?? null;
}

/** «Equipo — $19 USD / mes o $190 USD / año», para el modal y el correo. */
export function displayPlanPriceLine(plan: DisplayPlan): string {
  return `${plan.name} — ${plan.price} ${plan.period}${plan.altPrice ? ` ${plan.altPrice}` : ""}`;
}
