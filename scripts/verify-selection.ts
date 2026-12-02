// ============================================================================
// ANDROS — VERIFICACIÓN DEL LIENZO (color de las fichas y selección)
// Ejecuta: npm run verify:selection
// ============================================================================

import fs from "node:fs";
import path from "node:path";
import { CARD_COLORS, cardColorOf, sanitizeCardColor, withCardColor } from "@/lib/canvas/cardColors";
import { NODE_ARCHETYPES, payloadOf } from "@/lib/canvas/nodePayload";
import { createClipboard, parseClipboard, planPaste } from "@/lib/canvas/clipboard";
import { serializeNodeForContext } from "@/lib/canvas/contextGraph";
import { nodeToRow, parseImportedNode, rowToNode } from "@/hooks/useCloudSync";
import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import {
  LARGE_CARD_AREA,
  LARGE_CARD_COVERAGE,
  boundsOf,
  coverageOf,
  isLargeCard,
  menuTargets,
  moveGroup,
  nodesInMarquee,
  primarySelectedId,
  pruneSelection,
  rectFromPoints,
  toggleInSelection,
} from "@/lib/canvas/selection";
import { deleteNodesWithUndo, recolorWithUndo } from "@/lib/canvas/undoable";
import { copyCards, cutCards } from "@/lib/canvas/clipboardActions";
import { applyRemoteNodeDelete } from "@/lib/collab/canvasSync";
import { useToastStore } from "@/store/useToastStore";
import type { EngineeringNodeData, NodeArchetype } from "@/types/workspace";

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
/** Copia sin referencias compartidas, como la que hace la red o PostgreSQL. */
const overTheWire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

// ----------------------------------------------------------------------------
section("1) Color de las fichas: se conserva en todos los tipos");
// ----------------------------------------------------------------------------
store().hydrateWorkspace([], []);
const created: [NodeArchetype, string][] = NODE_ARCHETYPES.map((type) => [type, store().aiCreateNode({ type, title: type })]);
for (const [type, id] of created) {
  const original = find(id) as EngineeringNodeData;
  check(`${type}: nace sin color`, original.type === type && cardColorOf(original) === null);
  store().setCardsColor([id], "sage");
  const colored = find(id) as EngineeringNodeData;
  check(`${type}: el color va dentro del payload`, payloadOf(colored).cardColor === "sage");

  const back = rowToNode(overTheWire(nodeToRow(colored, 0, "ws", "user")));
  check(`${type}: sobrevive a guardar y leer de la nube`, back !== null && cardColorOf(back) === "sage", back);
  const imported = parseImportedNode(overTheWire(colored));
  check(`${type}: sobrevive a la sala en vivo y al .andros.zip`, imported !== null && cardColorOf(imported) === "sage");

  const clipboard = createClipboard("copy", [id], store().nodes, store().connections, "ws");
  const reloaded = parseClipboard(JSON.stringify(clipboard));
  let n = 0;
  const paste = reloaded && planPaste({ clipboard: reloaded, nodes: [], connections: [], workspaceId: "ws", newId: (p) => `${p}-${(n += 1)}` });
  check(`${type}: sobrevive a copiar, recargar y pegar`, Boolean(paste) && cardColorOf(paste!.nodes[0]) === "sage");
  check(`${type}: no cambia lo que lee la IA`, serializeNodeForContext(colored) === serializeNodeForContext(original));

  store().setCardsColor([id], null);
  check(`${type}: «Sin color» quita la clave`, !("cardColor" in payloadOf(find(id) as EngineeringNodeData)));
}
const sample = find(created[0][1]) as EngineeringNodeData;
check("Un color desconocido se descarta", sanitizeCardColor("url(x)") === null && sanitizeCardColor(3) === null && sanitizeCardColor("toString") === null);
check("Editar el contenido no borra el color", (() => {
  const id = created[1][1];
  store().setCardsColor([id], "plum");
  store().updateNodePayload(id, { canvasMode: "text" });
  return cardColorOf(find(id) as EngineeringNodeData) === "plum";
})());
check("Cambiar el color no muta la ficha anterior", (() => {
  const copy = JSON.stringify(sample);
  withCardColor(sample, "clay");
  return JSON.stringify(sample) === copy;
})());

