// ============================================================================
// ANDROS — VERIFICACIÓN DEL LLENADO ESTRICTO CON IA
// Ejecuta: npm run verify:autofill
//   1. Existentes y nuevas por separado (petición y respuesta).
//   2. Campos vacíos aparte de los que ya tienen dato.
//   3. Todo lo inferido, «Sugerido»; lo inventado, fuera.
//   4. Vista previa, permisos por ficha y un solo «Deshacer».
//   5. «Llenar desde nodos»: lo deducido también se marca.
// ============================================================================

import fs from "node:fs";
import {
  allowsPlausibleValues,
  autofillActionLabel,
  isPlaceholderText,
  numbersInText,
  sanitizeAutofillResult,
  type AutofillRequest,
} from "@/lib/forms/autofill";
import {
  applyAutofillProposal,
  autofillLevel,
  buildAutofillPayload,
  buildProposal,
  defaultAccepted,
  type AutofillTargets,
} from "@/lib/forms/autofillClient";
import { applyNodeFill, planForSheet } from "@/lib/forms/nodeFillActions";
import { defaultPicks, splitFillPlan } from "@/lib/forms/nodeFill";
import { updateFormField } from "@/lib/forms/formActions";
import { formFieldLine, isSuggestedField, sanitizeFormField } from "@/lib/forms/formSchema";
import { revertPayload } from "@/lib/canvas/cardRevert";
import { fillOnlyPatch } from "@/lib/access/cardAccess";
import type { WorkspaceRole } from "@/lib/access/permissions";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { useWorkspaceManagerStore } from "@/store/useWorkspaceManagerStore";
import { useCloudStore } from "@/store/useCloudStore";
import { useToastStore } from "@/store/useToastStore";
import type { CardAccess, FormField, FormSheetEngineeringNode } from "@/types/workspace";
import type { FormTemplate } from "@/types/forms";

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

const WS = "ws-autofill";
function actAs(role: WorkspaceRole): void {
  useCloudStore.getState().setWorkspaceId(WS);
  useWorkspaceManagerStore.getState().setSharedWorkspaces(
    role === "owner" ? [] : [{ id: WS, name: "E", folder: "", createdAt: "", updatedAt: "", ownerId: "u", ownerName: "D", role }]
  );
}

const sheet = (id: string, access?: CardAccess): FormSheetEngineeringNode => ({
  id,
  type: "form-sheet-node",
  title: `Ficha ${id}`,
  codeTag: "FICHA",
  position: { x: 0, y: 0 },
  updatedAt: "",
  ...(access ? { access } : {}),
  formSheetData: {
    templateId: "custom",
    category: "Obra",
    attachments: [],
    fields: [
      { id: "a1", fieldKey: "estado", label: "Estado", type: "select", options: ["Pendiente", "En curso", "Listo"], value: "" },
      { id: "a2", fieldKey: "responsable", label: "Responsable", type: "text", value: "Ana" },
      { id: "a3", fieldKey: "entrega", label: "Fecha de entrega", type: "date", value: "" },
      { id: "a4", fieldKey: "presupuesto", label: "Presupuesto", type: "number", unit: "MXN", value: null },
      { id: "a5", fieldKey: "notas", label: "Observaciones", type: "textarea", value: "" },
      { id: "a6", fieldKey: "foto", label: "Foto", type: "photo", value: null, photos: [] },
    ],
  },
});
const template: FormTemplate = {
  id: "tpl-pedido",
  title: "Pedido",
  category: "Compras",
  updatedAt: 0,
  fields: [
    { id: "d1", fieldKey: "material", label: "Material", type: "text" },
    { id: "d2", fieldKey: "cantidad", label: "Cantidad", type: "number" },
  ],
};
const fieldOf = (id: string, key: string): FormField | undefined => {
  const node = store().nodes.find((n) => n.id === id);
  return node?.type === "form-sheet-node" ? node.formSheetData.fields.find((f) => f.fieldKey === key) : undefined;
};
const lastToast = () => useToastStore.getState().toasts.at(-1);
const undo = () => lastToast()?.action?.onAction();
const load = (...nodes: FormSheetEngineeringNode[]) => store().hydrateWorkspace(JSON.parse(JSON.stringify(nodes)), []);
const node = (id: string) => store().nodes.find((n) => n.id === id) as FormSheetEngineeringNode;

