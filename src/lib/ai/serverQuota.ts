// ============================================================================
// ANDROS — TOPE DIARIO DE LA IA EN EL SERVIDOR (solo servidor)
//
// (Sprint 21) El tope es el MISMO que ve la persona en la app:
//   · Con sesión → clave `user:<id>` y tope de SU plan, leído de Supabase
//     (`user_subscriptions`): 15/día en Plan Básico y 150/día en Andros Pro.
//   · Sin sesión → clave `ip:<dirección>` con el tope del Plan Básico × 2
//     (margen para quien comparte IP: escuela, oficina, evento).
//
// (fix/ai-limits) Con sesión, el contador vive en Supabase (`ai_usage`,
// schema.sql §22): es el mismo en todas las instancias de Vercel y no se
// reinicia en cada arranque en frío. `quotaAllows` lee lo usado hoy antes de
// llamar a la IA y `quotaConsume` suma 1 SOLO tras una respuesta lograda (un
// fallo del modelo no gasta cupo); la suma es atómica y nunca pasa del tope.
// Si la §22 aún no se ejecutó (o Supabase falla), se usa el contador en
// memoria de antes: la IA nunca se cae por esto.
// Sin sesión sigue en memoria por instancia (freno de abusos por IP).
// ============================================================================

import type { NextRequest } from "next/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import { FREE_DAILY_LIMIT, dailyLimitMessage } from "@/lib/ai/freeQuota";
import { aiDailyLimit, type PlanId } from "@/lib/billing/planLimits";
import { getUserPlan } from "@/lib/billing/serverPlan";
import { getRequestUser } from "@/lib/supabase/server";

/** Tope por IP (rutas sin sesión): Plan Básico con margen para IP compartidas. */
export const IP_FALLBACK_LIMIT = FREE_DAILY_LIMIT * 2;

const counts = new Map<string, { day: string; n: number }>();

const utcDay = () => new Date().toISOString().slice(0, 10);

/** IP del cliente tras el proxy (el alojamiento pone `x-forwarded-for`). */
export function clientIp(headers: Headers): string {
  return headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip") || "local";
}

/** Clave del contador: la persona si hay sesión; si no, la IP (respaldo). */
export function serverQuotaKey(caller: { userId?: string | null; ip?: string | null }): string {
  return caller.userId ? `user:${caller.userId}` : `ip:${caller.ip || "local"}`;
}

/**
 * `key`: una clave de `serverQuotaKey` (o una IP, en rutas antiguas).
 * `limit`: tope del plan (por defecto, el de las rutas sin sesión).
 */
export function serverQuotaAllows(key: string, limit = IP_FALLBACK_LIMIT): boolean {
  const entry = counts.get(key);
  return !entry || entry.day !== utcDay() || entry.n < limit;
}

export function serverQuotaConsume(key: string): void {
  const day = utcDay();
  const entry = counts.get(key);
  if (!entry || entry.day !== day) {
    if (counts.size > 5000) counts.clear();
    counts.set(key, { day, n: 1 });
  } else {
    entry.n += 1;
  }
}

/** Cuota de quien llama: clave, tope de su plan y el aviso que corresponde. */
export interface QuotaCaller {
  key: string;
  limit: number;
  plan: PlanId;
  userId: string | null;
  message: string;
  /** Cliente con la sesión de quien llama: contador en Supabase. `null` → memoria. */
  supabase: SupabaseClient | null;
}

/**
 * Tope para una persona con sesión, según su plan. Sin `supabase` (pruebas
 * o rutas antiguas) el contador es el de memoria.
 */
export function quotaForUser(userId: string, plan: PlanId, supabase: SupabaseClient | null = null): QuotaCaller {
  return {
    key: serverQuotaKey({ userId }),
    limit: aiDailyLimit(plan),
    plan,
    userId,
    message: dailyLimitMessage(plan),
    supabase,
  };
}

/**
 * Identifica a quien llama (Bearer o cookies de sesión) y lee su plan en
 * Supabase. Sin sesión, cae a la IP con el tope del Plan Básico × 2.
 */
export async function resolveQuotaCaller(request: NextRequest): Promise<QuotaCaller> {
  const user = await getRequestUser(request).catch(() => null);
  if (user) return quotaForUser(user.userId, await getUserPlan(user.supabase, user.userId), user.supabase);
  return {
    key: serverQuotaKey({ ip: clientIp(request.headers) }),
    limit: IP_FALLBACK_LIMIT,
    plan: "free",
    userId: null,
    message: dailyLimitMessage("free"),
    supabase: null,
  };
}

// ----------------------------------------------------------------------------
// Contador en Supabase (schema.sql §22) con respaldo en memoria
// ----------------------------------------------------------------------------

/** Si la §22 no existe, no se vuelve a intentar hasta pasado este tiempo. */
const DB_RETRY_MS = 10 * 60 * 1000;
let dbUnavailableUntil = 0;

function dbQuotaUsable(quota: QuotaCaller): quota is QuotaCaller & { supabase: SupabaseClient; userId: string } {
  return Boolean(quota.supabase && quota.userId) && Date.now() >= dbUnavailableUntil;
}

function markDbUnavailable(error: { code?: string; message?: string }): void {
  dbUnavailableUntil = Date.now() + DB_RETRY_MS;
  // Sin datos personales: solo el código del error.
  console.warn("[ai-quota] contador de Supabase no disponible; se usa memoria.", error.code ?? "sin código");
}

/** ¿Le queda cupo hoy? Con sesión lo decide Supabase (mismo número en todas las instancias). */
export async function quotaAllows(quota: QuotaCaller): Promise<boolean> {
  if (dbQuotaUsable(quota)) {
    const { data, error } = await quota.supabase.rpc("ai_quota_status");
    const row = (Array.isArray(data) ? data[0] : data) as { used?: unknown; quota?: unknown } | null;
    if (!error && row && typeof row.used === "number" && typeof row.quota === "number") {
      return row.used < row.quota;
    }
    if (error) markDbUnavailable(error);
  }
  return serverQuotaAllows(quota.key, quota.limit);
}

/** Suma una consulta lograda. En Supabase es atómica y nunca pasa del tope. */
export async function quotaConsume(quota: QuotaCaller): Promise<void> {
  if (dbQuotaUsable(quota)) {
    const { error } = await quota.supabase.rpc("consume_ai_quota");
    if (!error) return;
    markDbUnavailable(error);
  }
  serverQuotaConsume(quota.key);
}
