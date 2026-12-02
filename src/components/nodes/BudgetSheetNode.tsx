"use client";

import React, { useId, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Columns3, FilterX, Plus, Search, X } from "lucide-react";
import { SheetCellInput } from "@/components/nodes/NodeEditors";
import { useCardPermissions } from "@/lib/access/useCardPermissions";
import { useBudgetView, useBudgetViewStore } from "@/store/useBudgetViewStore";
import { BUDGET_TABLE_MAX_HEIGHT } from "@/store/useWorkspaceStore";
import { BUDGET_MAX_COLUMNS, BUDGET_MAX_ROWS, evaluateCells } from "@/lib/canvas/sheet";
import {
  BUDGET_CURRENCIES,
  BUDGET_FORMATS,
  budgetTotals,
  columnLetter,
  filterOptions,
  formatBudgetCell,
  isFiltering,
  isNumericFormat,
  isRowEmpty,
  visibleRows,
} from "@/lib/budget/budgetSheet";
import {
  addBudgetColumn,
  addBudgetRow,
  patchBudgetColumn,
  removeBudgetRow,
  removeLastBudgetColumn,
  setBudgetCurrency,
} from "@/lib/budget/budgetActions";
import type { BudgetColumnFormat, BudgetSheetEngineeringNode } from "@/types/workspace";

// ============================================================================
// ANDROS — FICHA «PRESUPUESTO» (Modo Simple y Experto)
//   · Celdas editables con fórmulas (SI, comparadores, SUMA…) y totales solos.
//   · Ordenar y filtrar es local a tu sesión: no cambia los datos ni lo que
//     ven los demás, y se borra al recargar.
// ============================================================================

const COLUMN_WIDTH: Record<BudgetColumnFormat, string> = {
  text: "6.5rem",
  number: "4.25rem",
  currency: "7rem",
  percent: "5rem",
};

const controlClass =
  "h-11 md:h-8 rounded-lg border border-andros-border bg-andros-canvas text-xs text-andros-primary outline-none focus:border-andros-accent";

