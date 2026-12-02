// ============================================================================
// ANDROS — VERIFICACIÓN RÁPIDA DE LAS FICHAS DE FÓRMULA (sin dependencias)
// Ejecuta: npm run verify:formulas
// Comprueba el evaluador seguro (operadores, funciones, casos borde, intentos
// de inyección) y el filtro de datos: al cambiar `peso_kg` en una ficha
// conectada, la fórmula se recalcula; enlaces explícitos, auto-emparejado,
// valor manual, hojas de cálculo, cadenas de fórmulas y ciclos.
// ============================================================================

import { compileFormula, evaluateFormula, formatFormulaResult } from "@/lib/math/formulaEval";
import { resolveFormula, serializeFormulaSheet, type FormulaGraph } from "@/lib/math/formulaBinding";
import { FORMULA_PRESETS, sanitizeFormulaDraft, sanitizeFormulaSheet } from "@/lib/math/formulaSchema";
import fs from "node:fs";
import { computeSheet, removeSheetRow, sheetNumericValues, shiftFormulaRow } from "@/lib/canvas/sheet";
import {
  EMPTY_BUDGET_VIEW,
  budgetTable,
  budgetTotals,
  createBudgetPayload,
  deleteBudgetRow,
  dropLastColumn,
  filterOptions,
  formatBudgetNumber,
  isRowEmpty,
  sanitizeBudgetSheet,
  serializeBudget,
  setBudgetCell,
  visibleRows,
} from "@/lib/budget/budgetSheet";
import { buildPlanDocument } from "@/lib/plan/planDocument";
import { NODE_ARCHETYPES } from "@/lib/canvas/nodePayload";
import { quickAddOptionsFor } from "@/lib/canvas/quickAdd";
import type {
  CalcLatexEngineeringNode,
  EngineeringNodeData,
  FormSheetEngineeringNode,
  FormulaSheetEngineeringNode,
  FormulaSheetPayload,
  NodeConnection,
} from "@/types/workspace";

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

const near = (a: number | undefined, b: number, eps = 1e-9) => typeof a === "number" && Math.abs(a - b) <= eps;
const valueOf = (expr: string, scope: Record<string, number | null> = {}) => {
  const r = evaluateFormula(expr, scope);
  return r.ok ? r.value : undefined;
};

// ----------------------------------------------------------------------------
console.log("\n1) Evaluador seguro");
check("precedencia 2 + 3 * 4 = 14", valueOf("2 + 3 * 4") === 14);
check("paréntesis (2 + 3) * 4 = 20", valueOf("(2 + 3) * 4") === 20);
check("potencia asociativa a la derecha 2^3^2 = 512", valueOf("2^3^2") === 512);
check("menos unario -2^2 = -4", valueOf("-2^2") === -4);
check("operadores tipográficos 6 × 2 ÷ 4 − 1 = 2", valueOf("6 × 2 ÷ 4 − 1") === 2);
check("sqrt, abs, round, min, max", valueOf("sqrt(16) + abs(-2) + round(2.456, 2) + min(3, 1, 2) + max(1, 9)") === 4 + 2 + 2.46 + 1 + 9);
check("log (base 10), ln, exp", near(valueOf("log(1000) + ln(exp(2))"), 5));
check("sin, cos, tan y pi", near(valueOf("sin(pi / 2) + cos(0) + tan(0)"), 2));
check("pi() y π", near(valueOf("pi() + π"), 2 * Math.PI));
check("IMC m / h^2 con m=82, h=1.75", near(valueOf("m / h^2", { m: 82, h: 1.75 }), 82 / 1.75 ** 2));

const div = evaluateFormula("a / b", { a: 1, b: 0 });
check("división entre cero → error claro, sin lanzar", !div.ok && div.code === "division-by-zero", div);
const miss = evaluateFormula("m / h^2", { m: 70 });
check("variable faltante → «Faltan datos: h»", !miss.ok && miss.code === "missing" && miss.missing?.join() === "h", miss);
const nan = evaluateFormula("sqrt(x)", { x: -4 });
check("raíz de negativo → error de dominio (no NaN)", !nan.ok && nan.code === "domain", nan);
const nanIn = evaluateFormula("x + 1", { x: Number.NaN });
check("NaN en una variable cuenta como dato faltante", !nanIn.ok && nanIn.code === "missing", nanIn);
const overflow = evaluateFormula("10^400", {});
check("desbordamiento → error claro", !overflow.ok && (overflow.code === "overflow" || overflow.code === "syntax"), overflow);

