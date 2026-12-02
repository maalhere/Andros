// ============================================================================
// ANDROS — VERIFICACIÓN DE LOS PERMISOS POR FICHA
// Ejecuta: npm run verify:permissions
//   1. Nivel de cada rol en cada modo (espejo de private.card_rank).
//   2. «Solo llenar contenido».
//   3. El lienzo rechaza cambios y borrados sin permiso.
//   4. Fugas: portapapeles, IA, calendario, portafolio, sala en vivo.
//   5. Guardado en la nube: orden estable y lote sin fichas ajenas.
//   6. Coherencia con supabase/schema.sql §24 y con rls_cards.sql.
// La RLS se prueba de verdad con supabase/tests/rls_cards.sql.
// ============================================================================

import fs from "node:fs";
import {
  CARD_ACCESS_MODES,
  CARD_GRANT_LEVELS,
  canDeleteCard,
  cardAccessFrom,
  cardBadge,
  cardLevel,
  fillOnlyPatch,
  fillValues,
  isFillable,
  withoutRestricted,
} from "@/lib/access/cardAccess";
import type { WorkspaceRole } from "@/lib/access/permissions";
import { setKnownMemberRoles } from "@/lib/access/memberRoles";
import { createClipboard, parseClipboard, planPaste } from "@/lib/canvas/clipboard";
import { copyCards, cutCards } from "@/lib/canvas/clipboardActions";
import { collectUpstreamContext, serializeNodeForContext } from "@/lib/canvas/contextGraph";
import { buildImpactRequest, hasDirectNeighbors } from "@/lib/canvas/impact";
import { deleteNodesWithUndo, recolorWithUndo, resetWorkspaceWithUndo } from "@/lib/canvas/undoable";
import { cardColorOf } from "@/lib/canvas/cardColors";
import { calendarSources } from "@/lib/calendar/calendarCard";
import { extractCalendarEvents } from "@/lib/calendar/extractEvents";
import { reportCardsFrom } from "@/lib/cde/aiClient";
import { buildOracleCanvasContext } from "@/lib/oracle/buildCanvasContext";
import { boardFieldHints } from "@/lib/math/formulaClient";
import { snapshotFromCanvas } from "@/lib/arena/portfolio";
import { planForSheet } from "@/lib/forms/nodeFillActions";
import { requestAutofill } from "@/lib/forms/autofillClient";
import { updateFormField } from "@/lib/forms/formActions";
import { shiftFormulaRow } from "@/lib/canvas/sheet";
import { applyRemoteNodeDelete, applyRemoteNodeUpsert, startCanvasSync } from "@/lib/collab/canvasSync";
import { emitCardsSaved } from "@/lib/collab/cardSignals";
import { assignSortOrders, nodeToRow, parseImportedNode, rowToNode, type NodeRow } from "@/hooks/useCloudSync";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { useWorkspaceManagerStore } from "@/store/useWorkspaceManagerStore";
import { useCloudStore } from "@/store/useCloudStore";
import { useToastStore } from "@/store/useToastStore";
import { useImpactStore } from "@/store/useImpactStore";
import type { CardAccess, CardAccessMode, CardGrantLevel, EngineeringNodeData, NodeConnection } from "@/types/workspace";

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
const store = () => useWorkspaceStore.getState();
const find = (id: string) => store().nodes.find((n) => n.id === id);
const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const WS = "ws-permisos";
/** Simula tu rol en el espacio abierto. */
function actAs(role: WorkspaceRole): void {
  useCloudStore.getState().setWorkspaceId(WS);
  useWorkspaceManagerStore.getState().setSharedWorkspaces(
    role === "owner"
      ? []
      : [{ id: WS, name: "E", folder: "", createdAt: "", updatedAt: "", ownerId: "u-owner", ownerName: "Dueño", role }]
  );
}

const rules = (visibility: "space" | "restricted", mode: CardAccessMode, grant: CardGrantLevel | null = null): CardAccess => ({
  visibility,
  mode,
  grant,
});

