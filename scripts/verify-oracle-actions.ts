// ============================================================================
// ANDROS — VERIFICACIÓN DE LAS ACCIONES DEL ORÁCULO
// Ejecuta: npm run verify:oracle-actions
//   1. Validación de lo que propone el modelo.
//   2. Presupuesto, 3. Calendario, 4. Listas, 5. Mensajes programados.
//   6. La vista previa es obligatoria y no puede quedarse vieja.
//   7. Permisos por ficha.
//   8. Un solo «Deshacer» que respeta lo posterior.
// ============================================================================

import fs from "node:fs";
import { sanitizeTypedAction, describeEditable } from "@/lib/oracle/typedActions";
import {
  applyOracleActions,
  defaultAcceptedActions,
  oracleLevel,
  planOracleActions,
  proposeActions,
  type ProposedAction,
} from "@/lib/oracle/planActions";
import { buildOracleCanvasContext } from "@/lib/oracle/buildCanvasContext";
import { runLocalOracle } from "@/lib/oracle/localInterpreter";
import { sanitizeBudgetSheet } from "@/lib/budget/budgetSheet";
import type { WorkspaceRole } from "@/lib/access/permissions";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { useWorkspaceManagerStore } from "@/store/useWorkspaceManagerStore";
import { useCloudStore } from "@/store/useCloudStore";
import { useCdeStore } from "@/store/useCdeStore";
import { useToastStore } from "@/store/useToastStore";
import type { BudgetSheetPayload, CalendarCardPayload, CardAccess, EngineeringNodeData, SketchNotePayload } from "@/types/workspace";
import type { OracleAction } from "@/types/oracle";
import { fakeChat } from "./stubs/supabase-client";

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
(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame ??= () => 0;
const store = () => useWorkspaceStore.getState();
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

const WS = "ws-oraculo";
function actAs(role: WorkspaceRole): void {
  useCloudStore.getState().setWorkspaceId(WS);
  useWorkspaceManagerStore.getState().setSharedWorkspaces(
    role === "owner" ? [] : [{ id: WS, name: "E", folder: "", createdAt: "", updatedAt: "", ownerId: "u", ownerName: "D", role }]
  );
}

const base = (id: string, access?: CardAccess) => ({
  id,
  title: `T ${id}`,
  codeTag: "X",
  position: { x: 0, y: 0 },
  updatedAt: "",
  ...(access ? { access } : {}),
});
const budget = (id = "b", access?: CardAccess): EngineeringNodeData => ({
  ...base(id, access),
  type: "budget-sheet-node",
  budgetSheetData: sanitizeBudgetSheet({
    columns: [
      { label: "Concepto", format: "text", total: false },
      { label: "Cant.", format: "number", total: false },
      { label: "Unitario", format: "currency", total: false },
      { label: "Total", format: "currency", total: true, formula: "=B1*C1" },
    ],
    gridCells: { A1: { raw: "Renta" }, B1: { raw: "1" }, C1: { raw: "1200" }, D1: { raw: "=B1*C1" }, A2: { raw: "Comida" }, B2: { raw: "10" }, C2: { raw: "15" }, D2: { raw: "=B2*C2" } },
    rows: 4,
    currency: "USD",
  }),
});
const calendar = (id = "c", access?: CardAccess): EngineeringNodeData => ({
  ...base(id, access),
  type: "calendar-node",
  calendarData: { events: [{ id: "e1", title: "Reunión", date: "2026-12-10", startTime: "09:00", endTime: "10:00" }, { id: "e2", title: "Entrega", date: "2026-12-20", startTime: null, endTime: null }] },
});
const note = (id = "n", access?: CardAccess): EngineeringNodeData => ({
  ...base(id, access),
  type: "sketch-note-node",
  sketchNoteData: {
    richTextHtml: "", strokes: [], canvasMode: "text", canvasSize: { width: 1, height: 1 },
    textBlocks: [{ id: "t1", type: "paragraph", text: "Hola" }],
    checklistItems: [{ id: "k1", text: "Comprar", checked: false }, { id: "k2", text: "Pintar", checked: true }],
  },
});
const rules = (mode: CardAccess["mode"], visibility: CardAccess["visibility"] = "space", grant: CardAccess["grant"] = null): CardAccess => ({ visibility, mode, grant });

const load = (...nodes: EngineeringNodeData[]) => store().hydrateWorkspace(clone(nodes), []);
const find = (id: string) => store().nodes.find((n) => n.id === id);
const budgetOf = (id = "b") => (find(id) as { budgetSheetData: BudgetSheetPayload }).budgetSheetData;
const eventsOf = (id = "c") => (find(id) as { calendarData: CalendarCardPayload }).calendarData.events;
const itemsOf = (id = "n") => (find(id) as { sketchNoteData: SketchNotePayload }).sketchNoteData.checklistItems;
const types: Record<string, EngineeringNodeData["type"]> = { b: "budget-sheet-node", c: "calendar-node", n: "sketch-note-node" };
const clean = (raw: unknown) => sanitizeTypedAction(raw, (id) => types[id]);
const b = (over: Record<string, unknown>) => clean({ type: "budget_update", nodeId: "b", ...over }) as OracleAction;
const c = (over: Record<string, unknown>) => clean({ type: "calendar_update", nodeId: "c", ...over }) as OracleAction;
const l = (over: Record<string, unknown>) => clean({ type: "list_update", nodeId: "n", ...over }) as OracleAction;
const everything = (proposed: ProposedAction[]) => new Set(proposed.map((p) => p.id));
/** Vista previa + aplicar, como en la interfaz. */
function previewAndApply(...actions: OracleAction[]) {
  const proposed = proposeActions(actions);
  const accepted = defaultAcceptedActions(proposed);
  const plan = planOracleActions(proposed, accepted);
  return { plan, result: applyOracleActions(proposed, accepted, plan) };
}
const snapshot = () => JSON.stringify(store().nodes.map((n) => ({ ...n, updatedAt: "" })));
const undoToast = () => useToastStore.getState().toasts.filter((t) => t.action?.label === "Deshacer").at(-1)?.action?.onAction();

async function main(): Promise<void> {
  // --------------------------------------------------------------------------
  section("1) Validación de lo que propone el modelo");
  // --------------------------------------------------------------------------
  check("la ficha debe estar en el contexto y ser del tipo", clean({ type: "budget_update", nodeId: "zzz", setCells: [{ address: "A1", value: "x" }] }) === null && clean({ type: "budget_update", nodeId: "c", setCells: [{ address: "A1", value: "x" }] }) === null && clean({ type: "calendar_update", nodeId: "n", add: [{ title: "x", date: "2026-12-12" }] }) === null);
  check("una acción vacía no se propone", b({}) === null && c({ add: [{}] }) === null && l({ add: ["  "] }) === null);
  check("direcciones, valores y filas imposibles fuera", (() => {
    const a = b({ setCells: [{ address: "a2", value: 5 }, { address: "Z1", value: "x" }, { address: "A0", value: "x" }, { address: "A201", value: "x" }, { address: "A2", value: "dup" }, { address: "B1", value: { x: 1 } }], addRows: [{ A: "x", Z: "y", B: 3 }, {}, null], removeRows: [1, 1, -2, 2.5, "x", 999] });
    return a?.type === "budget_update" && JSON.stringify(a.setCells) === '[{"address":"A2","value":"5"}]' && JSON.stringify(a.addRows) === '[{"A":"x","B":"3"}]' && JSON.stringify(a.removeRows) === "[1]";
  })());
  check("eventos: sin título o fecha válida, fuera; horas raras, fuera", (() => {
    const a = c({ add: [{ title: "A", date: "2026-02-31" }, { title: "", date: "2026-12-12" }, { title: "B", date: "2026-12-12", startTime: "25:00" }], update: [{ eventId: "e1", changes: {} }, { eventId: "", changes: { title: "x" } }] });
    return a?.type === "calendar_update" && a.add.length === 1 && a.add[0].startTime === "" && a.update.length === 0;
  })());
  check("mensajes: hora local completa y texto", clean({ type: "schedule_message", body: "Hola", at: "mañana" }) === null && clean({ type: "schedule_message", body: " ", at: "2026-12-12T10:00" }) === null && clean({ type: "schedule_message", body: "Hola", at: "2026-13-40T10:00" }) === null && clean({ type: "schedule_message", body: "Hola", at: "2026-12-12T10:00:00Z" })?.type === "schedule_message");
  check("topes de tamaño", (() => {
    const a = b({ setCells: Array.from({ length: 200 }, (_, i) => ({ address: `A${i + 1}`, value: "x".repeat(999) })) });
    return a?.type === "budget_update" && a.setCells.length === 60 && a.setCells[0].value.length === 120;
  })());
  check("otros tipos no pasan por aquí", clean({ type: "delete_everything" }) === null && clean(null) === null && clean([]) === null);

  // --------------------------------------------------------------------------
  section("2) Presupuesto");
  // --------------------------------------------------------------------------
  actAs("owner");
  load(budget());
  let original = snapshot();
  let run = previewAndApply(b({ setCells: [{ address: "C1", value: "1500" }] }));
  check("el diff enseña antes, después y el total nuevo", run.plan[0].lines.some((x) => x.kind === "change" && x.label === "C1 · Unitario" && x.from.includes("1.200") && x.to.includes("1.500")) && run.plan[0].lines.some((x) => x.kind === "info" && x.from.includes("1.350") && x.to.includes("1.650")), run.plan[0].lines);
  check("recalcula la fila", budgetOf().gridCells.D1.computed === "1500");
  undoToast();
  check("deshacer devuelve la hoja exacta", snapshot() === original);
  run = previewAndApply(b({ addRows: [{ A: "Audio", B: "2", C: "400" }, { A: "Luz", B: "1", C: "90" }, { A: "Extra", B: "1", C: "1" }] }));
  check("las filas nuevas usan las vacías y después añaden, con su fórmula", budgetOf().gridCells.A3.raw === "Audio" && budgetOf().gridCells.D3.raw === "=B3*C3" && budgetOf().gridCells.A5.raw === "Extra" && budgetOf().rows === 5, budgetOf().gridCells);
  undoToast();
  check("y se deshacen todas juntas", snapshot() === original);
  run = previewAndApply(b({ removeRows: [1] }));
  check("quitar una fila desplaza las demás", budgetOf().gridCells.A1.raw === "Comida" && budgetOf().gridCells.D1.raw === "=B1*C1" && run.plan[0].lines[0].kind === "remove");
  undoToast();
  check("y vuelve al deshacer", snapshot() === original);
  const planOnly = (...actions: OracleAction[]) => {
    const p = proposeActions(actions);
    return planOracleActions(p, everything(p));
  };
  check("una celda fuera de la hoja no se aplica y se explica", planOnly(b({ setCells: [{ address: "J1", value: "x" }, { address: "A9", value: "x" }] }))[0].blocked);
  check("una fórmula que rompe algo avisa", planOnly(b({ setCells: [{ address: "C1", value: "=D1" }] }))[0].problems.some((p) => p.includes("error")));
  check("repetir lo que hay no es un cambio", planOnly(b({ setCells: [{ address: "A1", value: "Renta" }] }))[0].blocked);
  check("quitar una fila vacía no hace nada", planOnly(b({ removeRows: [4] }))[0].blocked);
  load(budget());
  previewAndApply(b({ addRows: [{ A: "X" }], setCells: [{ address: "A2", value: "Cena" }] }));
  store().updateNodePayload("b", { gridCells: { ...budgetOf().gridCells, B1: { raw: "7", computed: "7" } } });
  undoToast();
  check("deshacer respeta la celda que otra persona cambió", budgetOf().gridCells.B1.raw === "7" && budgetOf().gridCells.A2.raw === "Comida" && budgetOf().gridCells.A3 === undefined);

  // --------------------------------------------------------------------------
  section("3) Calendario");
  // --------------------------------------------------------------------------
  load(calendar());
  original = snapshot();
  run = previewAndApply(c({ update: [{ eventId: "e1", changes: { date: "2026-12-11" } }], remove: ["e2"], add: [{ title: "Cena", date: "2026-12-24", startTime: "20:00" }] }));
  check("mueve, quita y añade en un lote", eventsOf().length === 2 && eventsOf()[0].date === "2026-12-11" && eventsOf()[0].startTime === "09:00" && eventsOf().some((e) => e.title === "Cena"));
  check("cada cambio tiene su línea", run.plan[0].lines.map((x) => x.kind).join() === "change,remove,add" && run.plan[0].lines[0].from.includes("10 dic") && run.plan[0].lines[0].to.includes("11 dic"), run.plan[0].lines);
  undoToast();
  check("deshacer en un paso", snapshot() === original, eventsOf());
  check("un evento que ya no está se avisa", planOnly(c({ remove: ["nada"] }))[0].blocked);
  check("una hora final sin inicio se rechaza", planOnly(c({ add: [{ title: "X", date: "2026-12-12", endTime: "10:00" }] }))[0].problems.some((p) => p.includes("hora de inicio")));
  check("no duplica un evento igual", planOnly(c({ add: [{ title: "Reunión", date: "2026-12-10", startTime: "09:00" }] }))[0].blocked);

  // --------------------------------------------------------------------------
  section("4) Listas");
  // --------------------------------------------------------------------------
  load(note());
  original = snapshot();
  run = previewAndApply(l({ add: ["Barrer", "comprar"], check: ["k1"], remove: ["k2"] }));
  check("marca, quita y añade sin duplicar", JSON.stringify(itemsOf().map((i) => [i.text, i.checked])) === '[["Comprar",true],["Barrer",false]]' && run.plan[0].problems.length === 1, itemsOf());
  store().updateNodePayload("n", { checklistItems: [...itemsOf(), { id: "otra", text: "De otra persona", checked: false }] });
  undoToast();
  check("deshacer conserva la tarea que añadió otra persona", JSON.stringify(itemsOf().map((i) => i.id)) === '["k1","k2","otra"]' && !itemsOf()[0].checked, itemsOf());
  check("una tarea desconocida no hace nada", planOnly(l({ check: ["zz"] }))[0].blocked);

  // --------------------------------------------------------------------------
  section("5) Mensajes programados");
  // --------------------------------------------------------------------------
  const inTwoHours = (() => {
    const d = new Date(Date.now() + 2 * 3_600_000);
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  })();
  const message = (over: Record<string, unknown> = {}) => clean({ type: "schedule_message", body: "Mañana @Obra revisa", at: inTwoHours, ...over }) as OracleAction;
  load();
  useCloudStore.setState({ user: null });
  check("sin sesión no se puede", planOnly(message())[0].blocked);
  useCloudStore.setState({ user: { id: "yo", name: "Yo", email: "", avatarUrl: null } as never });
  useCdeStore.getState().hydrateSpace(WS, { ownerId: "yo", areas: ["Obra"], people: [{ userId: "u2", name: "Ana", username: "ana", role: "editor", area: "Obra" }] });
  useCdeStore.getState().setChatStatus("ready");
  const shownPlan = planOnly(message())[0];
  check("enseña la hora, el texto completo y a quién avisará", shownPlan.lines[0].to === "Mañana @Obra revisa" && shownPlan.lines[1].to.startsWith("1 persona"), shownPlan);
  check("hora pasada o muy lejana", planOnly(message({ at: "2020-01-01T10:00" }))[0].blocked && planOnly(message({ at: "2099-01-01T10:00" }))[0].blocked);
  check("nunca avisa a @IA", planOnly(message({ body: "@IA revisa" }))[0].blocked);
  actAs("viewer");
  check("«Solo lectura» no programa", planOnly(message())[0].blocked);
  actAs("commenter");
  check("«Comentarista» programa, pero no cambia el lienzo", !planOnly(message())[0].blocked && (load(budget()), planOnly(b({ setCells: [{ address: "A1", value: "x" }] }))[0].blocked));
  actAs("owner");
  load(budget());
  original = snapshot();
  const before = fakeChat.rows.length;
  planOnly(message());
  check("la vista previa no envía nada", fakeChat.rows.length === before);
  const mixed = previewAndApply(b({ setCells: [{ address: "A1", value: "Local" }] }), message());
  const entries = mixed.result.status === "applied" ? await mixed.result.messages : [];
  check("al aceptar se programa con su hora y su mención", fakeChat.rows.length === 1 && fakeChat.rows[0].visible_at === new Date(inTwoHours).toISOString() && JSON.stringify(fakeChat.rows[0].mentions).includes("Obra") && entries[0].startsWith("Mensaje programado"), fakeChat.rows);
  check("queda en tus programados, no en lo visible", useCdeStore.getState().scheduled.length === 1 && useCdeStore.getState().messages.length === 0);
  undoToast();
  await tick();
  check("un solo «Deshacer» revierte la hoja y cancela el mensaje", snapshot() === original && fakeChat.rows.length === 0 && useCdeStore.getState().scheduled.length === 0);
  fakeChat.failNext = true;
  const broken = previewAndApply(message());
  check("si la base lo rechaza, se dice", broken.result.status === "applied" && (await broken.result.messages)[0].includes("no se pudo"));
  useCdeStore.setState({ scheduled: Array.from({ length: 19 }, (_, i) => ({ id: `s${i}` })) as never });
  const two = planOnly(message(), message({ body: "Otro" }));
  check("el tope de 20 cuenta lo que ya va en el lote", !two[0].blocked && two[1].blocked);
  useCdeStore.setState({ scheduled: [] });

  // --------------------------------------------------------------------------
  section("6) Vista previa obligatoria");
  // --------------------------------------------------------------------------
  load(budget(), calendar(), note());
  original = snapshot();
  const proposed = proposeActions([
    { type: "apply_human_layout" },
    { type: "create_text_block", title: "Resumen", content: "Hola", linkedNodeId: "b" },
    { type: "connect_nodes", fromNodeId: "b", toNodeId: "c" },
    { type: "update_node_note", nodeId: "n", content: "Otra línea", mode: "append" },
    b({ setCells: [{ address: "A1", value: "Local" }] }),
  ]);
  const accepted = defaultAcceptedActions(proposed);
  const plan = planOracleActions(proposed, accepted);
  check("planear no toca el lienzo", snapshot() === original && store().connections.length === 0);
  check("TODA acción tiene una línea que ver (también las de siempre)", plan.length === 5 && plan.every((p) => p.lines.length > 0 && !p.blocked), plan);
  check("el orden del lote: contenido, textos, fichas, cables y posición", plan.map((p) => p.action.type).join() === "budget_update,update_node_note,create_text_block,connect_nodes,apply_human_layout");
  check("los ids no se repiten entre propuestas", proposeActions([{ type: "auto_layout" }])[0].id !== proposeActions([{ type: "auto_layout" }])[0].id);
  const done = applyOracleActions(proposed, accepted, plan);
  check("aplica el lote completo", done.status === "applied" && done.log.length === 5 && store().nodes.length === 4 && store().connections.length === 2, done);
  if (done.status === "applied") done.undo();
  check("un solo «Deshacer»: contenido, fichas, cables y posiciones", snapshot() === original && store().connections.length === 0);
  if (done.status === "applied") done.undo();
  check("deshacer dos veces no hace nada más", snapshot() === original);

  const single = proposeActions([b({ setCells: [{ address: "A1", value: "Local" }] })]);
  const shown = planOracleActions(single, everything(single));
  store().updateNodePayload("b", { gridCells: { ...budgetOf().gridCells, A1: { raw: "Salón", computed: "Salón" } } });
  const stale = applyOracleActions(single, everything(single), shown);
  check("si el lienzo cambió, NO aplica y enseña el diff nuevo", stale.status === "stale" && budgetOf().gridCells.A1.raw === "Salón" && stale.plan[0].lines[0].from === "Salón");
  check("sin nada marcado no cambia nada", (() => {
    const now = snapshot();
    applyOracleActions(single, new Set(), planOracleActions(single, new Set()));
    return snapshot() === now;
  })());
  const modal = fs.readFileSync("src/components/shared/OracleModal.tsx", "utf8").replace(/\r\n/g, "\n");
  check("el Estudio no ejecuta acciones por su cuenta", !/aiApplyHumanLayout|aiConnectNodes|aiUpdateNodeNote|aiAnnotateSelected|aiCreateNode\b/.test(modal) && /if \(mode === "canvas"\) proposeToUser\(data\.actions \?\? \[\]\)/.test(modal) && /proposeToUser\(reflex\.actions\)/.test(modal));
  check("solo la vista previa aplica", (() => {
    const users = ["src/components", "src/lib", "src/hooks", "src/store", "src/app"].flatMap((dir) =>
      (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => `${dir}/${f.replace(/\\/g, "/")}`)
    );
    return users.filter((f) => fs.readFileSync(f, "utf8").includes("applyOracleActions(")).sort().join() === "src/components/oracle/OracleActionReview.tsx,src/lib/oracle/planActions.ts";
  })());
  const route = fs.readFileSync("src/app/api/oracle/route.ts", "utf8");
  check("el servidor solo acepta fichas editables y mensajes si se puede", /a\.type === "schedule_message" \? canSchedule : editableIds\.has/.test(route) && /sanitizeTypedAction\(a, \(id\) => typeById\.get\(id\)\)/.test(route));
  check("el intérprete local también propone", !/Creé|Conecté|Ordené/.test(JSON.stringify(runLocalOracle("ordena el lienzo", buildOracleCanvasContext(store().nodes, [], null, null)))));

  // --------------------------------------------------------------------------
  section("7) Permisos por ficha");
  // --------------------------------------------------------------------------
  actAs("editor");
  load(budget("b", rules("fill")), calendar("c", rules("fill")), note("n", rules("view")), budget("sec", rules("role", "restricted", "edit")), budget("libre"));
  check("nivel: llenar, ninguno y editar", ["b", "n", "sec", "libre"].map((id) => oracleLevel(find(id)!)).join() === "fill,none,none,edit");
  const context = buildOracleCanvasContext(store().nodes, [], null, null, oracleLevel);
  const editable = (id: string) => context.nodes.find((n) => n.id === id)?.editable;
  check("a la IA solo se le ofrecen las que puedes cambiar", Boolean(editable("b")) && Boolean(editable("libre")) && !editable("c") && !editable("n") && !context.nodes.some((n) => n.id === "sec"));
  check("y se le dice si es «Solo llenar»", context.nodes.find((n) => n.id === "b")?.editLevel === "fill");
  check("sin permisos indicados no se ofrece nada", buildOracleCanvasContext(store().nodes, [], null, null).nodes.every((n) => n.editable === undefined));
  check("«Solo llenar»: valores sí, fórmulas y filas no", (() => {
    const p = planOnly(b({ setCells: [{ address: "C1", value: "99" }, { address: "D1", value: "5" }, { address: "B2", value: "=1+1" }], removeRows: [2] }))[0];
    return p.lines.filter((x) => x.kind === "change").length === 1 && p.problems.length === 3;
  })());
  previewAndApply(b({ setCells: [{ address: "C1", value: "99" }], addRows: [{ A: "Nueva", B: "1", C: "1" }] }));
  check("«Solo llenar»: usa filas vacías y su fórmula automática", budgetOf().gridCells.C1.raw === "99" && budgetOf().gridCells.D3.raw === "=B3*C3" && budgetOf().rows === 4);
  check("«Solo llenar»: sin filas vacías no añade", planOnly(b({ addRows: [{ A: "1" }, { A: "2" }, { A: "3" }] }))[0].problems.some((p) => p.includes("No quedan filas")));
  check("calendario y listas sin «editar»: bloqueados", planOnly(c({ remove: ["e1"] }))[0].blocked && planOnly(l({ check: ["k1"] }))[0].blocked);
  check("una restringida se bloquea aunque llegue su id", planOnly({ type: "budget_update", nodeId: "sec", setCells: [{ address: "A1", value: "x" }], addRows: [], removeRows: [] })[0].problems[0].includes("restringidas") && planOnly({ type: "connect_nodes", fromNodeId: "sec", toNodeId: "libre" })[0].blocked && planOnly({ type: "update_node_note", nodeId: "sec", content: "x" })[0].blocked);
  const late = proposeActions([{ type: "budget_update", nodeId: "libre", setCells: [{ address: "A1", value: "x" }], addRows: [], removeRows: [] }]);
  const latePlan = planOracleActions(late, everything(late));
  useWorkspaceStore.setState((s) => ({ nodes: s.nodes.map((n) => (n.id === "libre" ? { ...n, access: rules("view") } : n)) }));
  check("permiso retirado con la vista previa abierta: no aplica", applyOracleActions(late, everything(late), latePlan).status === "stale" && budgetOf("libre").gridCells.A1.raw === "Renta");
  actAs("viewer");
  check("«Solo lectura»: todo bloqueado", planOnly({ type: "auto_layout" }, { type: "create_node" }, { type: "connect_nodes", fromNodeId: "b", toNodeId: "libre" }, b({ setCells: [{ address: "A1", value: "x" }] })).every((p) => p.blocked));

  // --------------------------------------------------------------------------
  section("8) Detalles");
  // --------------------------------------------------------------------------
  actAs("owner");
  load(budget());
  previewAndApply(b({ setCells: [{ address: "A1", value: "Local" }] }));
  useCloudStore.getState().setWorkspaceId("otro");
  undoToast();
  check("en otro espacio no se deshace nada", budgetOf().gridCells.A1.raw === "Local");
  useCloudStore.getState().setWorkspaceId(WS);
  check("lo direccionable trae letras, filas e ids", /A «Concepto»/.test(describeEditable(budget())!) && /1: A1=Renta/.test(describeEditable(budget())!) && describeEditable(calendar())!.includes("[e1]") && describeEditable(note())!.includes("[k2] [x] Pintar"));
  const chained = proposeActions([b({ addRows: [{ A: "Uno" }] }), b({ addRows: [{ A: "Dos" }] })]);
  const one = planOracleActions(chained, everything(chained));
  const two2 = planOracleActions(chained, new Set([chained[1].id]));
  check("desmarcar una acción recalcula las siguientes", one[1].lines[0].label === "Fila 4" && two2[1].lines[0].label === "Fila 3");

  console.log(`\n${passed} correctas · ${failed} fallidas\n`);
  if (failed > 0) process.exit(1);
  process.exit(0);
}

void main();