// ----------------------------------------------------------------------------
section("2) Paleta: contraste AA del texto sobre la ficha teñida");
// ----------------------------------------------------------------------------
const css = fs.readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8").replace(/\r\n/g, "\n");
type Rgb = [number, number, number];
const hex = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
const mix = (a: Rgb, b: Rgb, t: number): Rgb => a.map((v, i) => v * t + b[i] * (1 - t)) as Rgb;
const luminance = (c: Rgb) => {
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: Rgb, b: Rgb) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
const tint = Number(/color-mix\(in srgb, var\(--card-tone\) (\d+)%, var\(--surface-card\)\)/.exec(css)?.[1]) / 100;
check("El tinte está definido en globals.css", tint > 0 && tint < 0.2, tint);
const engines = {
  claro: { card: "#FFFFFF", prefix: "", texts: { texto: "#1A1A18", secundario: "#6B6964", acento: "#A9452A", error: "#B91C1C", aviso: "#B45309" } },
  oscuro: { card: "#16181D", prefix: "html.dark ", texts: { texto: "#EDEDEF", secundario: "#8B8D98", acento: "#5B9BF8", error: "#F87171", aviso: "#FBBF24" } },
};
for (const [engine, { card, prefix, texts }] of Object.entries(engines)) {
  for (const color of CARD_COLORS) {
    const tone = new RegExp(`(?:^|\\n)${prefix}\\[data-card-color="${color.id}"\\] \\{ --card-tone: (#[0-9A-F]{6})`).exec(css)?.[1];
    const background = tone ? mix(hex(tone), hex(card), tint) : null;
    const bad = background ? Object.entries(texts).filter(([, t]) => contrast(hex(t), background) < 4.5).map(([k, t]) => `${k} ${contrast(hex(t), background).toFixed(2)}`) : ["sin tono"];
    check(`${color.label} (${engine}): todos los textos ≥ 4.5:1`, bad.length === 0, bad);
    check(`${color.label} (${engine}): el riel se distingue de la ficha (≥ 3:1)`, Boolean(tone) && contrast(hex(tone!), hex(card)) >= 3);
  }
}

// ----------------------------------------------------------------------------
section("3) Recuadro: cobertura");
// ----------------------------------------------------------------------------
const card = { x: 100, y: 100, width: 320, height: 200 };
check("Cobertura total = 1", coverageOf({ x: 0, y: 0, width: 999, height: 999 }, card) === 1);
check("Cobertura a medias = 0.5", coverageOf({ x: 100, y: 100, width: 160, height: 200 }, card) === 0.5);
check("Tocar solo el borde no cubre nada", coverageOf({ x: 0, y: 100, width: 100, height: 200 }, card) === 0);
check("Ficha sin medir (0 × 0) nunca se selecciona", coverageOf({ x: 0, y: 0, width: 999, height: 999 }, { ...card, width: 0 }) === 0);
check("El recuadro vale arrastrado en cualquier dirección", JSON.stringify(rectFromPoints({ x: 9, y: 2 }, { x: 1, y: 8 })) === JSON.stringify({ x: 1, y: 2, width: 8, height: 6 }));

