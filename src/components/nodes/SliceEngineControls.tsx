"use client";

import React from "react";
import { CheckCircle2, Circle, Download, ExternalLink, LoaderCircle, MonitorDown, X } from "lucide-react";
import { SLICE_STAGES, type GcodeMetadata, type SliceStageId } from "@/lib/printer/slicerShared";

// ============================================================================
// CONTROLES DEL MOTOR DE LAMINADO (Andros Desktop)
// Interruptores, progreso por pasos, resumen del G-code y asistente de
// instalación. Sin lógica: todo lo decide Print3DModal.
// ============================================================================

export function EngineSwitch({
  label,
  hint,
  enabled,
  onChange,
  disabled,
}: {
  label: string;
  hint: string;
  enabled: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={enabled}
      disabled={disabled}
      onClick={() => onChange(!enabled)}
      className="min-h-[44px] w-full px-3 py-2 rounded-xl border border-andros-border bg-andros-canvas flex items-center gap-2.5 text-left hover:border-andros-accent active:scale-[0.96] spring-micro disabled:opacity-50 disabled:pointer-events-none"
    >
      <span
        aria-hidden
        className={`relative shrink-0 w-9 h-5 rounded-full transition-colors motion-reduce:transition-none ${
          enabled ? "bg-andros-success" : "bg-andros-border-active"
        }`}
      >
        <span
          className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform motion-reduce:transition-none ${
            enabled ? "translate-x-4" : ""
          }`}
        />
      </span>
      <span className="flex-1 min-w-0">
        <span className="block text-xs font-medium text-andros-primary">{label}</span>
        <span className="block text-[11px] text-andros-muted">{hint}</span>
      </span>
    </button>
  );
}

/** Pasos en vivo. «Enviando a impresora» solo aparece si de verdad se va a enviar. */
export function SliceStageList({
  stage,
  percent,
  willSend,
  onCancel,
}: {
  stage: SliceStageId;
  percent: number | null;
  willSend: boolean;
  onCancel: (() => void) | null;
}) {
  const stages = SLICE_STAGES.filter((s) => willSend || s.id !== "sending");
  const current = stages.findIndex((s) => s.id === stage);
  return (
    <div className="rounded-2xl border border-andros-border bg-andros-canvas px-4 py-3 space-y-2">
      <p role="status" className="sr-only">
        {stages[current]?.label}
      </p>
      <ol className="space-y-1.5 text-xs">
        {stages.map((s, i) => (
          <li
            key={s.id}
            aria-current={i === current ? "step" : undefined}
            className={`flex items-center gap-2 ${i === current ? "font-semibold text-andros-primary" : "text-andros-muted"}`}
          >
            {i < current ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-andros-success" />
            ) : i === current ? (
              <LoaderCircle className="w-4 h-4 shrink-0 animate-spin motion-reduce:animate-none text-andros-accent-ink" />
            ) : (
              <Circle className="w-4 h-4 shrink-0" />
            )}
            <span className="flex-1">{s.label}</span>
            {i === current && percent !== null && s.id !== "sending" && (
              <span className="font-mono tabular-nums">{Math.round(percent)} %</span>
            )}
          </li>
        ))}
      </ol>
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 text-xs font-semibold text-andros-accent-ink hover:underline"
        >
          <X className="w-3.5 h-3.5" /> Cancelar laminado
        </button>
      )}
    </div>
  );
}

function formatTime(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const h = Math.floor(minutes / 60);
  return h > 0 ? `${h} h ${minutes % 60} min` : `${minutes} min`;
}

/** Resumen del G-code: solo los datos que trae el archivo. */
export function SlicedSummary({
  fileName,
  metadata,
  onDownload,
}: {
  fileName: string;
  metadata: GcodeMetadata;
  onDownload: () => void;
}) {
  const rows: { label: string; value: string }[] = [];
  if (metadata.printTimeSec !== null) rows.push({ label: "Tiempo estimado", value: formatTime(metadata.printTimeSec) });
  if (metadata.filamentGrams !== null) {
    const meters = metadata.filamentMeters !== null ? ` · ${metadata.filamentMeters.toFixed(2)} m` : "";
    rows.push({ label: "Filamento", value: `${metadata.filamentGrams.toFixed(1)} g${meters}` });
  }
  if (metadata.layers !== null) {
    const height = metadata.layerHeightMm !== null ? ` de ${metadata.layerHeightMm.toFixed(2)} mm` : "";
    rows.push({ label: "Capas", value: `${metadata.layers}${height}` });
  }
  return (
    <div className="rounded-2xl border border-andros-border bg-andros-canvas p-4 space-y-3">
      <p className="text-sm font-semibold text-andros-primary flex items-center gap-2 min-w-0">
        <CheckCircle2 className="w-4 h-4 shrink-0 text-andros-success" /> <span className="truncate">{fileName} está laminado</span>
      </p>
      {rows.length > 0 && (
        <dl className="space-y-1.5 text-xs">
          {rows.map((row) => (
            <div key={row.label} className="flex justify-between gap-3">
              <dt className="text-andros-muted">{row.label}</dt>
              <dd className="text-andros-primary font-medium text-right font-mono tabular-nums">{row.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <button
        type="button"
        onClick={onDownload}
        className="w-full min-h-[44px] px-3 rounded-xl border border-andros-border-active bg-andros-card text-andros-primary text-sm font-semibold flex items-center justify-center gap-2 hover:border-andros-accent active:scale-[0.96] spring-micro"
      >
        <Download className="w-4 h-4 shrink-0 text-andros-accent-ink" /> Descargar G-code
      </button>
    </div>
  );
}

/** El motor no está en este equipo: instalar en 1 clic o seguir con el flujo clásico. */
export function EngineInstallCard({
  engineName,
  installing,
  error,
  onInstall,
  onRecheck,
  onOpenPage,
}: {
  engineName: string;
  installing: boolean;
  error: string | null;
  onInstall: () => void;
  onRecheck: () => void;
  onOpenPage: () => void;
}) {
  return (
    <section aria-label="Instalar el motor de laminado" className="rounded-2xl border border-andros-border bg-andros-canvas p-4 space-y-3">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold text-andros-primary">Imprime en 1 clic desde Andros</h3>
        <p className="text-xs leading-relaxed text-andros-muted">
          Falta {engineName}, el laminador gratuito y de código abierto que Andros usa en segundo plano. Se instala con el
          instalador de paquetes de Windows (winget); al pulsar aceptas su licencia AGPL-3.0 y las condiciones de winget. Windows
          puede pedirte permiso.
        </p>
      </div>
      <button
        type="button"
        onClick={onInstall}
        disabled={installing}
        className="w-full min-h-[48px] px-4 rounded-xl bg-andros-accent-fill text-white text-sm font-semibold flex items-center justify-center gap-2 hover:opacity-95 active:scale-[0.96] spring-micro disabled:opacity-80"
      >
        {installing ? (
          <LoaderCircle className="w-4 h-4 animate-spin motion-reduce:animate-none" />
        ) : (
          <MonitorDown className="w-4 h-4" />
        )}
        {installing ? "Instalando… puede tardar unos minutos" : `Instalar ${engineName}`}
      </button>
      {error && (
        <p role="alert" className="text-xs leading-relaxed text-andros-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <button
          type="button"
          onClick={onRecheck}
          disabled={installing}
          className="min-h-[44px] md:min-h-0 text-xs font-semibold text-andros-accent-ink hover:underline disabled:opacity-60"
        >
          Ya lo instalé
        </button>
        <button
          type="button"
          onClick={onOpenPage}
          className="min-h-[44px] md:min-h-0 inline-flex items-center gap-1 text-xs font-semibold text-andros-accent-ink hover:underline"
        >
          <ExternalLink className="w-3.5 h-3.5" /> Página oficial
        </button>
      </div>
    </section>
  );
}