const note = (id: string, text: string, access?: CardAccess): EngineeringNodeData => ({
  id,
  type: "sketch-note-node",
  title: `Nota ${id}`,
  codeTag: "NOTE",
  position: { x: 0, y: 0 },
  updatedAt: "",
  ...(access ? { access } : {}),
  sketchNoteData: {
    richTextHtml: "",
    textBlocks: [{ id: "b", type: "paragraph", text }],
    checklistItems: [],
    strokes: [],
    canvasMode: "text",
    canvasSize: { width: 100, height: 100 },
  },
});
const form = (id: string, access?: CardAccess): EngineeringNodeData => ({
  id,
  type: "form-sheet-node",
  title: `Ficha ${id}`,
  codeTag: "FICHA",
  position: { x: 0, y: 0 },
  updatedAt: "",
  ...(access ? { access } : {}),
  formSheetData: {
    templateId: "custom",
    category: "General",
    attachments: [],
    fields: [
      { id: "f1", fieldKey: "responsable", label: "Responsable", type: "text", value: "" },
      { id: "f2", fieldKey: "peso", label: "Peso", type: "number", value: null },
      { id: "f3", fieldKey: "fecha", label: "Fecha", type: "date", value: "2026-12-24" },
      { id: "f4", fieldKey: "foto", label: "Foto", type: "photo", value: null, photos: [] },
    ],
  },
});
const budget = (id: string, access?: CardAccess): EngineeringNodeData => ({
  id,
  type: "budget-sheet-node",
  title: `Presupuesto ${id}`,
  codeTag: "PRESUPUESTO",
  position: { x: 0, y: 0 },
  updatedAt: "",
  ...(access ? { access } : {}),
  budgetSheetData: {
    columns: [
      { label: "Concepto", format: "text", total: false },
      { label: "Monto", format: "currency", total: true },
    ],
    gridCells: { A1: { raw: "Renta", computed: "Renta" }, B1: { raw: "10", computed: "10" } },
    rows: 8,
    currency: "USD",
  },
});
const calendar = (id: string, access?: CardAccess): EngineeringNodeData => ({
  id,
  type: "calendar-node",
  title: `Calendario ${id}`,
  codeTag: "CALENDARIO",
  position: { x: 0, y: 0 },
  updatedAt: "",
  ...(access ? { access } : {}),
  calendarData: { events: [{ id: "e1", title: `Evento de ${id}`, date: "2026-12-20", startTime: null, endTime: null }] },
});
const ai = (id: string): EngineeringNodeData => ({
  id,
  type: "ai-chat-node",
  title: "IA",
  codeTag: "IA",
  position: { x: 0, y: 0 },
  updatedAt: "",
  aiChatData: { provider: "gemini", model: "auto", messages: [], status: "idle" },
});
const cable = (from: string, to: string): NodeConnection => ({
  id: `${from}-${to}`,
  fromNodeId: from,
  toNodeId: to,
  fromPort: "right",
  toPort: "left",
  label: `cable ${from}`,
});

const schema = fs.readFileSync("supabase/schema.sql", "utf8").replace(/\r\n/g, "\n");
const section24 = schema.slice(schema.indexOf("-- 24. (Bloque 3"), schema.includes("-- 25. (Bloque 3") ? schema.indexOf("-- 25. (Bloque 3") : undefined);

