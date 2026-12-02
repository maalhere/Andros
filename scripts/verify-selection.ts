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
console.log(`\n${passed} correctas · ${failed} fallidas`);
if (failed > 0) process.exit(1);