export const BudgetSheetNodeView: React.FC<{ node: BudgetSheetEngineeringNode; variant: "canvas" | "stack" }> = ({
  node,
}) => {
  const data = node.budgetSheetData;
  const { readOnly, canFill } = useCardPermissions(node);
  /** «Solo llenar»: se escriben datos, pero las fórmulas no se tocan. */
  const fillOnly = canFill && readOnly;
  const view = useBudgetView(node.id);
  const setView = useBudgetViewStore((s) => s.setView);
  const resetView = useBudgetViewStore((s) => s.resetView);
  const [showColumns, setShowColumns] = useState(false);
  /** Orden congelado mientras se escribe: la fila no salta bajo el cursor. */
  const [frozen, setFrozen] = useState<number[] | null>(null);
  const panelId = useId();

  const cells = useMemo(() => evaluateCells(data.gridCells), [data.gridCells]);
  const sorted = useMemo(() => visibleRows(data, view, cells), [data, view, cells]);
  const rows = frozen ? frozen.filter((row) => row <= data.rows) : sorted;
  const totals = useMemo(() => budgetTotals(data, undefined, cells), [data, cells]);
  const filtering = isFiltering(view);
  const visibleTotals = useMemo(
    () => (filtering ? budgetTotals(data, sorted, cells) : null),
    [filtering, data, sorted, cells]
  );
  const options = useMemo(() => filterOptions(data, cells), [data, cells]);
  const hasTotals = totals.some(Boolean);

  const cycleSort = (column: number) => {
    const current = view.sort?.column === column ? view.sort.direction : null;
    setView(node.id, {
      sort: current === null ? { column, direction: "asc" } : current === "asc" ? { column, direction: "desc" } : null,
    });
  };

  return (
    <div data-no-drag className="py-3 space-y-2 cursor-default">
      {/* Vista local: buscar, filtrar, ordenar (también en solo lectura) */}
      <div className="pointer-events-auto flex flex-wrap items-center gap-1.5">
        <label className="relative flex-1 min-w-36">
          <span className="sr-only">Buscar en este presupuesto</span>
          <Search
            className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-andros-muted pointer-events-none"
            aria-hidden="true"
          />
          <input
            type="search"
            value={view.query}
            onChange={(e) => setView(node.id, { query: e.target.value.slice(0, 80) })}
            onKeyDown={(e) => e.stopPropagation()}
            placeholder="Buscar partida"
            className={`${controlClass} w-full pl-8 pr-2 placeholder:text-andros-muted`}
          />
        </label>
        {options.length > 0 && (
          <select
            aria-label="Filtrar por valor"
            value={view.filter ? `${view.filter.column}|${view.filter.value}` : ""}
            onChange={(e) => {
              const at = e.target.value.indexOf("|");
              setView(node.id, {
                filter:
                  at < 0 ? null : { column: Number(e.target.value.slice(0, at)), value: e.target.value.slice(at + 1) },
              });
            }}
            className={`${controlClass} max-w-44 px-2`}
          >
            <option value="">Todas las partidas</option>
            {options.map((group) => (
              <optgroup key={group.column} label={group.label}>
                {group.values.map((value) => (
                  <option key={value} value={`${group.column}|${value}`}>
                    {value}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
        {(filtering || view.sort) && (
          <button
            type="button"
            onClick={() => resetView(node.id)}
            className="h-11 md:h-8 px-2.5 rounded-lg text-xs text-andros-muted hover:text-andros-primary hover:bg-andros-border/40 flex items-center gap-1.5 active:scale-[0.96] spring-micro"
          >
            <FilterX className="w-3.5 h-3.5" aria-hidden="true" />
            Quitar filtros
          </button>
        )}
        {!readOnly && (
          <button
            type="button"
            onClick={() => setShowColumns((v) => !v)}
            aria-expanded={showColumns}
            aria-controls={panelId}
            className={`h-11 md:h-8 px-2.5 rounded-lg text-xs flex items-center gap-1.5 active:scale-[0.96] spring-micro ${
              showColumns
                ? "bg-andros-border/60 text-andros-primary"
                : "text-andros-muted hover:text-andros-primary hover:bg-andros-border/40"
            }`}
          >
            <Columns3 className="w-3.5 h-3.5" aria-hidden="true" />
            Columnas
          </button>
        )}
      </div>

      {showColumns && !readOnly && (
        <div id={panelId} className="rounded-xl border border-andros-border bg-andros-canvas p-2.5 space-y-2">
          <div className="grid gap-1.5 md:grid-cols-2">
            {data.columns.map((column, index) => (
              <div key={index} className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={column.label}
                  maxLength={40}
                  aria-label={`Nombre de la columna ${columnLetter(index)}`}
                  onChange={(e) => patchBudgetColumn(node.id, index, { label: e.target.value })}
                  onBlur={(e) => {
                    if (!e.target.value.trim()) {
                      patchBudgetColumn(node.id, index, { label: `Columna ${columnLetter(index)}` });
                    }
                  }}
                  onKeyDown={(e) => e.stopPropagation()}
                  className={`${controlClass} bg-andros-card flex-1 min-w-0 px-2`}
                />
                <select
                  aria-label={`Formato de «${column.label}»`}
                  value={column.format}
                  onChange={(e) => patchBudgetColumn(node.id, index, { format: e.target.value as BudgetColumnFormat })}
                  className={`${controlClass} bg-andros-card px-1.5`}
                >
                  {BUDGET_FORMATS.map((format) => (
                    <option key={format.id} value={format.id}>
                      {format.label}
                    </option>
                  ))}
                </select>
                <label
                  className={`h-11 md:h-8 px-1 flex items-center gap-1 text-[11px] text-andros-muted ${
                    isNumericFormat(column.format) ? "" : "invisible"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={column.total}
                    onChange={(e) => patchBudgetColumn(node.id, index, { total: e.target.checked })}
                    className="accent-[var(--accent-fill)]"
                  />
                  Sumar
                </label>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <label className="flex items-center gap-1.5 text-[11px] text-andros-muted">
              Moneda
              <select
                value={data.currency}
                onChange={(e) => setBudgetCurrency(node.id, e.target.value)}
                className={`${controlClass} bg-andros-card px-2`}
              >
                {BUDGET_CURRENCIES.map((code) => (
                  <option key={code}>{code}</option>
                ))}
              </select>
            </label>
            <span className="flex-1" />
            <button
              type="button"
              onClick={() => removeLastBudgetColumn(node.id)}
              disabled={data.columns.length <= 1}
              className="h-11 md:h-8 px-2.5 rounded-lg text-xs text-andros-muted hover:text-andros-danger hover:bg-andros-border/40 disabled:opacity-40 active:scale-[0.96] spring-micro"
            >
              Quitar última columna
            </button>
            <button
              type="button"
              onClick={() => addBudgetColumn(node.id)}
              disabled={data.columns.length >= BUDGET_MAX_COLUMNS}
              className="h-11 md:h-8 px-2.5 rounded-lg text-xs text-andros-primary hover:bg-andros-border/40 disabled:opacity-40 flex items-center gap-1.5 active:scale-[0.96] spring-micro"
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              Columna
            </button>
          </div>
        </div>
      )}

      {/* Tabla */}
      <div
        className="rounded-xl border border-andros-border overflow-auto overscroll-contain"
        style={{ maxHeight: BUDGET_TABLE_MAX_HEIGHT }}
      >
        <table className="w-full border-separate border-spacing-0 text-xs">
          <caption className="sr-only">Presupuesto «{node.title}»</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky top-0 z-10 w-9 bg-andros-canvas border-b border-andros-border">
                <span className="sr-only">Fila</span>
              </th>
              {data.columns.map((column, index) => {
                const direction = view.sort?.column === index ? view.sort.direction : null;
                const Icon = direction === "asc" ? ArrowUp : ArrowDown;
                const numeric = isNumericFormat(column.format);
                return (
                  <th
                    key={index}
                    scope="col"
                    aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : "none"}
                    className="sticky top-0 z-10 bg-andros-canvas border-b border-l border-andros-border p-0"
                    // La primera columna se queda con el ancho sobrante.
                    style={index === 0 ? { minWidth: "9rem", width: "100%" } : { minWidth: COLUMN_WIDTH[column.format] }}
                  >
                    <button
                      type="button"
                      onClick={() => cycleSort(index)}
                      title={`Ordenar por «${column.label}» (solo en tu vista)`}
                      className={`pointer-events-auto w-full h-11 md:h-9 px-2 flex items-center gap-1 font-medium text-andros-muted hover:text-andros-primary spring-micro ${
                        numeric ? "justify-end" : ""
                      }`}
                    >
                      <span className="font-mono text-[10px]" aria-hidden="true">
                        {columnLetter(index)}
                      </span>
                      <span className="truncate text-andros-primary">{column.label}</span>
                      {direction && <Icon className="w-3 h-3 shrink-0 text-andros-accent-ink" aria-hidden="true" />}
                    </button>
                  </th>
                );
              })}
              {!readOnly && (
                <th scope="col" className="sticky top-0 z-10 w-9 bg-andros-canvas border-b border-andros-border">
                  <span className="sr-only">Quitar</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody
            onFocus={() => setFrozen((current) => current ?? sorted)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFrozen(null);
            }}
          >
            {rows.map((row) => {
              const empty = isRowEmpty(data, row);
              return (
                <tr key={row} className="group/row">
                  <th
                    scope="row"
                    className="px-1 text-center font-mono tabular-nums text-[10px] font-normal text-andros-muted border-b border-andros-border"
                  >
                    {row}
                  </th>
                  {data.columns.map((column, index) => {
                    const address = `${columnLetter(index)}${row}`;
                    return (
                      <td key={address} className="p-0 border-b border-l border-andros-border">
                        <SheetCellInput
                          nodeId={node.id}
                          address={address}
                          label={`${column.label}, fila ${row}`}
                          numeric={isNumericFormat(column.format)}
                          isHeader={false}
                          cell={data.gridCells[address]}
                          display={formatBudgetCell(cells[address], column, data.currency)}
                          placeholder={empty && index === 0 ? "Nueva partida" : undefined}
                          locked={!canFill || (fillOnly && Boolean(data.gridCells[address]?.raw.startsWith("=")))}
                        />
                      </td>
                    );
                  })}
                  {!readOnly && (
                    <td className="p-0 border-b border-andros-border text-center">
                      <button
                        type="button"
                        onClick={() => {
                          setFrozen(null);
                          removeBudgetRow(node.id, row);
                        }}
                        aria-label={`Quitar la fila ${row}`}
                        title="Quitar fila"
                        className="w-11 h-11 md:w-8 md:h-8 inline-flex items-center justify-center rounded-lg text-andros-muted hover:text-andros-danger pointer-fine:opacity-0 pointer-fine:group-hover/row:opacity-100 focus-visible:opacity-100 active:scale-[0.96] spring-micro"
                      >
                        <X className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </td>
                  )}
                </tr>
              );
            })}
            {rows.length === 0 && (
              <tr>
                <td colSpan={data.columns.length + 2} className="px-3 py-6 text-center text-andros-muted">
                  Ninguna partida coincide con el filtro.
                </td>
              </tr>
            )}
          </tbody>
          {hasTotals && (
            <tfoot className="sticky bottom-0">
              {visibleTotals && <TotalsRow label="Filtrado" totals={visibleTotals} trailing={!readOnly} />}
              <TotalsRow label="Total" totals={totals} trailing={!readOnly} strong />
            </tfoot>
          )}
        </table>
      </div>

      {fillOnly && (
        <p className="text-[11px] text-andros-muted">
          Puedes llenar los datos. Las columnas y las fórmulas solo las cambia quien edita la ficha.
        </p>
      )}

      {!readOnly && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => addBudgetRow(node.id)}
            disabled={data.rows >= BUDGET_MAX_ROWS}
            className="h-11 md:h-8 px-2.5 rounded-lg text-xs text-andros-muted hover:text-andros-primary hover:bg-andros-border/40 disabled:opacity-40 flex items-center gap-1.5 active:scale-[0.96] spring-micro"
          >
            <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            Fila
          </button>
          <p className="min-w-0 truncate text-[11px] text-andros-muted">
            Fórmulas: <code className="font-mono">=SUMA(E1:E9)</code> ·{" "}
            <code className="font-mono">=SI(F1&gt;=E1;&quot;Pagado&quot;;&quot;Pendiente&quot;)</code>
          </p>
        </div>
      )}
    </div>
  );
};

const TotalsRow: React.FC<{
  label: string;
  totals: ReturnType<typeof budgetTotals>;
  trailing: boolean;
  strong?: boolean;
}> = ({ label, totals, trailing, strong = false }) => {
  const cell = `bg-andros-canvas border-t border-andros-border px-2 h-9 whitespace-nowrap ${
    strong ? "font-semibold text-andros-primary" : "text-andros-muted"
  }`;
  return (
    <tr>
      <th scope="row" colSpan={2} className={`${cell} text-left`}>
        {label}
      </th>
      {totals.slice(1).map((total, i) => (
        <td
          key={i}
          className={`${cell} border-l text-right font-mono tabular-nums ${
            total && total.value === null ? "text-andros-danger" : ""
          }`}
        >
          {total?.text ?? ""}
        </td>
      ))}
      {trailing && <td className={cell} />}
    </tr>
  );
};
