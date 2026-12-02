// ============================================================================
// ANDROS — CONTEXTO COMPLETO DEL LIENZO PARA EL ORÁCULO IA
//
// Convierte los nodos y cables del store en un resumen legible para el modelo:
// tipo, título, archivo (nombre, extensión, peso), dimensiones 3D reales en mm,
// extractos de texto de cuadernos y hojas de cálculo, y conexiones.
// Función pura: se usa en el cliente (`OracleModal.tsx`) antes de llamar a la API.
// ============================================================================

import type { EngineeringNodeData, NodeConnection } from "@/types/workspace";
import type { OracleCanvasContext, OracleCanvasNodeSummary } from "@/types/oracle";
import { serializeAiChat } from "@/lib/canvas/contextGraph";
import { serializeBudget } from "@/lib/budget/budgetSheet";
import { serializeCalendar } from "@/lib/calendar/calendarCard";
import { serializeFormSheet } from "@/lib/forms/formSchema";
import { serializeFormulaSheet, type FormulaGraph } from "@/lib/math/formulaBinding";
import { withoutRestricted } from "@/lib/access/cardAccess";
import { describeEditable } from "@/lib/oracle/typedActions";

/** Límite de texto por nodo para no saturar el contexto del modelo. */
const MAX_EXCERPT_CHARS = 1500;