const injections = [
  "constructor.constructor('return process')()",
  "process.exit(1)",
  "this",
  "globalThis.alert(1)",
  "__proto__",
  "toString()",
  "a; b",
  "`x`",
  "require('fs')",
  "eval('1')",
  "Function('return 1')()",
  "[1,2].map(x => x)",
  "a = 2",
  "1 +",
  "((((1)))",
  "(".repeat(200) + "1" + ")".repeat(200),
  "x".repeat(500),
];
for (const attempt of injections) {
  const r = evaluateFormula(attempt, { a: 1, b: 2, x: 3 });
  check(`inyección/malformada rechazada: ${attempt.slice(0, 40)}`, !r.ok, r);
}
check("variables con nombre de propiedad del prototipo no se resuelven", !evaluateFormula("toString", {}).ok);
check("compileFormula lista identificadores en orden", (() => {
  const c = compileFormula("P / N + P");
  return c.ok && c.identifiers.join() === "P,N";
})());
check("formatFormulaResult redondea y agrupa miles", formatFormulaResult(12345.678, 2) === "12 345.68", formatFormulaResult(12345.678, 2));

// ----------------------------------------------------------------------------
console.log("\n2) Filtro de datos y reactividad (0 ms, sin IA)");

const imc = FORMULA_PRESETS.find((p) => p.id === "imc")!;
const formula = (id: string, data: FormulaSheetPayload, title = "IMC"): FormulaSheetEngineeringNode => ({
  id,
  type: "formula-sheet-node",
  title,
  codeTag: "FÓRMULA",
  position: { x: 0, y: 0 },
  updatedAt: "",
  formulaSheetData: structuredClone(data),
});
const historial = (peso: number | null, estatura: number | null = null): FormSheetEngineeringNode => ({
  id: "hc",
  type: "form-sheet-node",
  title: "Historial Clínico",
  codeTag: "FICHA",
  position: { x: 0, y: 0 },
  updatedAt: "",
  formSheetData: {
    templateId: "tpl-historial-clinico",
    category: "Salud",
    attachments: [],
    fields: [
      { id: "f1", fieldKey: "paciente", label: "Paciente", type: "text", value: "Ejemplo" },
      { id: "f2", fieldKey: "peso_kg", label: "Peso", type: "number", value: peso, unit: "kg" },
      { id: "f3", fieldKey: "estatura_m", label: "Estatura", type: "number", value: estatura, unit: "m" },
      { id: "f4", fieldKey: "edad", label: "Edad", type: "number", value: 34, unit: "años" },
    ],
  },
});
const edge = (from: string, to: string, id = `${from}-${to}`): NodeConnection => ({
  id,
  fromNodeId: from,
  toNodeId: to,
  fromPort: "right",
  toPort: "left",
});
const graphOf = (nodes: EngineeringNodeData[], connections: NodeConnection[]): FormulaGraph => ({ nodes, connections });

const f = formula("fx", imc.data);
let g = graphOf([historial(70, 1.75), f], [edge("hc", "fx")]);
let r = resolveFormula(f, g);
check("auto-empareja peso_kg → m y estatura_m → h", r.variables.every((v) => v.origin === "auto"), r.variables.map((v) => [v.variable.key, v.origin, v.source?.fieldKey]));
check("IMC con 70 kg / 1.75 m = 22.9", r.resultText === "22.9", r.resultText);

// La persona edita la ficha conectada: 70 → 82 kg. Mismo nodo de fórmula, solo cambia el lienzo.
g = graphOf([historial(82, 1.75), f], [edge("hc", "fx")]);
r = resolveFormula(f, g);
check("al cambiar peso_kg 70 → 82 la fórmula se recalcula (26.8)", r.resultText === "26.8", r.resultText);
check("sustitución numérica en LaTeX", r.substitutionLatex === "\\frac{82}{{1.75}^{2}}", r.substitutionLatex);

