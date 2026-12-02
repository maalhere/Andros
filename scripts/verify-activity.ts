// ============================================================================
// ANDROS — VERIFICACIÓN DE LA ACTIVIDAD DEL ESPACIO
// Ejecuta: npm run verify:activity
// El disparador y la RLS se prueban de verdad con supabase/tests/rls_cards.sql.
// ============================================================================

import fs from "node:fs";
import {
  ACTIVITY_MAX_CHANGES,
  ACTIVITY_RETENTION_DAYS,
  ACTIVITY_VALUE_MAX,
  changeLabel,
  changeValues,
  groupActivity,
  isNewSince,
  sanitizeActivity,
  type ActivityEntry,
} from "@/lib/activity/activityModel";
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

const row = (over: Record<string, unknown> = {}) => ({
  id: 7,
  node_id: "n1",
  node_type: "form-sheet-node",
  node_title: "Ficha",
  actor_id: "u1",
  actor_name: "Ana",
  changes: [{ k: "Peso", from: "1", to: "2" }],
  edit_count: 2,
  last_at: "2026-12-01T10:00:00Z",
  ...over,
});
const entry = (over: Record<string, unknown> = {}) => sanitizeActivity(row(over)) as ActivityEntry;

section("1) Modelo");
check("una fila válida", entry().changes[0].key === "Peso" && entry().editCount === 2 && entry().id === "7");
check("filas incompletas se descartan", [{ node_id: "" }, { last_at: "ayer" }, { id: null }].every((o) => sanitizeActivity(row(o)) === null) && sanitizeActivity(null) === null);
check("cambios deformes se descartan y se acotan", entry({ changes: [null, 3, { k: "" }, ...Array.from({ length: 40 }, (_, i) => ({ k: `C${i}` }))] }).changes.length === ACTIVITY_MAX_CHANGES && entry({ changes: "x" }).changes.length === 0);
check("valores largos se recortan", entry({ changes: [{ k: "a", from: "x".repeat(999), to: 5 }] }).changes[0].from?.length === ACTIVITY_VALUE_MAX && entry({ changes: [{ k: "a", from: "x", to: 5 }] }).changes[0].to === null);
check("un tipo desconocido no rompe", entry({ node_type: "raro" }).nodeType === null);
check("sin título ni nombre hay texto", entry({ node_title: " ", actor_name: "" }).nodeTitle === "Sin título" && entry({ actor_name: "" }).actorName === "Persona de Andros");

section("2) Texto visible");
const change = (over: Record<string, unknown>) => entry({ changes: [over] }).changes[0];
check("claves internas con nombre legible", changeLabel(change({ k: "cardColor" })) === "Color" && changeLabel(change({ k: "B3" })) === "Celda B3" && changeLabel(change({ k: "Presión sistólica" })) === "Presión sistólica");
check("vacío se lee «vacío»", JSON.stringify(changeValues(change({ k: "x", from: "", to: "5" }))) === '{"from":"vacío","to":"5"}');
check("sin valores, solo se dice que cambió", changeValues(change({ k: "textBlocks" })) === null && changeValues(change({ k: "x", add: true })) === null);
check("el semáforo se lee en español", changeValues(change({ k: "resolution", from: "pending", to: "done" }))?.to === "Verde (Completado)");

section("3) Días y novedades");
const now = new Date("2026-12-02T12:00:00");
const groups = groupActivity([entry({ id: 1, last_at: "2026-11-20T09:00:00" }), entry({ id: 2, last_at: "2026-12-02T09:00:00" }), entry({ id: 3, last_at: "2026-12-01T22:00:00" }), entry({ id: 4, last_at: "2026-12-02T11:00:00" })], now);
check("Hoy, Ayer y fecha, de lo más reciente a lo más antiguo", groups.map((g) => g.label).slice(0, 2).join() === "Hoy,Ayer" && groups[0].entries.map((e) => e.id).join() === "4,2" && groups.length === 3 && /20 de noviembre/i.test(groups[2].label), groups.map((g) => g.label));
check("nuevo = de otra persona y posterior a tu visita", isNewSince(entry(), "2026-12-01T09:00:00Z", "u2") && !isNewSince(entry(), "2026-12-01T09:00:00Z", "u1") && !isNewSince(entry(), "2026-12-01T11:00:00Z", "u2"));
check("en la primera visita nada es «nuevo»", !isNewSince(entry(), null, "u2"));
useActivityStore.getState().setVisit("w1", null);
useActivityStore.getState().hydrate("w2", [entry()]);
check("la respuesta de otro espacio se descarta", useActivityStore.getState().entries.length === 0);