function clip(text: string, max = MAX_EXCERPT_CHARS): string {
  const clean = text.replace(/\s+\n/g, "\n").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function excerptOf(node: EngineeringNodeData, graph: FormulaGraph): string | undefined {
  if (node.type === "sketch-note-node") {
    const data = node.sketchNoteData;
    const lines = [
      ...data.textBlocks.map((b) =>
        b.type === "heading" ? `# ${b.text}` : b.type === "bullet" ? `- ${b.text}` : b.text
      ),
      ...data.checklistItems.map((c) => `- [${c.checked ? "x" : " "}] ${c.text}`),
    ];
    if (data.strokes.length > 0) lines.push(`(Boceto a mano con ${data.strokes.length} trazos)`);
    return lines.length > 0 ? clip(lines.join("\n")) : undefined;
  }

  if (node.type === "calc-latex-node") {
    const data = node.calcLatexData;
    const lines: string[] = [];
    if (data.justificationText) lines.push(data.justificationText);
    for (const eq of data.latexEquations) lines.push(`Ecuación "${eq.label}": ${eq.latex}`);
    // Tabla compacta: una fila por renglón con sus valores calculados.
    const rows = new Map<number, string[]>();
    for (const [address, cell] of Object.entries(data.gridCells)) {
      const match = address.match(/^([A-Z]+)(\d+)$/);
      if (!match || !cell.computed) continue;
      const row = Number(match[2]);
      rows.set(row, [...(rows.get(row) ?? []), `${address}=${cell.computed}`]);
    }
    for (const row of [...rows.keys()].sort((a, b) => a - b)) {
      lines.push(rows.get(row)!.join(" | "));
    }
    return lines.length > 0 ? clip(lines.join("\n")) : undefined;
  }

  if (node.type === "resource-link-node") {
    const data = node.resourceLinkData;
    const lines: string[] = [`URL: ${data.url}`, `Plataforma: ${data.platform}`];
    if (data.title) lines.push(`Título: ${data.title}`);
    if (data.description) lines.push(`Descripción: ${data.description}`);
    if (data.github) {
      lines.push(
        `Repositorio GitHub: ${data.github.owner}/${data.github.repo} · ${data.github.stars} estrellas · ${data.github.language || "sin lenguaje detectado"}`
      );
    }
    if (data.paper) {
      lines.push(`Paper: "${data.paper.title}" — ${data.paper.authors} (${data.paper.source})`);
      if (data.paper.summary) lines.push(`Resumen: ${data.paper.summary}`);
    }
    if (data.citation) {
      if (data.citation.doi) lines.push(`DOI: ${data.citation.doi}`);
      if (data.citation.designation) lines.push(`Designación: ${data.citation.designation}`);
      lines.push(`Cita IEEE: ${data.citation.ieee}`);
    }
    return clip(lines.join("\n"));
  }

  if (node.type === "code-lab-node") {
    const data = node.codeLabData;
    const lines: string[] = [`Código:\n${data.code}`];
    if (data.result?.variables && Object.keys(data.result.variables).length > 0) {
      const vars = Object.entries(data.result.variables)
        .map(([name, value]) => `${name}=${Array.isArray(value) ? `[${value.length} valores]` : value}`)
        .join(", ");
      lines.push(`Variables resultantes: ${vars}`);
    }
    if (data.result?.plot) lines.push(`Gráfica plot(x, y) con ${data.result.plot.x.length} puntos.`);
    if (data.result?.errorMessage) lines.push(`Error en la última ejecución: ${data.result.errorMessage}`);
    return clip(lines.join("\n"));
  }

  if (node.type === "ai-chat-node") return clip(serializeAiChat(node));

  if (node.type === "form-sheet-node") return clip(serializeFormSheet(node.title, node.formSheetData), 2500);

  // Resultado ya calculado con los datos de sus fichas conectadas (0 ms, sin IA).
  if (node.type === "formula-sheet-node") return clip(serializeFormulaSheet(node, graph), 2000);

  if (node.type === "budget-sheet-node") return clip(serializeBudget(node.title, node.budgetSheetData), 2500);

  if (node.type === "calendar-node") return clip(serializeCalendar(node), 2500);

  return undefined;
}

export function buildOracleCanvasContext(
  allNodes: EngineeringNodeData[],
  allConnections: NodeConnection[],
  selectedId: string | null,
  linkedId: string | null,
  /** Qué puede cambiar la persona en cada ficha; sin él no se ofrecen acciones tipadas. */
  levelOf: (node: EngineeringNodeData) => "edit" | "fill" | "none" = () => "none"
): OracleCanvasContext {
  // Las fichas restringidas nunca llegan a la IA.
  const { nodes, connections } = withoutRestricted(allNodes, allConnections);
  const visibleId = (id: string | null) => (id !== null && nodes.some((n) => n.id === id) ? id : null);
  const selectedNodeId = visibleId(selectedId);
  const linkedNodeId = visibleId(linkedId);
  const neighbors = new Map<string, Set<string>>();
  for (const c of connections) {
    if (!neighbors.has(c.fromNodeId)) neighbors.set(c.fromNodeId, new Set());
    if (!neighbors.has(c.toNodeId)) neighbors.set(c.toNodeId, new Set());
    neighbors.get(c.fromNodeId)!.add(c.toNodeId);
    neighbors.get(c.toNodeId)!.add(c.fromNodeId);
  }

  const summaries: OracleCanvasNodeSummary[] = nodes.map((node) => {
    const summary: OracleCanvasNodeSummary = {
      id: node.id,
      type: node.type,
      title: node.title,
      codeTag: node.codeTag,
      connectedNodeIds: [...(neighbors.get(node.id) ?? [])],
      position: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
    };
    if (node.summary) summary.summary = clip(node.summary, 600);

    if (node.type === "file-node") {
      const file = node.fileData;
      if (file.fileName) summary.fileName = file.fileName;
      if (file.extension) summary.fileExtension = file.extension;
      if (file.fileSizeBytes) summary.fileSizeBytes = file.fileSizeBytes;
      summary.fileStatus = file.status;
      if (file.modelDimensionsMm) summary.dimensionsMm = file.modelDimensionsMm;
    }

    const excerpt = excerptOf(node, { nodes, connections });
    if (excerpt) summary.textExcerpt = excerpt;
    const level = levelOf(node);
    const editable = level === "none" || (level === "fill" && node.type !== "budget-sheet-node") ? undefined : describeEditable(node);
    if (editable && level !== "none") {
      summary.editable = clip(editable, 3500);
      summary.editLevel = level;
    }
    return summary;
  });

  return {
    nodes: summaries,
    connections: connections.map((c) => ({
      id: c.id,
      fromNodeId: c.fromNodeId,
      toNodeId: c.toNodeId,
      ...(c.label ? { label: c.label } : {}),
    })),
    selectedNodeId,
    linkedNodeId,
  };
}