store().hydrateWorkspace([], []);
const small = store().aiCreateNode({ type: "sketch-note-node", title: "Pequeña", position: { x: 0, y: 0 } });
const big = store().aiCreateNode({ type: "sketch-note-node", title: "Grande", position: { x: 500, y: 0 } });
const sizes: Record<string, { width: number; height: number }> = { [small]: { width: 320, height: 200 }, [big]: { width: 720, height: 500 } };
const sizeOf = (id: string) => sizes[id];
check("Una ficha normal no cuenta como grande", !isLargeCard("sketch-note-node", sizes[small]) && 320 * 620 < LARGE_CARD_AREA);
check("Una ficha de 720 × 500 cuenta como grande", isLargeCard("sketch-note-node", sizes[big]));
check("Presupuesto y Calendario son grandes aunque estén vacíos", ["budget-sheet-node", "calendar-node"].every((t) => isLargeCard(t as NodeArchetype, { width: 320, height: 100 })));
check("El umbral de las grandes ronda el 90 %", LARGE_CARD_COVERAGE === 0.9);
const hits = (w: number) => nodesInMarquee({ x: 10, y: 0, width: w, height: 500 }, store().nodes, sizeOf);
check("Basta tocar la pequeña; un 50 % de la grande no la atrapa", hits(850).join() === small, hits(850));
check("Un 89 % de la grande todavía no la atrapa", !hits(490 + 720 * 0.89).includes(big));
check("Un 91 % de la grande ya la atrapa", hits(490 + 720 * 0.91).includes(big));
check("Trazado DENTRO de la grande no la selecciona", nodesInMarquee({ x: 520, y: 20, width: 400, height: 300 }, store().nodes, sizeOf).length === 0);

// ----------------------------------------------------------------------------
section("4) Selección en el store");
// ----------------------------------------------------------------------------
const third = store().aiCreateNode({ type: "form-sheet-node", title: "Tercera", position: { x: 0, y: 900 } });
store().aiConnectNodes(small, third, "Afecta a");
store().selectNode(small);
store().toggleNodeSelection(big);
check("Shift + clic suma y la última es la principal", store().selectedNodeIds.join() === [small, big].join() && primarySelectedId(store()) === big);
store().toggleNodeSelection(small);
check("Shift + clic otra vez la quita", store().selectedNodeIds.join() === big);
check("toggle es puro", toggleInSelection(["a"], "b").join() === "a,b" && toggleInSelection(["a", "b"], "a").join() === "b");
store().selectNode(big);
const same = store().selectedNodeIds;
store().selectNode(big);
check("Reelegir la misma ficha no repinta (misma referencia)", store().selectedNodeIds === same);
check("Depurar sin cambios conserva la referencia", pruneSelection(same, () => false) === same);
store().setSelection([small, big, small]);
check("El recuadro no duplica ids", store().selectedNodeIds.join() === [small, big].join());
check("Menú sobre el grupo actúa en todas; fuera de él, solo en la ficha", menuTargets([small, big], big).length === 2 && menuTargets([small, big], third).join() === third);
check("Rectángulo del grupo", JSON.stringify(boundsOf([small, big], store().nodes, sizeOf)) === JSON.stringify({ x: 0, y: 0, width: 1220, height: 500 }));
check("Sin fichas vivas no hay rectángulo", boundsOf(["x"], store().nodes, sizeOf) === null);

// ----------------------------------------------------------------------------
section("5) Acciones en lote");
// ----------------------------------------------------------------------------
const starts = new Map([["a", { x: 13, y: 7 }], ["b", { x: 113, y: 57 }]]);
const free = moveGroup(starts, { x: 10, y: -5 }, "a", null);
check("Mover juntas: mismo desplazamiento", JSON.stringify(free) === JSON.stringify([{ id: "a", x: 23, y: 2 }, { id: "b", x: 123, y: 52 }]));
const snapped = moveGroup(starts, { x: 10, y: -5 }, "a", 20);
check("Con cuadrícula se ajusta la ancla y se conservan las distancias", snapped[0].x === 20 && snapped[0].y === 0 && snapped[1].x - snapped[0].x === 100 && snapped[1].y - snapped[0].y === 50, snapped);
let notifications = 0;
const stop = useWorkspaceStore.subscribe(() => (notifications += 1));
store().updateNodePositions([{ id: small, x: 5, y: 6 }, { id: big, x: 505, y: 6 }]);
stop();
check("Mover el grupo es un solo cambio", notifications === 1 && find(small)?.position.x === 5 && find(big)?.position.x === 505 && find(third)?.position.y === 900);