g = graphOf([historial(82, null), f], [edge("hc", "fx")]);
r = resolveFormula(f, g);
check("campo conectado vacío → «Faltan datos: Estatura (m)»", r.message === "Faltan datos: Estatura (m)", r.message);

const withManual = formula("fx", {
  ...imc.data,
  variables: imc.data.variables.map((v) => (v.key === "h" ? { ...v, manualValue: 1.8 } : v)),
});
r = resolveFormula(withManual, graphOf([historial(81, null), withManual], [edge("hc", "fx")]));
check("si la ficha no trae el dato se usa el valor manual (81 / 1.8² = 25)", r.resultText === "25", r.resultText);

const explicit = formula("fx", {
  ...imc.data,
  variables: imc.data.variables.map((v) => (v.key === "m" ? { ...v, sourceBinding: { nodeId: "hc", fieldKey: "edad" } } : v)),
});
r = resolveFormula(explicit, graphOf([historial(82, 2), explicit], [edge("hc", "fx")]));
check("enlace explícito manda sobre el auto-emparejado (m ← edad = 34)", r.variables[0].origin === "binding" && r.variables[0].value === 34, r.variables[0]);

r = resolveFormula(explicit, graphOf([historial(82, 2), explicit], []));
check("sin cable: el enlace queda roto y no se leen datos", r.variables[0].brokenBinding === true && r.variables[1].origin === "none", r.variables);

r = resolveFormula(f, graphOf([historial(82, 1.75), f], [edge("fx", "hc")]));
check("cable al revés (fórmula → ficha) también presta los datos", r.resultText === "26.8", r.resultText);

const locked = formula("fx", {
  ...imc.data,
  variables: imc.data.variables.map((v) => ({ ...v, lockManual: true, manualValue: v.key === "m" ? 50 : 2 })),
});
r = resolveFormula(locked, graphOf([historial(82, 1.75), locked], [edge("hc", "fx")]));
check("«Solo manual» ignora la ficha conectada (50 / 2² = 12.5)", r.resultText === "12.5", r.resultText);

const zero = formula("fx", imc.data);
r = resolveFormula(zero, graphOf([historial(82, 0), zero], [edge("hc", "fx")]));
check("estatura 0 → mensaje de división entre cero, sin romper", r.result.ok === false && /División entre cero/.test(r.message ?? ""), r.message);

// Hoja de cálculo: presupuesto con fila Total y asistentes.
const costo = FORMULA_PRESETS.find((p) => p.id === "costo-persona")!;
const sheet: CalcLatexEngineeringNode = {
  id: "calc",
  type: "calc-latex-node",
  title: "Presupuesto",
  codeTag: "CALC",
  position: { x: 0, y: 0 },
  updatedAt: "",
  calcLatexData: {
    justificationText: "",
    latexEquations: [],
    gridSize: { rows: 6, columns: 2 },
    gridCells: {
      A1: { raw: "Partida", computed: "Partida" },
      B1: { raw: "Monto", computed: "Monto" },
      A2: { raw: "Salón", computed: "Salón" },
      B2: { raw: "1200", computed: "1.200" },
      A3: { raw: "Comida", computed: "Comida" },
      B3: { raw: "800.5", computed: "800,5" },
      A4: { raw: "Total", computed: "Total" },
      B4: { raw: "=SUM(B2:B3)", computed: "2.000,5" },
      A5: { raw: "Asistentes", computed: "Asistentes" },
      B5: { raw: "40", computed: "40" },
    },
  },
};
const fc = formula("fc", costo.data, "Costo por persona");
r = resolveFormula(fc, graphOf([sheet, fc], [edge("calc", "fc")]));
check("hoja: P ← Total (B4 = 2000.5) y N ← Asistentes (B5)", r.variables[0].source?.fieldKey === "B4" && r.variables[1].source?.fieldKey === "B5", r.variables.map((v) => v.source?.fieldKey));
check("costo por persona = 50.01 (valor exacto, no el redondeado de la celda)", r.resultText === "50.01", r.resultText);