// ----------------------------------------------------------------------------
section("1) Existentes y nuevas, por separado");
// ----------------------------------------------------------------------------
actAs("owner");
load(sheet("A"), sheet("B"));
const onlyA: AutofillTargets = { updateExisting: [node("A")], createNew: [] };
const payload = buildAutofillPayload({ updateExisting: [node("A")], createNew: [template] });
check("la petición separa por nodeId y por templateId", payload.updateExisting[0].nodeId === "A" && payload.createNew[0].templateId === "tpl-pedido" && payload.updateExisting[0].ref === "C1" && payload.createNew[0].ref === "F1");
check("lo ya escrito viaja como `current`; lo vacío y las fotos, no", payload.updateExisting[0].fields.find((f) => f.key === "responsable")?.current === "Ana" && !("current" in (payload.updateExisting[0].fields.find((f) => f.key === "presupuesto") ?? {})) && !payload.updateExisting[0].fields.some((f) => f.key === "foto") && payload.createNew[0].fields.every((f) => f.current === undefined));
const text = "Revisar la obra, presupuesto 45,000 y entregar el 15 de diciembre de 2026. Está en curso.";
const request: AutofillRequest = { ...buildAutofillPayload(onlyA), createNew: [] };
const hostile = sanitizeAutofillResult(
  {
    updateExisting: [
      { ref: "C1", nodeId: "B", group: "Obra norte", values: { presupuesto: { value: 45000, origin: "text" } } },
      { ref: "C1", values: { notas: "copia" } },
      { ref: "C9", nodeId: "B", values: { notas: "x" } },
    ],
    createNew: [{ ref: "F1", templateId: "tpl-pedido", values: { material: "Cemento" } }],
  },
  request,
  text
);
check("el modelo no elige otra ficha, no repite y no crea de más", hostile.updateExisting.length === 1 && hostile.updateExisting[0].nodeId === "A" && hostile.createNew.length === 0 && !("notas" in hostile.updateExisting[0].newValues), hostile);
check("toda ficha pedida vuelve aunque el modelo la omita", sanitizeAutofillResult(null, request, text).updateExisting.length === 1);
check("el botón dice qué se prepara", autofillActionLabel(2, 1) === "Preparar 2 existentes y 1 nueva" && autofillActionLabel(1, 0) === "Preparar 1 existente");

// ----------------------------------------------------------------------------
section("2) Campos vacíos y campos con dato");
// ----------------------------------------------------------------------------
const parse = (values: Record<string, unknown>, source = text, options: { suggestMissing?: boolean } = {}) =>
  sanitizeAutofillResult({ updateExisting: [{ ref: "C1", values }] }, request, source, options).updateExisting[0];
check("un campo con dato solo se propone si la información lo dice", "responsable" in parse({ responsable: { value: "Luis Mora", origin: "text" } }, "Ahora la responsable es Luis Mora").existingValues);
check("nunca se propone cambiarlo por algo inferido", Object.keys(parse({ responsable: { value: "Carlos", origin: "inferred" } }).existingValues).length === 0 && Object.keys(parse({ responsable: "Carlos" }).existingValues).length === 0);
check("ni aunque el modelo jure que está en el texto", !("responsable" in parse({ responsable: { value: "Carlos Méndez", origin: "text" } }).existingValues));
check("repetir lo que ya hay no es un cambio", Object.keys(parse({ responsable: { value: "ANA", origin: "text" } }, "Ana sigue").existingValues).length === 0);
check("los vacíos van en su lista", JSON.stringify(Object.keys(parse({ presupuesto: 45000, responsable: "Ana" }).newValues)) === '["presupuesto"]');

