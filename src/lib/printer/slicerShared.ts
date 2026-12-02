// ============================================================================
// ANDROS — CONTRATO DEL MOTOR DE LAMINADO (web ↔ Andros Desktop)
// Tipos y textos que comparten el diálogo de impresión, el puente de Windows y
// el núcleo del motor. Módulo puro y ligero.
// ============================================================================

export type SliceEngineId = "orcaslicer" | "prusaslicer";

/** Pasos que ve la persona mientras se lamina. */
export type SliceStageId = "mesh" | "layers" | "gcode" | "sending";

export const SLICE_STAGES: { id: SliceStageId; label: string }[] = [
  { id: "mesh", label: "Preparando malla" },
  { id: "layers", label: "Calculando soportes y capas" },
  { id: "gcode", label: "Generando G-code" },
  { id: "sending", label: "Enviando a impresora" },
];

/** Lo único que la web puede pedir: identificadores de lista cerrada, nunca rutas ni argumentos. */
export interface SliceRequest {
  jobId: string;
  printerId: string;
  profile: "fast" | "standard" | "strong";
  material: "pla" | "petg" | "abs";
  support: boolean;
  brim: boolean;
}

export interface SliceProgress {
  jobId: string;
  stage: SliceStageId;
  /** 0..100 si el laminador lo informa; null si no. */
  percent: number | null;
}

export interface GcodeMetadata {
  printerModel: string | null;
  printTimeSec: number | null;
  filamentGrams: number | null;
  filamentMeters: number | null;
  layers: number | null;
  layerHeightMm: number | null;
}

export interface SliceResult {
  ok: boolean;
  error?: string;
  cancelled?: boolean;
  /** Ningún motor compatible con esta impresora está instalado. */
  notInstalled?: boolean;
  engine?: SliceEngineId;
  data?: Uint8Array<ArrayBuffer>;
  metadata?: GcodeMetadata;
}

export interface SliceEngineInfo {
  id: SliceEngineId;
  name: string;
  installed: boolean;
}

export interface SliceEngineInstallResult {
  ok: boolean;
  error?: string;
  /** No hay instalador automático en este equipo: se abrió la página oficial. */
  openedDownloadPage?: boolean;
}