// Cadena de fórmulas y ciclo.
const doble = formula("f2", {
  latex: "",
  expression: "x * 2",
  resultLabel: "Doble",
  resultUnit: "",
  variables: [{ key: "x", symbolLatex: "x", label: "IMC", aliases: ["imc"], manualValue: null, sourceBinding: null }],
}, "Doble del IMC");
r = resolveFormula(doble, graphOf([historial(82, 1.75), f, doble], [edge("hc", "fx"), edge("fx", "f2")]));
check("cadena: otra fórmula toma el resultado del IMC (26.775… × 2)", r.resultText === "53.55", r.resultText);
r = resolveFormula(doble, graphOf([historial(82, 1.75), f, doble], [edge("hc", "fx"), edge("fx", "f2"), edge("f2", "fx", "back")]));
check("ciclo A → B → A no se cuelga", typeof r.message === "string" || r.resultText !== null);

const text = serializeFormulaSheet(f, graphOf([historial(82, 1.75), f], [edge("hc", "fx")]));
check("el Oráculo lee variables y resultado", /Resultado calculado: IMC = 26\.8 kg\/m²/.test(text) && /peso_kg/.test(text), text);

// ----------------------------------------------------------------------------
console.log("\n3) Validación de datos externos y borradores de la IA");
const dirty = sanitizeFormulaSheet({
  expression: "m / h^2",
  variables: [
    { key: "m", label: "Peso", aliases: ["Peso (kg)", "peso", 3] },
    { key: "constructor", label: "x" },
    { key: "sqrt", label: "x" },
    { key: "m", label: "duplicada" },
    { key: "1abc", label: "x" },
  ],
  resultDecimals: 99,
});
check("sanitize: descarta claves reservadas, duplicadas o inválidas", dirty.variables.map((v) => v.key).join() === "m", dirty.variables.map((v) => v.key));
check("sanitize: alias en snake_case", dirty.variables[0].aliases.join() === "peso_kg,peso", dirty.variables[0].aliases);
check("sanitize: decimales acotados a 6", dirty.resultDecimals === 6);

const draft = sanitizeFormulaDraft({
  title: "Dosis pediátrica",
  latex: "D = p \\cdot d",
  expression: "p * d",
  resultLabel: "Dosis",
  resultUnit: "mg",
  variables: [
    { key: "p", symbolLatex: "p", label: "Peso", unit: "kg", aliases: ["peso", "peso_kg"] },
    { key: "d", symbolLatex: "d", label: "Dosis por kilo", unit: "mg/kg", aliases: ["dosis_por_kg"] },
    { key: "z", label: "sobrante" },
  ],
});
check("borrador IA válido: quita variables que la expresión no usa", draft.ok && draft.data.variables.map((v) => v.key).join() === "p,d", draft);
const bad = sanitizeFormulaDraft({ expression: "alert(1)", variables: [] });
check("borrador IA con expresión no evaluable → rechazado", !bad.ok, bad);
const noLatex = sanitizeFormulaDraft({ expression: "a / b", resultLabel: "Esfuerzo", variables: [{ key: "a" }, { key: "b" }] }, () => false);
check("LaTeX inválido → se genera desde la expresión", noLatex.ok && noLatex.data.latex === "\\text{Esfuerzo} = \\frac{a}{b}", noLatex.ok ? noLatex.data.latex : noLatex);

// ----------------------------------------------------------------------------
console.log("\nHoja de cálculo: motor (SI, comparadores, filas)");
const sheetOf = (raw: Record<string, string>) => computeSheet(raw);
const cellOf = (raw: Record<string, string>, address = "Z1") => sheetOf(raw)[address];
const calc = (formula: string, raw: Record<string, string> = {}) => cellOf({ ...raw, Z1: formula });