// ----------------------------------------------------------------------------
section("3) Inferido = «Sugerido»; inventado = fuera");
// ----------------------------------------------------------------------------
const v = (values: Record<string, unknown>, source = text, options: { suggestMissing?: boolean } = {}) => parse(values, source, options).newValues;
check("dato literal: ni sugerido ni por revisar", JSON.stringify(v({ presupuesto: { value: 45000, origin: "text" } }).presupuesto) === '{"value":45000,"suggested":false,"needsReview":false}');
check("fecha escrita: literal", v({ entrega: { value: "2026-12-15", origin: "text" } }).entrega?.suggested === false);
check("fecha calculada: sugerida", v({ entrega: { value: "2026-12-22", origin: "text" } }).entrega?.suggested === true);
check("el año solo no ancla una fecha", v({ entrega: "2026-03-09" }).entrega?.suggested === true);
check("otro año que el del texto: sugerida", v({ entrega: "2027-12-15" }).entrega?.suggested === true);
check("opción que el texto dice: literal; equivalente: sugerida", v({ estado: "En curso" }).estado?.suggested === false && v({ estado: "Listo" }).estado?.suggested === true);
check("el modelo lo declara inferido: sugerido aunque aparezca", v({ presupuesto: { value: 45000, origin: "inferred" } }).presupuesto?.suggested === true);
check("una cifra inventada dentro de un texto lo vuelve sugerido", v({ notas: "Revisar la obra con 3 cuadrillas" }).notas?.suggested === true && v({ notas: "Revisar la obra" }).notas?.suggested === false);
check("ambiguo pero escrito: «Revisar», no «Sugerido»", JSON.stringify(v({ presupuesto: { value: 45000, origin: "text", needsReview: true } }).presupuesto) === '{"value":45000,"suggested":false,"needsReview":true}');
check("«plausible» sin pedirlo: fuera", !("notas" in v({ notas: { value: "Verificar cimentación", origin: "plausible" } })));
check("«plausible» pedido: entra como sugerido", v({ notas: { value: "Verificar cimentación", origin: "plausible" } }, text, { suggestMissing: true }).notas?.suggested === true);
const clinic: AutofillRequest = { updateExisting: [{ ...request.updateExisting[0], category: "Salud" }], createNew: [] };
check("en fichas de salud nunca se propone lo que no está", !("presupuesto" in sanitizeAutofillResult({ updateExisting: [{ ref: "C1", values: { presupuesto: { value: 120, origin: "plausible" } } }] }, clinic, text, { suggestMissing: true }).updateExisting[0].newValues) && !allowsPlausibleValues("Clínica dental") && allowsPlausibleValues("Obra"));
check("rellenos genéricos fuera", !("notas" in v({ notas: "N/A" })) && isPlaceholderText("No especificado.") && isPlaceholderText("[completar]") && !isPlaceholderText("Pendiente de la losa"));
check("tipos imposibles fuera", !("presupuesto" in v({ presupuesto: "muchos" })) && !("estado" in v({ estado: "Urgente" })) && !("entrega" in v({ entrega: "31/02/2026" })) && !("foto" in v({ foto: "x" })));
check("claves heredadas no cuentan", Object.keys(v({ constructor: "x", toString: "y" })).length === 0);
check("miles, decimales y negativos", numbersInText("45,000 y 37,5 a -5 de 120/80").includes(45000) && numbersInText("37,5").includes(37.5) && numbersInText("a -5").includes(-5) && !numbersInText("120-80").includes(-80));

// ----------------------------------------------------------------------------
section("4) Vista previa, permisos y «Deshacer»");
// ----------------------------------------------------------------------------
const reply = (nodeId: string) =>
  sanitizeAutofillResult(
    {
      updateExisting: [
        { ref: "C1", group: "Obra norte", values: {
          presupuesto: { value: 45000, origin: "text" },
          entrega: { value: "2026-12-22", origin: "inferred" },
          responsable: { value: "Luis Mora", origin: "text" },
        } },
      ],
    },
    { updateExisting: [{ ...request.updateExisting[0], nodeId }], createNew: [] },
    `${text} Responsable: Luis Mora`
  );
load(sheet("A"), sheet("B"));
const beforeA = JSON.stringify(node("A").formSheetData);
const proposal = buildProposal(reply("A"), { updateExisting: [node("A")], createNew: [] });
check("proponer no toca el lienzo", JSON.stringify(node("A").formSheetData) === beforeA);
const accepted = defaultAccepted(proposal);
check("de entrada: vacíos sí, con dato no", accepted.size === 2 && proposal.sheets[0].changes.filter((c) => c.kind === "existing").every((c) => !accepted.has(c.id) && c.from === "Ana" && c.to === "Luis Mora"));
const out = applyAutofillProposal(proposal, accepted);
check("aplica solo lo aceptado", out.filledFields === 2 && out.suggestedFields === 1 && fieldOf("A", "presupuesto")?.value === 45000 && fieldOf("A", "responsable")?.value === "Ana");
check("lo sugerido queda marcado en la ficha y para la IA", isSuggestedField(fieldOf("A", "entrega")!) && formFieldLine(fieldOf("A", "entrega")!).endsWith("[sugerido]") && !fieldOf("A", "presupuesto")?.needsReview);
check("la ficha no elegida sigue igual", JSON.stringify(node("B").formSheetData) === beforeA);
updateFormField("A", "a5", { value: "lo escribió otra persona" });
undo();
check("un «Deshacer» devuelve todo y respeta lo posterior", fieldOf("A", "presupuesto")?.value === null && fieldOf("A", "entrega")?.value === "" && !fieldOf("A", "entrega")?.needsReview && fieldOf("A", "notas")?.value === "lo escribió otra persona" && node("A").formSheetData.aiFilled === undefined);

