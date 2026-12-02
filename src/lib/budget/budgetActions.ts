// ============================================================================
// ANDROS — ACCIONES DEL PRESUPUESTO (solo cliente)
// Trabajan siempre sobre la ficha MÁS RECIENTE del store: otra persona pudo
// cambiarla en la sala en vivo. Quitar filas o columnas deja «Deshacer».
// ============================================================================

import { useWorkspaceStore } from "@/store/useWorkspaceStore";
import { toast } from "@/store/useToastStore";
import { commitWithImpact } from "@/lib/canvas/impactClient";
import { BUDGET_MAX_COLUMNS, BUDGET_MAX_ROWS } from "@/lib/canvas/sheet";
import { columnLetter, deleteBudgetRow, dropLastColumn } from "./budgetSheet";
import type { BudgetColumn, BudgetSheetPayload } from "@/types/workspace";

const ws = () => useWorkspaceStore.getState();

function getBudget(nodeId: string): BudgetSheetPayload | null {
  const node = ws().nodes.find((n) => n.id === nodeId);
  return node?.type === "budget-sheet-node" ? node.budgetSheetData : null;
}

const patch = (nodeId: string, next: Partial<BudgetSheetPayload>) => ws().updateNodePayload(nodeId, next);

/** Aplica un cambio estructural y ofrece deshacerlo mientras nadie más toque la hoja. */
function applyWithUndo(nodeId: string, before: BudgetSheetPayload, next: Partial<BudgetSheetPayload>, message: string) {
  commitWithImpact(nodeId, () => patch(nodeId, next));
  const after = getBudget(nodeId);
  toast({
    message,
    action: {
      label: "Deshacer",
      onAction: () => {
        const current = getBudget(nodeId);
        if (!current) return;
        if (current.gridCells !== after?.gridCells || current.columns !== after?.columns) {
          toast({ message: "La hoja cambió después: ya no se puede deshacer.", tone: "error" });
          return;
        }
        patch(nodeId, { gridCells: before.gridCells, rows: before.rows, columns: before.columns });
      },
    },
  });
}

export function addBudgetRow(nodeId: string): void {
  const data = getBudget(nodeId);
  if (!data) return;
  if (data.rows >= BUDGET_MAX_ROWS) {
    toast({ message: `Un presupuesto admite hasta ${BUDGET_MAX_ROWS} filas.`, tone: "error" });
    return;
  }
  patch(nodeId, { rows: data.rows + 1 });
}

export function removeBudgetRow(nodeId: string, row: number): void {
  const data = getBudget(nodeId);
  if (!data) return;
  const concept = data.gridCells[`A${row}`]?.computed.slice(0, 40);
  applyWithUndo(nodeId, data, deleteBudgetRow(data, row), concept ? `«${concept}» eliminado.` : "Fila eliminada.");
}

export function patchBudgetColumn(nodeId: string, index: number, change: Partial<BudgetColumn>): void {
  const data = getBudget(nodeId);
  if (!data) return;
  patch(nodeId, { columns: data.columns.map((c, i) => (i === index ? { ...c, ...change } : c)) });
}

export function addBudgetColumn(nodeId: string): void {
  const data = getBudget(nodeId);
  if (!data || data.columns.length >= BUDGET_MAX_COLUMNS) return;
  const label = `Columna ${columnLetter(data.columns.length)}`;
  patch(nodeId, { columns: [...data.columns, { label, format: "text", total: false }] });
}

export function removeLastBudgetColumn(nodeId: string): void {
  const data = getBudget(nodeId);
  const next = data && dropLastColumn(data);
  if (!data || !next) return;
  applyWithUndo(nodeId, data, next, `Columna «${data.columns[data.columns.length - 1].label}» eliminada.`);
}

export function setBudgetCurrency(nodeId: string, currency: string): void {
  patch(nodeId, { currency });
}