check("lo de siempre: =B2*1000/B3", calc("=B2*1000/B3", { B2: "10", B3: "4" }).computed === "2500");
check("lo de siempre: coma decimal fuera de funciones y en SUMA", calc("=1,5*2").computed === "3" && calc("=SUMA(1,5;2)").computed === "3,5" && calc("=SUM(B1*1,16)", { B1: "100" }).computed === "116");
check("lo de siempre: rangos ignoran el texto", calc("=SUM(A1:A3)", { A1: "5", A2: "hola", A3: "7" }).computed === "12");
check("lo de siempre: división entre cero y ciclos", calc("=1/0").error === "#DIV/0!" && cellOf({ A1: "=B1", B1: "=A1" }, "A1").error === "#CICLO!");
check("lo de siempre: «=B2» con B2 vacía es 0", calc("=B2").computed === "0");
check("lo de siempre: función desconocida", calc("=CONSTRUCTOR(1)").error === "#NOMBRE?" && calc("=alert(1)").error === "#NOMBRE?");
check("comparadores", ["=2>1", "=1<2", "=2>=2", "=2<=2", "=2=2", "=2<>3", "=2≥1", "=1≤1", "=1≠2", "=1!=2"].every((f) => calc(f).computed === "VERDADERO"));
check("comparador falso", calc("=1>2").computed === "FALSO");
check("comparar textos sin distinguir mayúsculas", calc('=A1="pagado"', { A1: "Pagado" }).computed === "VERDADERO");
check("celda vacía = 0 y = \"\"", calc("=A1=0").computed === "VERDADERO" && calc('=A1=""').computed === "VERDADERO");
check("SI / IF con ; y con ,", calc("=SI(2>1;10;20)").computed === "10" && calc("=IF(2<1,10,20)").computed === "20");
check("en SI la coma entre dígitos separa argumentos", calc("=IF(A1>5,10,20)", { A1: "9" }).computed === "10");
check("con ; la coma vuelve a ser decimal", calc("=SI(A1>1,5;2,5;0)", { A1: "2" }).computed === "2,5");
check("SI solo evalúa su rama (sin #DIV/0!)", calc("=SI(B1=0;0;A1/B1)", { A1: "5", B1: "0" }).computed === "0" && !calc("=SI(B1=0;0;A1/B1)", { A1: "5", B1: "0" }).error);
check("SI devuelve texto, también anidado", calc('=SI(F1>=E1;"Pagado";SI(F1>0;"Parcial";"Pendiente"))', { E1: "10", F1: "3" }).computed === "Parcial");
check("SI sin tercera rama deja la celda en blanco", calc("=SI(1>2;5)").computed === "");
check("SI con argumentos de más o de menos → error", calc("=SI(1)").error === "#ERROR" && calc("=SI(1;2;3;4)").error === "#ERROR");
check("Y, O, NO", calc("=Y(1<2;2<3)").computed === "VERDADERO" && calc("=O(1>2;2>3)").computed === "FALSO" && calc("=NO(1>2)").computed === "VERDADERO");
check("REDONDEAR y CONTAR", calc("=REDONDEAR(2,345;2)").computed === "2,35" && calc("=CONTAR(A1:A3)", { A1: "1", A2: "x", A3: "3" }).computed === "2");
check("porcentaje: =B1*16%", calc("=B1*16%", { B1: "200" }).computed === "32");
check("el error de una celda se propaga", calc("=A1+1", { A1: "=1/0" }).error === "#DIV/0!");
check("texto sin cerrar o basura → #ERROR", calc('=SI(1;"a').error === "#ERROR" && calc("=1 2").error === "#ERROR" && calc("=2 @ 3").error === "#ERROR");
check("una fórmula de texto no cuenta como número", sheetNumericValues(sheetOf({ A1: '="hola"', B1: "=2+2" })).B1 === 4 && !("A1" in sheetNumericValues(sheetOf({ A1: '="hola"' }))));
check("copiar fórmula a otra fila mueve solo las de su fila", shiftFormulaRow('=C1*D1*H$9'.replace("$", "") + '&"C1"', 1, 5).startsWith("=C5*D5*H9") && shiftFormulaRow('=SI(E1=0;"E1";SUM(A1:F1))', 1, 12) === '=SI(E12=0;"E1";SUM(A12:F12))');
check("los nombres de función no se confunden con celdas", shiftFormulaRow("=MAX1(A1)", 1, 2) === "=MAX1(A2)");
const cutRow = removeSheetRow({ A1: "1", A2: "2", A3: "3", B3: "=A3*2", C1: "=SUM(A1:A3)", D1: "=A2", E1: '="A2"' }, 2);
check("quitar fila: sube lo de abajo, encoge rangos y avisa con #REF!", JSON.stringify(cutRow) === JSON.stringify({ A1: "1", A2: "3", B2: "=A2*2", C1: "=SUM(A1:A2)", D1: "=#REF!", E1: '="A2"' }) && sheetOf(cutRow).D1.error === "#REF!" && sheetOf(cutRow).C1.computed === "4", cutRow);