load(sheet("A"));
const stale = buildProposal(reply("A"), { updateExisting: [node("A")], createNew: [] });
updateFormField("A", "a4", { value: 10 });
const staleOut = applyAutofillProposal(stale, defaultAccepted(stale));
check("si alguien llenó el campo mientras tanto, se respeta", fieldOf("A", "presupuesto")?.value === 10 && staleOut.conflicts === 1);

load(sheet("A"));
const all = buildProposal(reply("A"), { updateExisting: [node("A")], createNew: [] });
applyAutofillProposal(all, new Set(all.sheets[0].changes.map((c) => c.id)));
check("un campo con dato cambia solo si se marcó", fieldOf("A", "responsable")?.value === "Luis Mora");
updateFormField("A", "a3", { value: "2026-12-23", needsReview: undefined });
check("escribir en el campo quita «Sugerido»", !isSuggestedField(fieldOf("A", "entrega")!) && fieldOf("A", "entrega")?.suggested === undefined);

load();
const created = sanitizeAutofillResult({ createNew: [{ ref: "F1", group: "Pedido 7", values: { material: "Cemento", cantidad: 40 } }, { ref: "F1", values: {} }] }, { updateExisting: [], createNew: buildAutofillPayload({ updateExisting: [], createNew: [template] }).createNew }, "Pedir cemento");
const newProposal = buildProposal(created, { updateExisting: [], createNew: [template] });
check("una plantilla, una ficha", applyAutofillProposal(newProposal, defaultAccepted(newProposal)).created === 1 && store().nodes.length === 1);
check("en la nueva, lo no escrito también es «Sugerido»", isSuggestedField(fieldOf(store().nodes[0].id, "cantidad")!) && !isSuggestedField(fieldOf(store().nodes[0].id, "material")!));
undo();
check("deshacer quita la ficha creada", store().nodes.length === 0);
check("una plantilla no pedida no crea nada", buildProposal(created, { updateExisting: [], createNew: [{ ...template, id: "otra" }] }).sheets.length === 0);

const rules = (mode: CardAccess["mode"], visibility: CardAccess["visibility"] = "space", grant: CardAccess["grant"] = null): CardAccess => ({ visibility, mode, grant });
actAs("editor");
load(sheet("ver", rules("view")), sheet("llenar", rules("fill")), sheet("sec", rules("role", "restricted", "edit")), sheet("libre"));
check("nivel por ficha: ver, llenar, restringida y libre", ["ver", "llenar", "sec", "libre"].map((id) => autofillLevel(node(id))).join() === "none,fill,none,edit");
const fillProposal = buildProposal(reply("llenar"), { updateExisting: [node("llenar")], createNew: [] });
const fillSheet = fillProposal.sheets[0];
check("«Solo llenar»: los sugeridos quedan fuera y se dice cuántos", fillSheet.target === "existing" && fillSheet.withheld === 1 && fillSheet.changes.every((c) => !c.value.suggested), fillSheet);
applyAutofillProposal(fillProposal, defaultAccepted(fillProposal));
check("«Solo llenar»: entran los literales y nada más", fieldOf("llenar", "presupuesto")?.value === 45000 && node("llenar").formSheetData.aiFilled === undefined && node("llenar").formSheetData.batchLabel === undefined);
check("«Solo ver»: ni se propone", buildProposal(reply("ver"), { updateExisting: [node("ver")], createNew: [] }).sheets.length === 0);
const race = buildProposal(reply("libre"), { updateExisting: [node("libre")], createNew: [] });
useWorkspaceStore.setState((s) => ({ nodes: s.nodes.map((n) => (n.id === "libre" ? { ...n, access: rules("view") } : n)) }));
check("permiso retirado con la vista previa abierta: no aplica", applyAutofillProposal(race, defaultAccepted(race)).updated === 0 && fieldOf("libre", "presupuesto")?.value === null);
actAs("viewer");
check("«Solo lectura»: nada", autofillLevel(node("llenar")) === "none");
check("la RPC de llenado tampoco lleva la marca", !JSON.stringify(fillOnlyPatch(sheet("x"), { fields: sheet("x").formSheetData.fields.map((f) => ({ ...f, value: "z", suggested: true, needsReview: true })) })).includes('"suggested":true'));
check("al cargar, «Sugerido» sin «por revisar» no cuenta", sanitizeFormField({ id: "a", label: "A", type: "text", value: "x", suggested: true })?.suggested === undefined && sanitizeFormField({ id: "a", label: "A", type: "text", value: "x", suggested: true, needsReview: true })?.suggested === true);

