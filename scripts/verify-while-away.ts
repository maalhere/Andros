// ============================================================================
// ANDROS — VERIFICACIÓN DE «¿QUÉ PASÓ MIENTRAS NO ESTABAS?»
// Ejecuta: npm run verify:while-away
//   1. Desde cuándo. 2. Qué entra (y qué no). 3. Lectura con filtros.
//   4. Material y respuesta de la IA. 5. Ruta: sesión, cuota y orden.
// La RLS se prueba de verdad con supabase/tests/rls_cards.sql.
// ============================================================================

import fs from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  WHILE_AWAY_MAX_CHARS,
  WHILE_AWAY_MAX_POINTS,
  buildMaterial,
  countsLabel,
  effectiveSince,
  relevantActivity,
  relevantMessages,
  sanitizeSummary,
  visitSince,
} from "@/lib/activity/whileAway";
import { collectWhileAway, WhileAwaySetupError } from "@/lib/activity/whileAwayServer";
import { sanitizeActivity, type ActivityEntry } from "@/lib/activity/activityModel";
import { sanitizeChatMessage, type ChatMessage } from "@/lib/cde/chatModel";
import { useActivityStore } from "@/store/useActivityStore";

let passed = 0;
let failed = 0;
function check(name: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${detail !== undefined ? ` → ${JSON.stringify(detail)}` : ""}`);
  }
}
const section = (title: string) => console.log(`\n${title}`);

const NOW = Date.parse("2026-12-02T12:00:00Z");
const at = (hoursAgo: number) => new Date(NOW - hoursAgo * 3_600_000).toISOString();
const activityRow = (id: number, node: string, over: Record<string, unknown> = {}) => ({
  id, node_id: node, node_type: "form-sheet-node", node_title: `Ficha ${node}`, actor_id: "ana", actor_name: "Ana",
  changes: [{ k: "Peso", from: "1", to: "2" }], edit_count: 1, last_at: at(1), ...over,
});
const chatRow = (id: string, over: Record<string, unknown> = {}) => ({
  id, workspace_id: "w", author_id: "ana", author_name: "Ana", author_area: "", body: `mensaje ${id}`, mentions: [], linked_node_id: null,
  kind: "message", alert: null, created_at: at(1), visible_at: at(1), ...over,
});
const A = (...args: Parameters<typeof activityRow>) => sanitizeActivity(activityRow(...args)) as ActivityEntry;
const M = (...args: Parameters<typeof chatRow>) => sanitizeChatMessage(chatRow(...args)) as ChatMessage;

/** Doble de Supabase que APLICA los filtros pedidos (como haría PostgREST). */
type Row = Record<string, unknown>;
function fake(tables: Record<string, Row[] | { code: string }>, log: string[] = []): SupabaseClient {
  const from = (table: string) => {
    const source = tables[table];
    let rows = Array.isArray(source) ? [...source] : [];
    const error = Array.isArray(source) || source === undefined ? null : { code: source.code, message: "falta" };
    const cmp = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) && v.includes("T") ? Date.parse(v) : v) as number;
    const q: Record<string, unknown> = {
      select: () => q,
      eq: (c: string, v: unknown) => { log.push(`${table}.eq.${c}`); rows = rows.filter((r) => r[c] === v); return q; },
      neq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] !== null && r[c] !== v); return q; },
      or: (expr: string) => { const id = /actor_id\.neq\.([^,]+),actor_id\.is\.null/.exec(expr)?.[1]; rows = rows.filter((r) => r.actor_id === null || r.actor_id !== id); return q; },
      gt: (c: string, v: unknown) => { rows = rows.filter((r) => cmp(r[c]) > cmp(v)); return q; },
      lte: (c: string, v: unknown) => { rows = rows.filter((r) => cmp(r[c]) <= cmp(v)); return q; },
      in: (c: string, v: unknown[]) => { rows = rows.filter((r) => v.includes(r[c])); return q; },
      order: () => q,
      limit: (n: number) => { rows = rows.slice(0, n); return q; },
      maybeSingle: async () => ({ data: rows[0] ?? null, error }),
      then: (resolve: (v: unknown) => unknown) => resolve({ data: error ? null : rows, error }),
    };
    log.push(table);
    return q;
  };
  return { from } as unknown as SupabaseClient;
}

async function main(): Promise<void> {
  section("1) Desde cuándo");
  check("la visita anterior que manda el navegador amplía la de la base", effectiveSince(at(48), at(0.05), NOW) === at(48));
  check("sin ella, last_seen_at", effectiveSince(undefined, at(5), NOW) === at(5) && effectiveSince("ayer", at(5), NOW) === at(5));
  check("nunca más de 30 días ni en el futuro", effectiveSince("2001-01-01", at(5), NOW) === new Date(NOW - 30 * 86_400_000).toISOString() && effectiveSince(at(-5), at(5), NOW) === at(5));
  check("primera visita: nada", effectiveSince(null, null, NOW) === null);
  check("recargar a los minutos conserva la visita anterior", visitSince(at(0.05), at(48), NOW) === at(48));
  check("volver horas después, no", visitSince(at(3), at(48), NOW) === at(3) && visitSince(at(0.05), null, NOW) === at(0.05) && visitSince(at(0.05), "x", NOW) === at(0.05));

  section("2) Qué entra");
  const open = new Set(["n1", "n2"]);
  const picked = relevantActivity([A(1, "n1"), A(2, "secreta"), A(3, "n2", { actor_id: "yo" }), A(4, "n2", { last_at: at(99) }), A(5, "n2", { last_at: at(-1) }), A(6, "n2", { actor_id: null })], open, "yo", at(24), NOW);
  check("solo de otras personas, en fichas abiertas y en el intervalo", picked.map((e) => e.id).join() === "1,6", picked);
  const msgs = relevantMessages([M("a"), M("b", { author_id: "yo" }), M("c", { visible_at: at(-2) }), M("d", { visible_at: at(99) })], open, "yo", at(24), NOW);
  check("mensajes ajenos ya visibles (un programado, no)", msgs.map((m) => m.id).join() === "a");
  check("un programado cuenta a SU hora, no a la de escritura", relevantMessages([M("p", { created_at: at(300), visible_at: at(2) })], open, "yo", at(24), NOW).length === 1);
  const alerting = (ids: string[], linked: string | null) => M("z", { kind: "ai-alert", linked_node_id: linked, alert: { summary: "s", severity: "high", affectedNodeIds: ids, affectedAreas: [], suggestedAction: "a", message: "m", engine: "local" } });
  const passes = (m: ChatMessage) => relevantMessages([m], open, "yo", at(24), NOW).length === 1;
  check("mensaje enlazado: solo si la ficha está abierta al espacio", passes(M("x", { linked_node_id: "n1" })) && !passes(M("x", { linked_node_id: "secreta" })));
  check("alerta de @IA que nombra una restringida: fuera entera", passes(alerting(["n1"], "n1")) && !passes(alerting(["n1", "secreta"], "n1")), alerting(["n1"], "n1"));

  section("3) Lectura");
  const log: string[] = [];
  const tables = {
    space_visits: [{ workspace_id: "w", user_id: "yo", last_seen_at: at(0.01) }, { workspace_id: "w", user_id: "otro", last_seen_at: at(500) }],
    card_activity: [activityRow(1, "n1"), activityRow(2, "secreta"), activityRow(3, "borrada"), activityRow(4, "n2", { actor_id: "yo" }), activityRow(5, "n1", { workspace_id: "w" })].map((r) => ({ workspace_id: "w", ...r })),
    workspace_chat_messages: [chatRow("a", { linked_node_id: "n1" }), chatRow("s", { linked_node_id: "secreta", body: "la secreta vale 900" }), chatRow("b", { workspace_id: "otro" }), chatRow("f", { visible_at: at(-1) })],
    workspace_nodes: [{ id: "n1", workspace_id: "w", visibility: "space" }, { id: "secreta", workspace_id: "w", visibility: "restricted" }],
  };
  const data = await collectWhileAway(fake(tables, log), "yo", "w", at(24), NOW);
  check("restringidas y borradas fuera aunque la RLS las deje ver (dueño)", data.activity.map((e) => e.id).join() === "1,5" && !data.openCards.has("secreta"), data.activity);
  check("chat: solo este espacio, lo ya visible y sin lo enlazado a restringidas", data.messages.map((m) => m.id).join() === "a");
  check("se lee tu visita, no la de otra persona", log.includes("space_visits.eq.user_id") && data.since === at(24));
  check("todo se filtra por espacio", ["space_visits", "card_activity", "workspace_chat_messages", "workspace_nodes"].every((t) => log.includes(`${t}.eq.workspace_id`)) && log.includes("workspace_nodes.eq.visibility"));
  const stranger = await collectWhileAway(fake({ ...tables, space_visits: [] }), "ajeno", "w", at(24), NOW);
  check("sin visita anotada no se lee nada más, aunque se mande `since`", stranger.since === null && stranger.activity.length === 0 && stranger.messages.length === 0);
  const missing = await collectWhileAway(fake({ space_visits: { code: "PGRST205" } }), "yo", "w", null, NOW).catch((e: unknown) => e);
  check("sin §25 se avisa del SQL", missing instanceof WhileAwaySetupError);

  section("4) Material y respuesta");
  const material = buildMaterial(data.activity, data.messages, data.openCards);
  check("cambios y mensajes con etiqueta", material.text.includes("[A1]") && material.text.includes("Peso: 1 → 2") && material.text.includes("[M1]") && material.refs.size === 3);
  check("nada de una restringida llega a la IA; lo enlazado a una abierta lleva a ella", !material.text.includes("secreta") && material.refs.get("M1")?.nodeId === "n1");
  const huge = buildMaterial(Array.from({ length: 60 }, (_, i) => A(i, "n1", { node_title: "x".repeat(80), changes: Array.from({ length: 12 }, (_, k) => ({ k: `C${k}`, from: "y".repeat(99), to: "z".repeat(99) })) })), Array.from({ length: 60 }, (_, i) => M(`m${i}`, { body: "w".repeat(1900) })), open);
  check("tope de tamaño sin dejar fuera ninguna fuente", huge.text.length <= WHILE_AWAY_MAX_CHARS + 100 && huge.text.includes("[A1]") && huge.text.includes("[M1]"), huge.text.length);
  check("cada etiqueta enviada tiene su referencia, y al revés", (huge.text.match(/\[[AM]\d+\]/g) ?? []).length === huge.refs.size);
  const out = sanitizeSummary({ headline: " Hola \n", points: [{ text: "Ana cambió el peso", refs: ["[a1]"] }, { text: "Inventado", refs: ["A99"] }, { text: "Sin cita" }, { text: "", refs: ["A1"] }, { text: "Mensaje", refs: ["M1", "A2"] }] }, material.refs);
  check("los puntos sin cita real se descartan", out?.points.length === 2 && out.points[0].nodeId === "n1" && !out.points[0].fromChat && out.points[1].fromChat, out);
  check("como mucho 6 puntos", sanitizeSummary({ points: Array.from({ length: 30 }, () => ({ text: "x", refs: ["A1"] })) }, material.refs)?.points.length === WHILE_AWAY_MAX_POINTS);
  check("respuesta inútil → nada (no gasta cuota)", sanitizeSummary("x", material.refs) === null && sanitizeSummary({ points: [] }, material.refs) === null);
  check("conteo legible", countsLabel({ cards: 1, messages: 4 }) === "1 cambio en fichas y 4 mensajes" && countsLabel({ cards: 0, messages: 0 }) === "sin novedades");

  section("5) Ruta y base");
  const route = fs.readFileSync("src/app/api/ai/while-away/route.ts", "utf8").replace(/\r\n/g, "\n");
  const order = ["getRequestUser(request)", "collectWhileAway(caller.supabase", "counts.cards + counts.messages === 0", "quotaAllows(quota)", "callGeminiHedged(apiKey", "sanitizeSummary(", "quotaConsume(quota)"].map((s) => route.indexOf(s));
  check("sesión → lectura → sin novedades no hay IA → cuota → IA → validar → gastar", order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), order);
  check("exige sesión también con clave propia", route.indexOf("if (!caller)") < route.indexOf("userKey"));
  check("nunca usa la clave de servicio", !/getServiceClient|SERVICE_ROLE/.test(route + fs.readFileSync("src/lib/activity/whileAwayServer.ts", "utf8")));
  check("no registra contenido en los logs", !/console\.(log|error|warn)\([^)]*(material|body|data\.)/.test(route));
  useActivityStore.getState().setWhileAway({ status: "empty" });
  useActivityStore.getState().setVisit("w2", null);
  check("el resumen se olvida al cambiar de espacio", useActivityStore.getState().whileAway.status === "idle");
  const schema = fs.readFileSync("supabase/schema.sql", "utf8");
  const grant = "grant select (work_areas, owner_work_area) on public.workspaces to authenticated;";
  check("áreas del chat: permiso de columnas tras crearlas y tras el revoke de §9", schema.indexOf(grant) > schema.indexOf("add column if not exists owner_work_area") && schema.indexOf(grant) > schema.indexOf("revoke select on public.workspaces from anon, authenticated;"));
  check("sin abrir el token público ni la tabla entera", !/grant select\s*(\([^)]*public_share_token|on public\.workspaces to)/.test(schema));

  console.log(`\n${passed} correctas · ${failed} fallidas\n`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