// ----------------------------------------------------------------------------
console.log("\nFicha «Presupuesto»");
const budget = createBudgetPayload();
check("plantilla: encabezados, 3 ejemplos marcados y moneda", budget.columns.map((c) => c.label).join() === "Concepto,Categoría,Cant.,Unitario,Total,Pagado,Estado" && [1, 2, 3].every((r) => budget.gridCells[`A${r}`].raw.includes("(ejemplo)")) && budget.currency === "USD");
check("plantilla: total y estado calculados por fila", budget.gridCells.E2.raw === "=C2*D2" && budget.gridCells.E2.computed === "600" && [1, 2, 3].map((r) => budget.gridCells[`G${r}`].computed).join() === "Parcial,Pendiente,Pagado");
check("totales automáticos: solo las columnas marcadas", budgetTotals(budget).map((t) => t?.value ?? "-").join() === "-,-,-,-,1875,675,-");
let grown = { ...budget, gridCells: setBudgetCell(budget, "A4", "Audio") };
check("escribir en una fila vacía copia sus fórmulas", grown.gridCells.E4.raw === "=C4*D4" && grown.gridCells.G4.raw.includes("F4>=E4") && grown.gridCells.G4.computed === "");
grown = { ...grown, gridCells: setBudgetCell(grown, "E4", "99") };
grown = { ...grown, gridCells: setBudgetCell(grown, "A4", "Audio y luces") };
check("una fórmula sobrescrita a mano se respeta", grown.gridCells.E4.raw === "99");
let emptied = { ...budget, gridCells: setBudgetCell(budget, "A5", "x") };
emptied = { ...emptied, gridCells: setBudgetCell(emptied, "A5", "") };
check("vaciar la fila quita también sus fórmulas automáticas", isRowEmpty(emptied, 5));
check("formato de moneda, número y porcentaje", /1\.?200,00\s\$/.test(formatBudgetNumber(1200, "currency", "USD")) && formatBudgetNumber(0.16, "percent", "USD") === "16 %" && formatBudgetNumber(12345.6, "number", "USD") === "12.345,6");
const errorTotal = budgetTotals({ ...budget, gridCells: setBudgetCell(budget, "E1", "=1/0") })[4];
check("una celda con error se ve en el total (no se oculta)", errorTotal?.value === null && errorTotal.text === "#DIV/0!");