// ----------------------------------------------------------------------------
section("5) Llenar desde nodos");
// ----------------------------------------------------------------------------
actAs("owner");
const target = sheet("T");
target.formSheetData.fields = [
  { id: "r", fieldKey: "responsable", label: "Responsable", type: "text", value: "" },
  { id: "p", fieldKey: "proyecto", label: "Proyecto", type: "text", value: "Viejo" },
];
const area = {
  id: "area", type: "sketch-note-node" as const, title: "Área: Obra", codeTag: "N", position: { x: 0, y: 0 }, updatedAt: "",
  sketchNoteData: { richTextHtml: "", strokes: [], canvasMode: "text" as const, canvasSize: { width: 1, height: 1 }, checklistItems: [],
    textBlocks: [{ id: "1", type: "heading" as const, text: "Personas" }, { id: "2", type: "bullet" as const, text: "Ana" }, { id: "3", type: "bullet" as const, text: "Luis" }, { id: "4", type: "paragraph" as const, text: "Proyecto: Torre" }] },
};
const cable = { id: "c", fromNodeId: "area", toNodeId: "T", fromPort: "right" as const, toPort: "left" as const };
store().hydrateWorkspace([JSON.parse(JSON.stringify(target)), area], [cable]);
const plan = planForSheet("T")!;
const groups = splitFillPlan(plan);
check("vacíos y con dato, por separado", groups.empty.map((s) => s.fieldId).join() === "r" && groups.existing.map((s) => s.fieldId).join() === "p", plan.suggestions);
check("la primera persona de una lista es una deducción; lo escrito, no", groups.empty[0].inferred && !groups.existing[0].inferred);
applyNodeFill("T", defaultPicks(plan));
check("lo deducido queda «Sugerido»; lo que tenía dato, intacto", isSuggestedField(fieldOf("T", "responsable")!) && fieldOf("T", "proyecto")?.value === "Viejo");
undo();
check("y se deshace", fieldOf("T", "responsable")?.value === "" && !isSuggestedField(fieldOf("T", "responsable")!));
actAs("editor");
store().hydrateWorkspace([{ ...JSON.parse(JSON.stringify(target)), access: rules("fill") }, area], [cable]);
check("con «Solo llenar», lo deducido no se copia", applyNodeFill("T", defaultPicks(planForSheet("T")!)) === 0 && fieldOf("T", "responsable")?.value === "");
store().hydrateWorkspace([{ ...JSON.parse(JSON.stringify(target)), access: rules("view") }, area], [cable]);
check("con «Solo ver», nada", applyNodeFill("T", defaultPicks(planForSheet("T")!)) === 0);

const cells = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, raw]) => [k, { raw, computed: raw }]));
const back = revertPayload({ gridCells: cells({ A1: "x" }), rows: 8 }, { gridCells: cells({ A1: "y", B1: "2" }), rows: 12 }, { gridCells: cells({ A1: "y", B1: "9", A11: "otra" }), rows: 12 });
check("deshacer una hoja: celda a celda y sin esconder filas ajenas", JSON.stringify(Object.keys(back.patch.gridCells as object).sort()) === '["A1","A11","B1"]' && (back.patch.gridCells as Record<string, { raw: string }>).A1.raw === "x" && (back.patch.gridCells as Record<string, { raw: string }>).B1.raw === "9" && back.patch.rows === 11 && back.kept === 1, back);

const route = fs.readFileSync("src/app/api/oracle/autofill/route.ts", "utf8");
check("la ruta valida contra lo pedido y no escribe en la base", /sanitizeAutofillResult\(json, requested,/.test(route) && !/\.(from|rpc)\(/.test(route.replace(/Array\.from/g, "")));
check("la cuota se consulta antes y se gasta después", route.indexOf("quotaAllows(quota)") < route.indexOf("callGeminiHedged(apiKey") && route.indexOf("callGeminiHedged(apiKey") < route.indexOf("quotaConsume(quota)"));

console.log(`\n${passed} correctas · ${failed} fallidas\n`);
if (failed > 0) process.exit(1);