const undo = () => {
  const last = useToastStore.getState().toasts.at(-1);
  last?.action?.onAction();
  if (last) useToastStore.getState().dismiss(last.id, true);
};
store().setCardsColor([small], "clay");
recolorWithUndo([small, big], "teal");
check("Color en lote", [small, big].every((id) => cardColorOf(find(id)!) === "teal"));
store().setCardsColor([big], "ochre");
undo();
check("Deshacer devuelve a cada ficha su color y respeta cambios posteriores", cardColorOf(find(small)!) === "clay" && cardColorOf(find(big)!) === "ochre");

store().setSelection([small, third]);
check("Copiar usa toda la selección", copyCards() && store().clipboard?.cards.length === 2 && store().clipboard?.connections.length === 1);
const pasted = store().pasteCards({});
check("Pegar deja seleccionado todo el grupo, con sus cables", pasted.length === 2 && store().selectedNodeIds.join() === pasted.join() && store().connections.length === 2);
deleteNodesWithUndo(pasted);
check("Eliminar en lote quita fichas y cables, y vacía la selección", pasted.every((id) => !find(id)) && store().connections.length === 1 && store().selectedNodeIds.length === 0);
undo();
check("Un solo «Deshacer» devuelve todo el lote", pasted.every((id) => find(id)) && store().connections.length === 2);
store().removeNodes(pasted);

store().setSelection([small, third]);
const beforeCut = JSON.stringify(find(third));
check("Cortar en lote", cutCards() && !find(small) && !find(third) && store().selectedNodeIds.length === 0 && store().clipboard?.mode === "cut");
undo();
check("Deshacer el corte restaura ambas con su cable", JSON.stringify(find(third)) === beforeCut && Boolean(find(small)) && store().connections.length === 1);

store().setSelection([small, big, third]);
// Sin rol verificado, la sala se ignora: la selección no cambia.
applyRemoteNodeDelete({ senderId: "x", senderUserId: "desconocido", workspaceId: "ws", id: big });
check("Un borrado remoto sin permiso no toca la selección", store().selectedNodeIds.length === 3 && Boolean(find(big)));
store().removeNode(big);
check("Borrar una ficha la saca de la selección", store().selectedNodeIds.join() === [small, third].join());
store().setActiveTool("draw");
check("El Lápiz limpia la selección", store().selectedNodeIds.length === 0);
store().setActiveTool("pointer");
store().setSelection([small]);
store().hydrateWorkspace([], []);
check("Abrir otro espacio limpia la selección", store().selectedNodeIds.length === 0);

// ----------------------------------------------------------------------------
section("6) Contratos en el código");
// ----------------------------------------------------------------------------
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), "utf8");
check("No queda selectedNodeId en el store", !/\bselectedNodeId\b/.test(read("src/store/useWorkspaceStore.ts")));
check("La tecla X sola no hace nada (solo Ctrl/⌘ + X)", !/case "x":/.test(read("src/hooks/useGlobalShortcuts.ts")));
const bar = read("src/components/desktop/SelectionBar.tsx");
check("La barra mueve, colorea, copia, corta y elimina", ["onMovePointerDown", "CardColorPicker", "copyCards(ids)", "cutCards(ids)", "deleteNodesWithUndo(ids)"].every((x) => bar.includes(x)));
check("Todos los botones de la barra tienen aria-label", (bar.match(/<button/g) ?? []).length === (bar.match(/aria-label=/g) ?? []).length - 1);

// ----------------------------------------------------------------------------
console.log(`\n${passed} correctas · ${failed} fallidas`);
if (failed > 0) process.exit(1);