// ----------------------------------------------------------------------------
section("1) Nivel efectivo: rol + regla de la ficha + excepción");
// ----------------------------------------------------------------------------
const ROLES: WorkspaceRole[] = ["owner", "editor", "commenter", "viewer"];
const ORDER = ["none", "view", "comment", "fill", "edit", "owner"];
check("sin reglas, manda el rol", ROLES.map((r) => cardLevel(undefined, r)).join() === "owner,edit,comment,view");
check(
  "el dueño siempre manda, con cualquier regla",
  (["space", "restricted"] as const).every((v) => CARD_ACCESS_MODES.every((m) => cardLevel(rules(v, m), "owner") === "owner"))
);
check("restringida sin excepción: nadie más la ve", (["editor", "commenter", "viewer"] as const).every((r) => cardLevel(rules("restricted", "role"), r) === "none"));
check("restringida con «editar»: editor edita, comentarista comenta, lector ve", (["editor", "commenter", "viewer"] as const).map((r) => cardLevel(rules("restricted", "role", "edit"), r)).join() === "edit,comment,view");
const never = ROLES.slice(1).every((role) =>
  (["space", "restricted"] as const).every((v) =>
    CARD_ACCESS_MODES.every((m) =>
      [null, ...CARD_GRANT_LEVELS].every(
        (g) => ORDER.indexOf(cardLevel(rules(v, m, g), role)) <= ORDER.indexOf(cardLevel(undefined, role))
      )
    )
  )
);
check("ninguna combinación da más que el rol del espacio", never);
check("Solo ver / comentar / llenar limitan a un editor", (["view", "comment", "fill"] as const).every((m) => cardLevel(rules("space", m), "editor") === m));
check("una excepción sube o baja la regla general", cardLevel(rules("space", "view", "edit"), "editor") === "edit" && cardLevel(rules("space", "edit", "view"), "editor") === "view");
check("bloqueo del dueño: ni con excepción «editar»", cardLevel(rules("space", "owner", "edit"), "editor") === "comment" && cardLevel(rules("restricted", "owner", "edit"), "editor") === "comment");
check("bloqueo del dueño con excepción «solo ver»", cardLevel(rules("space", "owner", "view"), "editor") === "view");
check("borrar una ficha con reglas: solo el dueño", !canDeleteCard({ access: rules("space", "edit", "edit") }, "editor") && canDeleteCard({ access: rules("space", "owner") }, "owner") && canDeleteCard({}, "editor") && !canDeleteCard({}, "viewer"));
check("valores desconocidos de la base no abren nada", cardAccessFrom("restricted", "x", "y")?.grant === null && cardLevel(cardAccessFrom("restricted", "x", "y"), "editor") === "none" && cardAccessFrom(undefined, undefined, undefined) === undefined);
check("distintivo legible para cada caso", cardBadge(undefined, "editor") === null && cardBadge(rules("space", "view"), "editor") === "Solo ver" && cardBadge(rules("restricted", "role"), "owner") === "Restringida" && cardBadge(rules("space", "owner"), "editor") === "Bloqueada por el dueño");