section("4) Visitas en useCloudSync y SQL §25");
const cloud = fs.readFileSync("src/hooks/useCloudSync.ts", "utf8").replace(/\r\n/g, "\n");
check("se anota al abrir, al salir y cada 5 minutos", cloud.includes("VISIT_TOUCH_MS = 5 * 60_000") && cloud.includes("void touchVisit(true);") && /visibilityState === "hidden" && ready\) void touchVisit\(\)/.test(cloud) && /await syncNow\(\);\n      await touchVisit\(\);\n    \}\n    resetSession\(\);/.test(cloud) && cloud.includes("clearInterval(visitTimer)"));
check("«tu visita anterior» solo cambia al abrir", /if \(opening && workspaceId === ws && !disposed\)/.test(cloud));
const schema = fs.readFileSync("supabase/schema.sql", "utf8").replace(/\r\n/g, "\n");
const start = schema.indexOf("-- 25. (Bloque 3");
const end = schema.indexOf("-- 26. (Bloque 3");
const sql = schema.slice(start, end > 0 ? end : undefined).replace(/--.*/g, "");
check("el disparador solo salta si cambia el contenido o el título", /after update on public\.workspace_nodes\s+for each row\s+when \(old\.payload is distinct from new\.payload or old\.title is distinct from new\.title\)/.test(sql));
check("agrupa en ventanas de 60 s por persona y ficha", /a\.node_id = new\.id and a\.actor_id = auth\.uid\(\)\s+and a\.first_at > now\(\) - interval '60 seconds'/.test(sql));
check("retención de 30 días: no se ve y se borra", (sql.match(new RegExp(`interval '${ACTIVITY_RETENTION_DAYS} days'`, "g")) ?? []).length === 2);
check("sin imágenes base64", sql.includes("private.strip_base64(coalesce(old_data") && sql.includes("private.strip_base64(coalesce(new_data"));
check("sin rutas de archivos ni conversaciones de IA", ["'storagePath'", "'downloadUrl'", "'messages'", "'richTextHtml'"].every((k) => sql.includes(k)));
check("tamaño acotado por valor, por entrada y por fila", sql.includes(`, ${ACTIVITY_VALUE_MAX})`) && sql.includes(`where ord <= ${ACTIVITY_MAX_CHANGES}`) && /octet_length\(changes::text\) <= 20000/.test(sql));
check("un fallo del registro no impide guardar", /exception when others then\s+raise warning[^;]*;\s+return null;/.test(sql));
check("nadie escribe el registro ni las visitas desde el navegador", ["card_activity", "space_visits"].every((t) => sql.includes(`revoke all on public.${t} from anon, authenticated;`) && sql.includes(`grant select on public.${t} to authenticated;`)) && !/for (insert|update|delete) to authenticated/.test(sql));
check("la actividad sigue los permisos de la ficha", /card_activity_select[\s\S]*card_rank_by_id\(workspace_id, node_id\) >= 1/.test(sql));
check("las visitas son privadas", /space_visits_select_own[\s\S]*user_id = \(select auth\.uid\(\)\)/.test(sql));
check("rls_cards.sql lo cubre", ["touch_space_visit", "card_activity", "31 days", "61 seconds"].every((t) => fs.readFileSync("supabase/tests/rls_cards.sql", "utf8").includes(t)));
check("declarado en /privacidad", fs.readFileSync("src/app/privacidad/page.tsx", "utf8").includes("Actividad del espacio"));

console.log(`\n${passed} correctas · ${failed} fallidas\n`);
if (failed > 0) process.exit(1);