const v = (patch: Partial<typeof EMPTY_BUDGET_VIEW>) => visibleRows(budget, { ...EMPTY_BUDGET_VIEW, ...patch });
check("vista: sin filtros se ven todas las filas", v({}).join() === "1,2,3,4,5,6,7,8");
check("vista: ordenar por total, con las vacías al final", v({ sort: { column: 4, direction: "desc" } }).slice(0, 4).join() === "1,2,3,4" && v({ sort: { column: 4, direction: "asc" } }).slice(0, 4).join() === "3,2,1,4");
check("vista: buscar sin tildes ni mayúsculas", v({ query: "PAPELERIA" }).join() === "3");
check("vista: filtrar por un valor", v({ filter: { column: 6, value: "Pendiente" } }).join() === "2" && budgetTotals(budget, v({ filter: { column: 6, value: "Pendiente" } }))[4]?.value === 600);
check("vista: filtro de una columna que ya no existe se ignora", v({ filter: { column: 9, value: "x" }, sort: { column: 9, direction: "asc" } }).length === 8);
check("vista: opciones de filtro de las columnas de texto", filterOptions(budget).map((g) => g.label).join() === "Categoría,Estado");
const beforeView = JSON.stringify(budget);
v({ sort: { column: 0, direction: "desc" }, query: "a" });
check("ordenar y filtrar no cambia los datos", JSON.stringify(budget) === beforeView);
check("la vista es local: no se guarda ni se sincroniza", !/persist|localStorage|supabase|send\(/.test(fs.readFileSync("src/store/useBudgetViewStore.ts", "utf8").replace(/\/\/.*/g, "")));

const removedRow = deleteBudgetRow(budget, 1);
check("quitar una fila recalcula la hoja", removedRow.rows === 7 && removedRow.gridCells.A1.raw.startsWith("Comida") && removedRow.gridCells.E1.raw === "=C1*D1" && removedRow.gridCells.E1.computed === "600");
check("quitar la última columna y nunca la única", dropLastColumn(budget)?.columns.length === 6 && dropLastColumn({ ...budget, columns: budget.columns.slice(0, 1) }) === null);

const clean = sanitizeBudgetSheet(JSON.parse(JSON.stringify({ ...budget, cardColor: "ochre" })));
check("sanitize: ida y vuelta sin pérdidas (con color)", JSON.stringify(clean) === JSON.stringify({ ...budget, cardColor: "ochre" }));
const hostile = sanitizeBudgetSheet({
  columns: [{ label: "<b>x</b>", format: "html", total: "sí", formula: "javascript:1" }, null],
  gridCells: { A1: { raw: "=2+2", computed: "TRAMPA" }, Z9: { raw: "fuera" }, __proto__: { raw: "x" }, B999: { raw: "x" }, B2: { raw: 7 }, A2: null },
  rows: 1e9,
  currency: "ZZZ",
  cardColor: "javascript",
});
check("sanitize: recalcula lo mostrado y descarta lo inválido", hostile.gridCells.A1.computed === "4" && Object.keys(hostile.gridCells).join() === "A1" && hostile.rows === 200 && hostile.currency === "USD" && hostile.columns[0].format === "text" && !hostile.columns[0].total && !hostile.columns[0].formula && !hostile.cardColor, hostile);
check("sanitize: payload vacío → plantilla sin filas", sanitizeBudgetSheet(null).columns.length === 7 && Object.keys(sanitizeBudgetSheet(undefined).gridCells).length === 0);
check("la IA lee partidas y totales", /Totales automáticos: Total: /.test(serializeBudget("Boda", budget)) && budgetTable(budget).rows.length === 3);

const budgetNode: EngineeringNodeData = { id: "bud", type: "budget-sheet-node", title: "Presupuesto", codeTag: "PRESUPUESTO", position: { x: 0, y: 0 }, updatedAt: "", budgetSheetData: budget };
const plan = buildPlanDocument("Evento", [budgetNode]);
check("plan del día: tabla, total y categoría Presupuesto", plan.sections[0]?.category === "budget" && plan.sections[0].table?.rows.length === 3 && /1\.?875,00/.test(plan.budgetTotal ?? ""), plan.budgetTotal);
const perPerson: FormulaSheetEngineeringNode = { id: "pp", type: "formula-sheet-node", title: "Costo por persona", codeTag: "", position: { x: 0, y: 0 }, updatedAt: "", formulaSheetData: { latex: "", expression: "t / n", resultLabel: "Costo", resultUnit: "USD", variables: [{ key: "t", symbolLatex: "t", label: "Presupuesto total", aliases: ["presupuesto_total"] }, { key: "n", symbolLatex: "n", label: "Personas", aliases: [], manualValue: 25 }] } };
const linked = resolveFormula(perPerson, graphOf([budgetNode, perPerson], [edge("bud", "pp")]));
check("una fórmula conectada usa el total del presupuesto", linked.result.ok && linked.result.value === 75, linked.result);

const schemaSql = fs.readFileSync("supabase/schema.sql", "utf8").replace(/\r\n/g, "\n");
const section23 = schemaSql.slice(schemaSql.indexOf("-- 23. (Bloque 2)"), schemaSql.indexOf("-- 24. (Bloque 3"));
check("SQL §23: idempotente, al final y con los 10 tipos", schemaSql.includes("-- 23. (Bloque 2)") && /drop constraint if exists workspace_nodes_type_check;[\s\S]*add constraint workspace_nodes_type_check/.test(section23) && NODE_ARCHETYPES.length === 10 && NODE_ARCHETYPES.every((t) => section23.includes(`'${t}'`)));
check("SQL §23: no toca políticas ni datos", !/policy|delete from|update public|drop table/i.test(section23.replace(/--.*/g, "")));
const quick = fs.readFileSync("src/lib/canvas/quickAdd.ts", "utf8");
check("Presupuesto disponible en Modo Simple y Experto", quickAddOptionsFor(false).some((o) => o.kind === "budget") && quickAddOptionsFor(true).some((o) => o.kind === "budget") && quick.includes('case "budget":'));

console.log(`\n${passed} correctas · ${failed} fallidas\n`);
if (failed > 0) process.exit(1);