// Espejo con el SQL: se evalúa la MISMA tabla que private.card_rank().
const sqlRank = section24.match(/function private\.card_rank\([\s\S]*?\$\$([\s\S]*?)\$\$/)?.[1] ?? "";
check(
  "SQL card_rank: mismas reglas y en el mismo orden",
  [
    "when r.base is null then 0",
    "when r.base = 5 then 5",
    "when vis = 'space' and mode = 'role' then r.base",
    "when vis = 'restricted' and g.level is null then 0",
    "when mode = 'owner' then least(r.base, 2, coalesce(private.card_level_rank(g.level), 2))",
    "else least(r.base, coalesce(private.card_level_rank(g.level), private.card_level_rank(mode), 4))",
    "when 'owner' then 5 when 'editor' then 4 when 'commenter' then 2 when 'viewer' then 1",
  ].every((line, i, all) => sqlRank.includes(line) && (i === 0 || i === all.length - 1 || sqlRank.indexOf(line) > sqlRank.indexOf(all[i - 1])))
);

// ----------------------------------------------------------------------------
section("2) «Solo llenar contenido»");
// ----------------------------------------------------------------------------
const sheet = form("s");
check("admiten llenado las Fichas y los Presupuestos (no las de Resolución ni otras)", isFillable(form("a")) && isFillable(budget("b")) && !isFillable(note("c", "")) && !isFillable({ ...form("d"), formSheetData: { ...(form("d") as { formSheetData: object }).formSheetData, resolution: {} } } as unknown as EngineeringNodeData));
if (sheet.type === "form-sheet-node") {
  const hostile = [
    { ...sheet.formSheetData.fields[0], value: "Ana", label: "Hackeado", type: "number" as const },
    { ...sheet.formSheetData.fields[3], photos: [{ id: "x" }] },
    { id: "nuevo", fieldKey: "x", label: "x", type: "text" as const, value: "x" },
  ];
  const patch = fillOnlyPatch(sheet, { fields: hostile, category: "Otra", attachments: [] }) as { fields: { id: string; label: string; type: string; value: unknown; photos?: unknown[] }[] } & Record<string, unknown>;
  check("solo pasan los valores: ni etiquetas, ni tipos, ni campos nuevos, ni fotos", patch.fields.length === 4 && patch.fields[0].value === "Ana" && patch.fields[0].label === "Responsable" && patch.fields[0].type === "text" && patch.fields[3].photos?.length === 0 && !("category" in patch) && !("attachments" in patch));
  check("un cambio solo de estructura no pasa", fillOnlyPatch(sheet, { fields: sheet.formSheetData.fields.slice(0, 1) }) === null && fillOnlyPatch(sheet, { category: "x" }) === null);
  check("diferencia de valores de una ficha", JSON.stringify(fillValues("form-sheet-node", sheet.formSheetData, { ...sheet.formSheetData, fields: patch.fields })) === '{"f1":"Ana"}');
}
check("diferencia de celdas: cambia, añade y vacía", (() => {
  const before = { gridCells: { A1: { raw: "x" }, B1: { raw: "1" } } };
  const after = { gridCells: { A1: { raw: "y" }, C1: { raw: "=B1" } } };
  return JSON.stringify(fillValues("budget-sheet-node", before, after)) === '{"A1":"y","B1":"","C1":"=B1"}';
})());
check("otros tipos nunca generan valores", Object.keys(fillValues("sketch-note-node", {}, { a: 1 })).length === 0);
check("en un presupuesto solo pasan las celdas", JSON.stringify(Object.keys(fillOnlyPatch(budget("b"), { gridCells: {}, columns: [], rows: 99, currency: "EUR" }) ?? {})) === '["gridCells"]');
// Espejo de private.shift_formula_row (se prueba en PostgreSQL con rls_cards.sql).
check("la fórmula automática que acepta la base es la que escribe la app", shiftFormulaRow('=B1*2+SI(A1="A1";1;0)', 1, 2) === '=B2*2+SI(A2="A1";1;0)' && fs.readFileSync("supabase/tests/rls_cards.sql", "utf8").includes('=B2*2+SI(A2=\\"A1\\";1;0)'));

// ----------------------------------------------------------------------------
section("3) El lienzo respeta los permisos");
// ----------------------------------------------------------------------------
const seed = () =>
  store().hydrateWorkspace(
    [
      note("libre", "abierta"),
      note("ver", "protegida", rules("space", "view")),
      form("llenar", rules("space", "fill")),
      budget("cuentas", rules("space", "fill")),
      note("mia", "restringida", rules("restricted", "role", "edit")),
    ],
    []
  );
actAs("editor");
seed();
store().updateNodePayload("ver", { canvasMode: "draw" });
check("«Solo ver»: no cambia el contenido", (find("ver") as { sketchNoteData: { canvasMode: string } }).sketchNoteData.canvasMode === "text");
store().updateNodePosition("ver", 50, 50);
store().updateNodePositions([{ id: "ver", x: 9, y: 9 }, { id: "libre", x: 9, y: 9 }]);
check("«Solo ver»: no se mueve (las demás sí)", find("ver")?.position.x === 0 && find("libre")?.position.x === 9);
store().updateNodeMeta("ver", { title: "Otro" });
check("«Solo ver»: no cambia el título", find("ver")?.title === "Nota ver");
store().setCardsColor(["ver", "libre"], "sage");
check("«Solo ver»: no cambia el color", cardColorOf(find("ver")!) === null && cardColorOf(find("libre")!) === "sage");
recolorWithUndo(["ver"], "clay");
check("«Solo ver»: tampoco desde el menú", cardColorOf(find("ver")!) === null);
check("«Solo ver»: la IA no la reescribe", store().aiUpdateNodeNote("ver", "x") === false);
store().aiAutoLayout();
check("«Solo ver»: el orden automático no la mueve", find("ver")?.position.x === 0);
check("«Solo llenar»: escribe un valor", updateFormField("llenar", "f1", { value: "Ana" }) && (find("llenar") as { formSheetData: { fields: { value: unknown }[] } }).formSheetData.fields[0].value === "Ana");
check("«Solo llenar»: no renombra un campo", !updateFormField("llenar", "f1", { label: "X" }) && (find("llenar") as { formSheetData: { fields: { label: string }[] } }).formSheetData.fields[0].label === "Responsable");
store().updateNodePayload("cuentas", { rows: 99, gridCells: { A1: { raw: "Luz", computed: "Luz" } } });
check("«Solo llenar»: celdas sí, filas no", (find("cuentas") as { budgetSheetData: { rows: number; gridCells: Record<string, { raw: string }> } }).budgetSheetData.rows === 8 && (find("cuentas") as { budgetSheetData: { gridCells: Record<string, { raw: string }> } }).budgetSheetData.gridCells.A1.raw === "Luz");
deleteNodesWithUndo(["ver", "libre"]);
check("borrar en grupo: solo la ficha sin reglas, con aviso", find("ver") !== undefined && find("libre") === undefined && useToastStore.getState().toasts.some((t) => t.message.includes("solo las puede borrar el dueño")));
store().removeNode("mia");
check("ni con excepción «editar» se borra una ficha con reglas", find("mia") !== undefined);
store().removeOrphanNodes();
check("«Limpiar sueltas» no toca fichas con reglas", find("ver") !== undefined && find("llenar") !== undefined);
resetWorkspaceWithUndo();
check("«Vaciar lienzo» conserva lo que no es tuyo", store().nodes.length === 4);
actAs("owner");
seed();
store().updateNodePosition("ver", 50, 50);
resetWorkspaceWithUndo();
check("el dueño sí puede todo", store().nodes.length === 0);

// ----------------------------------------------------------------------------
section("4) Fugas: lo restringido no sale de la ficha");
// ----------------------------------------------------------------------------
const SECRET = "sueldos 98765";
const secret = note("secreta", SECRET, rules("restricted", "role", "edit"));
const secretForm: EngineeringNodeData = (() => {
  const f = form("fsecreta", rules("restricted", "role", "edit"));
  if (f.type === "form-sheet-node") f.formSheetData.fields[1] = { ...f.formSheetData.fields[1], value: 4321 };
  return f;
})();
const open = note("abierta", "texto abierto");
const chat = ai("chat");
const openForm = form("fabierta");
const formula: EngineeringNodeData = {
  id: "formula",
  type: "formula-sheet-node",
  title: "Fórmula",
  codeTag: "F",
  position: { x: 0, y: 0 },
  updatedAt: "",
  formulaSheetData: {
    latex: "x",
    expression: "p * 2",
    resultLabel: "R",
    resultUnit: "",
    variables: [{ key: "p", symbolLatex: "p", label: "Peso", aliases: ["peso"], sourceBinding: { nodeId: "fsecreta", fieldKey: "peso" } }],
  },
};
const board = [secret, secretForm, open, chat, openForm, formula];
const cables = [cable("secreta", "chat"), cable("abierta", "secreta"), cable("fsecreta", "formula"), cable("formula", "chat"), cable("secreta", "fabierta"), cable("abierta", "chat")];
const leaks = (value: unknown) => {
  const text = JSON.stringify(value) ?? "";
  return text.includes("98765") || text.includes("4321") || text.includes("8642") || text.includes("secreta");
};
for (const role of ["owner", "editor"] as const) {
  actAs(role);
  store().hydrateWorkspace(wire(board), wire(cables));
  const { nodes, connections } = store();
  check(`${role} · IA de la ficha: sin la restringida ni a través de una fórmula`, !leaks(collectUpstreamContext(nodes, connections, "chat").text) && collectUpstreamContext(nodes, connections, "chat").text.includes("texto abierto"));
  check(`${role} · no hace de puente hacia lo que hay detrás`, collectUpstreamContext([secret, open, chat], [cable("abierta", "secreta"), cable("secreta", "chat")], "chat").entries.length === 0);
  check(`${role} · serializar una restringida no devuelve nada`, serializeNodeForContext(nodes[0], { nodes, connections }) === "" && !leaks(serializeNodeForContext(nodes.find((n) => n.id === "formula")!, { nodes, connections })));
  const oracle = buildOracleCanvasContext(nodes, connections, "secreta", "secreta");
  check(`${role} · Oráculo: ni fichas, ni cables, ni selección`, !leaks(oracle) && oracle.selectedNodeId === null && oracle.linkedNodeId === null);
  check(`${role} · detector de impacto: ni como origen ni como vecina`, buildImpactRequest(nodes, connections, "secreta", "a", "b") === null && !leaks(buildImpactRequest(nodes, connections, "chat", "a", "b")) && !hasDirectNeighbors([secret, openForm], [cable("secreta", "fabierta")], "fabierta"));
  check(`${role} · reporte a @IA`, !leaks(reportCardsFrom(nodes, connections)));
  check(`${role} · nombres de campos para la fórmula con IA`, boardFieldHints([secretForm]).length === 0 && boardFieldHints([openForm]).length > 0);
  check(`${role} · «Llenar desde nodos» no copia sus datos`, !leaks(planForSheet("fabierta")));
  check(`${role} · portafolio público`, !leaks(snapshotFromCanvas("E", nodes, connections)) && snapshotFromCanvas("E", nodes, connections).nodeCount === 4);
  const clip = createClipboard("copy", nodes.map((n) => n.id), nodes, connections, WS);
  check(`${role} · portapapeles: ni la ficha ni sus cables`, clip !== null && clip.cards.length === 4 && !leaks(clip.cards.filter((c) => c.id !== "formula")) && clip.connections.every((c) => !leaks(c)));
  check(`${role} · cortar tampoco la saca`, createClipboard("cut", ["secreta"], nodes, connections, WS) === null);
  useToastStore.setState({ toasts: [] });
  check(`${role} · copiar y cortar avisan`, !copyCards(["secreta"]) && !cutCards(["secreta"]) && find("secreta") !== undefined && useToastStore.getState().toasts.filter((t) => t.message.includes("restringidas no se copian")).length >= 1);
}
check("un portapapeles manipulado se limpia al leerlo", (parseClipboard(JSON.stringify({ mode: "copy", cards: [secret, open], connections: [] }))?.cards.length ?? 0) === 1);
check("lo pegado nace sin permisos heredados", (() => {
  const clip = createClipboard("copy", ["ver"], [note("ver", "x", rules("space", "view"))], [], WS);
  return clip !== null && planPaste({ clipboard: clip, nodes: [], connections: [], workspaceId: WS, newId: (p) => `${p}-1` }).nodes[0].access === undefined;
})());
check("«Llenar con IA» rechaza una ficha restringida", await_(requestAutofill("texto", { updateExisting: [secretForm as never], createNew: [] })));
check("calendario: sin fechas de fichas restringidas", (() => {
  const own = calendar("cal");
  const hidden = calendar("cal2", rules("restricted", "role", "edit"));
  const sources = calendarSources([own, hidden, secretForm, openForm], "cal");
  const titles = extractCalendarEvents(sources, new Date("2026-12-01T12:00:00")).map((e) => e.title).join("|");
  return sources.length === 2 && !titles.includes("fsecreta") && !titles.includes("cal2") && titles.includes("Evento de cal");
})());
check("un calendario restringido sí muestra sus propios eventos", calendarSources([calendar("c", rules("restricted", "role", "view"))], "c").length === 1);
check("withoutRestricted no copia si no hay nada que quitar", (() => {
  const nodes = [open];
  return withoutRestricted(nodes, []).nodes === nodes;
})());

// --- Sala en vivo -------------------------------------------------------------
actAs("owner");
setKnownMemberRoles(WS, [["u-editor", "editor"]], "u-owner");
const sent: { event: string; payload: Record<string, unknown> }[] = [];
store().hydrateWorkspace([secret, note("ver", "protegida", rules("space", "view")), open], []);
const stop = startCanvasSync({
  selfId: "peer",
  getUserId: () => "u-owner",
  getWorkspaceId: () => WS,
  send: (event, payload) => sent.push({ event, payload: wire(payload) as Record<string, unknown> }),
});
store().updateNodePayload("secreta", { canvasMode: "draw" });
store().updateNodePosition("secreta", 5, 5);
store().updateNodePayload("ver", { canvasMode: "draw" });
check("sala: el contenido de una ficha con permisos no se emite", sent.length === 0, sent);
store().updateNodePayload("abierta", { canvasMode: "draw" });
check("sala: una ficha abierta sí viaja completa", sent.length === 1 && sent[0].event === "node:upsert" && "node" in sent[0].payload);
sent.length = 0;
emitCardsSaved(["secreta", "secreta"]);
check("sala: tras guardar viaja solo { id }", sent.length === 1 && sent[0].event === "node:upsert" && sent[0].payload.id === "secreta" && !("node" in sent[0].payload) && !JSON.stringify(sent).includes("98765"), sent);
sent.length = 0;
store().startConnecting("abierta");
store().completeConnection("secreta", undefined, "etiqueta secreta");
store().removeConnection(store().connections[0].id);
check("sala: un cable con una restringida no se emite", sent.length === 0, sent);
useImpactStore.getState().upsertAlert({ id: "al", targetNodeId: "secreta", sourceNodeId: "abierta", severity: "warning", summary: "98765", notifyWho: null, suggestedAction: "", sourceTitle: "", targetTitle: "", createdAt: 1 });
check("sala: una alerta sobre una restringida no se emite", sent.length === 0, sent);
deleteNodesWithUndo(["secreta"]);
check("sala: el borrado se avisa al confirmarlo la nube", sent.length === 0, sent);
stop();
const before = find("ver");
applyRemoteNodeUpsert({ senderId: "p", senderUserId: "u-editor", workspaceId: WS, node: note("ver", "pisada") });
check("sala: lo recibido nunca pisa una ficha con permisos", find("ver") === before);
applyRemoteNodeDelete({ senderId: "p", senderUserId: "u-editor", workspaceId: WS, id: "ver" });
check("sala: ni la borra", find("ver") === before);
applyRemoteNodeUpsert({ senderId: "p", senderUserId: "u-editor", workspaceId: WS, id: "otra" });
check("sala: un aviso { id } no inventa fichas", find("otra") === undefined);
check("los permisos no se importan de un archivo ni de la sala", parseImportedNode(wire({ ...open, access: rules("restricted", "owner") }))?.access === undefined);

// ----------------------------------------------------------------------------
section("5) Guardado en la nube");
// ----------------------------------------------------------------------------
check("los permisos no se cuelan en la fila que se guarda", !JSON.stringify(nodeToRow(secret, 0, WS, "u")).includes("restricted"));
const row: NodeRow = { ...wire(nodeToRow(secret, 3, WS, "u")), visibility: "restricted", access_mode: "role" };
check("y se leen de sus columnas", rowToNode(row, "view")?.access?.grant === "view" && rowToNode({ ...row, visibility: "space" })?.access === undefined);
const orders = (ids: string[], known: Record<string, number>) => [...assignSortOrders(ids, new Map(Object.entries(known)))].map(([id, n]) => `${id}${n}`).join();
check("orden: quien no ve una ficha no reescribe las demás", orders(["c", "a"], { a: 0, b: 1, c: 2 }) === "a0,c2");
check("orden: una ficha nueva va arriba", orders(["n", "c", "a"], { a: 0, c: 2 }) === "a0,c2,n3");
check("orden: una recuperada al final va debajo", orders(["c", "a", "z"], { a: 0, c: 2 }) === "z-1,a0,c2");
check("orden: los empates se deshacen", orders(["b", "a"], { a: 1, b: 1 }) === "a1,b2");
check("orden: lienzo nuevo", orders(["b", "a"], {}) === "a0,b1");
const cloud = fs.readFileSync("src/hooks/useCloudSync.ts", "utf8").replace(/\r\n/g, "\n");
check("el lote solo lleva fichas editables", /else if \(canEditCard\(node, role\)\) \{\s*changedNodes\.push\(row\);/.test(cloud));
check("«Solo llenar» guarda por RPC, nunca por la tabla", cloud.includes('supabase.rpc("fill_card_values", { ws, node: row.id, vals: values })'));
check("nunca borra de la nube una ficha con permisos ajena", /notMine = missingIds\.filter\(\(id\) => role !== "owner" && hasRules\(accessById\.get\(id\)\)\)/.test(cloud) && /removedNodeIds = missingIds\.filter\(\(id\) => !notMine\.includes\(id\)\)/.test(cloud));
check("deshacer un borrado recrea la ficha con sus permisos", /recreated\.push\(\{ \.\.\.row, visibility: node\.access\.visibility, access_mode: node\.access\.mode \}\)/.test(cloud));
check("un permiso retirado a mitad no bloquea el guardado", /"42501" && !accessRetried/.test(cloud));
check("la base sin §24 sigue cargando", /isMissingCardAccess\(first\.error\) \? await query\(NODE_COLUMNS\) : first/.test(cloud));
check("releer fichas nunca escribe en la nube", (() => {
  const body = cloud.slice(cloud.indexOf("const refreshCards ="), cloud.indexOf("const refreshCardAccess ="));
  return body.length > 500 && !/\.(upsert|insert|update|delete)\(/.test(body.replace(/wanted\.delete|merged/g, ""));
})());
check("solo el dueño ve «Permisos»", /role === "owner" && inCloud && targets\.length === 1/.test(fs.readFileSync("src/components/shared/CardActionsMenu.tsx", "utf8")));

// ----------------------------------------------------------------------------
section("6) SQL §24 y pruebas de RLS");
// ----------------------------------------------------------------------------
const code24 = section24.replace(/--.*/g, "");
const definers = [...code24.matchAll(/create or replace function (\w+)\.(\w+)\([^)]*\)[\s\S]*?as \$\$/g)].filter((m) => m[0].includes("security definer"));
check("las funciones nuevas con privilegios viven en private", definers.filter((m) => m[1] === "public").map((m) => m[2]).sort().join() === "can_read_workspace_file,get_public_workspace", definers.map((m) => m[2]));
check("todas fijan search_path", [...code24.matchAll(/create or replace function [\s\S]*?as \$\$/g)].every((m) => /set search_path = /.test(m[0])));
check("el navegador no escribe card_grants", /revoke all on public\.card_grants from anon, authenticated;\s*grant select on public\.card_grants to authenticated;/.test(code24) && !/create policy "card_grants_(insert|update|delete)/.test(code24));
check("un permiso exige ser miembro y se va con la persona", /references public\.workspace_members \(workspace_id, user_id\) on delete cascade/.test(code24));
check("leer nodos exige nivel ≥ 1 y cambiarlos ≥ 4", /nodes_select_member[\s\S]{0,200}card_rank\(workspace_id, id, visibility, access_mode\) >= 1/.test(code24) && /nodes_update_member[\s\S]{0,200}card_rank\(workspace_id, id, visibility, access_mode\) >= 4/.test(code24));
check("Vista Invitado: solo fichas y cables abiertos", /n\.workspace_id = w\.id and n\.visibility = 'space'/.test(code24) && /a\.visibility = 'space'/.test(code24) && /b\.visibility = 'space'/.test(code24));
check("anon no ejecuta nada nuevo", [...code24.matchAll(/grant execute on function [\w.]+\([^)]*\) to ([^;]+);/g)].every((m) => !m[1].includes("anon") || m[0].includes("get_public_workspace")));
check("§3 ya admite los 10 tipos: el archivo completo se puede reejecutar", (schema.match(/'budget-sheet-node', 'calendar-node'/g) ?? []).length === 3);
const tests = fs.readFileSync("supabase/tests/rls_cards.sql", "utf8").replace(/\r\n/g, "\n");
check("rls_cards.sql: transacción con ROLLBACK y roles simulados", /^begin;/m.test(tests) && /^rollback;/m.test(tests) && tests.includes("set_config('role', 'authenticated', true)") && tests.includes("request.jwt.claims"));
check("rls_cards.sql: cubre los 5 modos, la Vista Invitado, el bucket y el llenado", ["'restricted'", "'comment'", "'view'", "'owner'", "'fill'", "get_public_workspace", "can_read_workspace_file", "fill_card_values"].every((t) => tests.includes(t)));

console.log(`\n${passed} correctas · ${failed} fallidas\n`);
if (failed > 0) process.exit(1);

/** `true` si la promesa falla con el mensaje de ficha restringida (resuelta en el siguiente turno). */
function await_(promise: Promise<unknown>): boolean {
  promise.then(
    () => {
      console.log("  ✗ «Llenar con IA» aceptó una ficha restringida");
      process.exit(1);
    },
    (error: Error) => {
      if (!error.message.includes("restringidas")) {
        console.log(`  ✗ «Llenar con IA»: ${error.message}`);
        process.exit(1);
      }
    }
  );
  return true;
}
