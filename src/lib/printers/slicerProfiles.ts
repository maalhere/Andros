// ============================================================================
// ANDROS — PERFILES OFICIALES DE LAMINADO PARA LAS 21 IMPRESORAS
//
// Traduce «impresora + Rápido / Estándar / Fuerte + PLA / PETG / ABS» a los
// nombres EXACTOS de los perfiles que publican OrcaSlicer (comprobados en la
// 2.5.3) y PrusaSlicer (2.9.7). Temperaturas, velocidades, altura de capa y
// G-code de inicio son siempre los oficiales de la máquina; Andros solo cambia
// paredes, relleno, capas sólidas, soportes y borde.
//
// `null` = el fabricante no publica perfil (p. ej. ABS en la A1 Mini): se dice
// tal cual, nunca se sustituye por el de otra máquina. Módulo puro.
// ============================================================================

import type { SliceEngineId } from "../printer/slicerShared";
import type { MaterialId, PrintProfile, ProfileId } from "./registry";

/** Placas de OrcaSlicer (`curr_bed_type`): cada una tiene su temperatura en el filamento oficial. */
export type BuildPlate = "Textured PEI Plate" | "High Temp Plate";

export interface EngineMapping {
  /** Carpeta / archivo del fabricante dentro de los perfiles del laminador. */
  vendor: string;
  machine: string;
  /** `printer_model` que debe declarar el G-code resultante. */
  model: string;
  process: Record<ProfileId, string>;
  filament: Record<MaterialId, string | null>;
}

/**
 * Placa por defecto que publica OrcaSlicer para cada modelo («High Temp Plate» si
 * no declara ninguna). La CLI no la aplica sola: sin esto usa «Cool Plate» y calienta
 * mal la cama (comprobado: MK4S con PLA a 35 °C, Centauri Carbon con PETG a 0 °C).
 */
const TEXTURED_PEI = new Set([
  "creality-k2-se",
  "flashforge-adventurer-3",
  "creality-k1",
  "creality-k1-max",
  "bambu-a1-mini",
  "bambu-a1",
  "bambu-p1s",
  "bambu-x1c",
  "flashforge-adventurer-5m",
  "flashforge-adventurer-5m-pro",
  "elegoo-centauri-carbon",
]);

export function buildPlateFor(printerId: string): BuildPlate {
  return TEXTURED_PEI.has(printerId) ? "Textured PEI Plate" : "High Temp Plate";
}

/**
 * Ajustes de máquina para la CLI. Kobra 3: su perfil oficial excluye un marco de 2 mm
 * que la CLI lee como la cama entera (error -64); esta es la misma zona útil.
 */
const ORCA_MACHINE_ARGS: Readonly<Record<string, readonly string[]>> = {
  "anycubic-kobra-3": ["--printable-area", "2x2,253x2,253x253,2x253", "--bed-exclude-area", "0x0"],
};

/** Argumentos fijos de OrcaSlicer para una impresora (constantes, nunca de la web). */
export function orcaPrinterArgs(printerId: string): string[] {
  const extra = Object.prototype.hasOwnProperty.call(ORCA_MACHINE_ARGS, printerId) ? ORCA_MACHINE_ARGS[printerId] : [];
  return ["--curr-bed-type", buildPlateFor(printerId), ...extra];
}

export interface PrinterSlicing {
  /** Laminador propio de Andros: esta impresora no pasa por el motor CLI. */
  native: "flashforge-gx" | null;
  orcaslicer: EngineMapping;
  prusaslicer: EngineMapping | null;
}

type Processes = Record<ProfileId, string>;
type Filaments = Record<MaterialId, string | null>;

const proc = (fast: string, standard: string, strong: string = standard): Processes => ({ fast, standard, strong });
const fil = (pla: string, petg: string | null, abs: string | null): Filaments => ({ pla, petg, abs });

const creality = (machine: string, model: string, process: Processes, filament: Filaments): EngineMapping => ({
  vendor: "Creality",
  machine,
  model,
  process,
  filament,
});

const bambu = (model: string, tag: string, filament: Filaments): EngineMapping => ({
  vendor: "BBL",
  machine: `${model} 0.4 nozzle`,
  model,
  process: proc(`0.28mm Extra Draft @BBL ${tag}`, `0.20mm Standard @BBL ${tag}`, `0.20mm Strength @BBL ${tag}`),
  filament,
});

const ad5m = (model: string, tag: string): EngineMapping => ({
  vendor: "Flashforge",
  machine: `${model} 0.4 Nozzle`,
  model,
  process: proc(`0.24mm Draft @Flashforge ${tag} 0.4 Nozzle`, `0.20mm Standard @Flashforge ${tag} 0.4 Nozzle`),
  filament: fil("Generic PLA @Flashforge", "Generic PETG @Flashforge", "Generic ABS @Flashforge"),
});

const qidiOrca = (model: string, tag: string): EngineMapping => ({
  vendor: "Qidi",
  machine: `${model} 0.4 nozzle`,
  model,
  process: proc(`0.28mm Extra Draft @Qidi ${tag}`, `0.20mm Standard @Qidi ${tag}`),
  filament: fil(`Generic PLA @${model} 0.4 nozzle`, `Generic PETG @${model} 0.4 nozzle`, `Generic ABS @${model} 0.4 nozzle`),
});

const qidiPrusa = (model: string): EngineMapping => ({
  vendor: "QIDITechnology",
  machine: `${model} 0.4 nozzle`,
  model,
  process: proc(`0.24mm Quick @${model} 0.4 nozzle`, `0.20mm Fine @${model} 0.4 nozzle`, `0.20mm Strength @${model} 0.4 nozzle`),
  filament: fil(`Generic PLA @${model} 0.4 nozzle`, `Generic PETG @${model} 0.4 nozzle`, `Generic ABS @${model} 0.4 nozzle`),
});

const only = (orcaslicer: EngineMapping, prusaslicer: EngineMapping | null = null): PrinterSlicing => ({
  native: null,
  orcaslicer,
  prusaslicer,
});

const ENDER_V3_FILAMENT = fil(
  "Generic PLA @Creality Ender-3V3-all",
  "Generic PETG @Creality Ender-3V3-all",
  "Generic ABS @Creality Ender-3V3-all"
);
const K1_FILAMENT = fil("Generic PLA @Creality", "Generic PETG @Creality", "Generic ABS @Creality");

export const PRINTER_SLICING: Readonly<Record<string, PrinterSlicing>> = {
  "creality-k2-se": only(
    creality(
      "Creality K2 SE 0.4 nozzle",
      "Creality K2 SE",
      proc("0.24mm Standard @Creality K2 SE 0.4 nozzle", "0.20mm Standard @Creality K2 SE 0.4 nozzle"),
      fil("Generic PLA @K2 SE-all", "Generic PETG @K2 SE-all", "Generic ABS @K2 SE-all")
    )
  ),
  "flashforge-adventurer-3": {
    native: "flashforge-gx",
    orcaslicer: {
      vendor: "Flashforge",
      machine: "Flashforge Adventurer 3 Series 0.4 Nozzle",
      model: "Flashforge Adventurer 3 Series",
      process: proc("0.30mm Fast @Flashforge AD3 0.4 Nozzle", "0.20mm Standard @Flashforge AD3 0.4 Nozzle"),
      filament: fil("Flashforge PLA", "Flashforge PETG", "Flashforge ABS"),
    },
    prusaslicer: null,
  },
  "creality-k1": only(
    creality(
      "Creality K1 (0.4 nozzle)",
      "Creality K1",
      proc("0.24mm Draft @Creality K1 (0.4 nozzle)", "0.20mm Standard @Creality K1 (0.4 nozzle)"),
      K1_FILAMENT
    )
  ),
  "creality-k1-max": only(
    creality(
      "Creality K1 Max (0.4 nozzle)",
      "Creality K1 Max",
      proc("0.24mm Draft @Creality K1Max (0.4 nozzle)", "0.20mm Standard @Creality K1Max (0.4 nozzle)"),
      K1_FILAMENT
    )
  ),
  "creality-ender-3-v3-se": only(
    creality(
      "Creality Ender-3 V3 SE 0.4 nozzle",
      "Creality Ender-3 V3 SE",
      proc("0.24mm Draft @Creality Ender3V3SE 0.4", "0.20mm Standard @Creality Ender3V3SE 0.4"),
      { ...ENDER_V3_FILAMENT, petg: "Generic PETG @Ender-3 V3 SE-all" }
    )
  ),
  "creality-ender-3-v3-ke": only(
    creality(
      "Creality Ender-3 V3 KE 0.4 nozzle",
      "Creality Ender-3 V3 KE",
      proc("0.24mm Draft @Creality Ender3V3KE", "0.20mm Standard @Creality Ender3V3KE"),
      ENDER_V3_FILAMENT
    )
  ),
  "bambu-a1-mini": only(bambu("Bambu Lab A1 mini", "A1M", fil("Generic PLA @BBL A1M", "Generic PETG @BBL A1M", null))),
  "bambu-a1": only(bambu("Bambu Lab A1", "A1", fil("Generic PLA @BBL A1", "Generic PETG @BBL A1", "Generic ABS @BBL A1"))),
  "bambu-p1s": only(bambu("Bambu Lab P1S", "X1C", fil("Generic PLA", "Generic PETG", "Generic ABS"))),
  "bambu-x1c": only(bambu("Bambu Lab X1 Carbon", "X1C", fil("Generic PLA", "Generic PETG", "Generic ABS"))),
  "flashforge-adventurer-5m": only(ad5m("Flashforge Adventurer 5M", "AD5M")),
  "flashforge-adventurer-5m-pro": only(ad5m("Flashforge Adventurer 5M Pro", "AD5M Pro")),
  "prusa-mk4s": only(
    {
      vendor: "Prusa",
      machine: "Prusa MK4S 0.4 nozzle",
      model: "Prusa MK4S",
      process: proc("0.20mm SPEED @MK4S 0.4", "0.20mm SPEED @MK4S 0.4", "0.20mm STRUCTURAL @MK4S 0.4"),
      filament: fil("Generic PLA @Prusa MK4S", "Generic PETG @Prusa MK4S", "Generic ABS @Prusa MK4S"),
    },
    {
      vendor: "PrusaResearch",
      machine: "Original Prusa MK4S 0.4 nozzle",
      model: "MK4S",
      process: proc("0.20mm SPEED @MK4S 0.4", "0.20mm SPEED @MK4S 0.4", "0.20mm STRUCTURAL @MK4S 0.4"),
      filament: fil("Generic PLA @MK4S", "Generic PETG @MK4S", "Generic ABS @MK4S"),
    }
  ),
  "prusa-core-one": only(
    {
      vendor: "Prusa",
      machine: "Prusa CORE One 0.4 nozzle",
      model: "Prusa CORE One",
      process: proc("0.20mm SPEED @CORE One 0.4", "0.20mm SPEED @CORE One 0.4", "0.20mm STRUCTURAL @CORE One 0.4"),
      filament: fil("Generic PLA @Prusa CORE One", "Generic PETG @Prusa CORE One", "Generic ABS @Prusa CORE One"),
    },
    {
      vendor: "PrusaResearch",
      machine: "Prusa CORE One 0.4 nozzle",
      model: "COREONE",
      process: proc("0.20mm SPEED @COREONE 0.4", "0.20mm BALANCED @COREONE 0.4", "0.20mm STRUCTURAL @COREONE 0.4"),
      filament: fil("Generic PLA @COREONE", "Generic PETG @COREONE", "Generic ABS @COREONE"),
    }
  ),
  // Perfil MINI clásico (no Input Shaper): funciona con cualquier firmware de la MINI+.
  "prusa-mini-plus": only(
    {
      vendor: "Prusa",
      machine: "Prusa MINI 0.4 nozzle",
      model: "Prusa MINI",
      process: proc("0.20mm Standard @MINI", "0.20mm Standard @MINI"),
      filament: fil("Generic PLA @Prusa", "Generic PETG @Prusa", "Generic ABS @Prusa"),
    },
    {
      vendor: "PrusaResearch",
      machine: "Original Prusa MINI & MINI+",
      model: "MINI",
      process: proc("0.25mm DRAFT @MINI", "0.20mm SPEED @MINI", "0.20mm QUALITY @MINI"),
      filament: fil("Generic PLA", "Generic PETG @MINI", "Generic ABS @MINI"),
    }
  ),
  "anycubic-kobra-3": only({
    vendor: "Anycubic",
    machine: "Anycubic Kobra 3 0.4 nozzle",
    model: "Anycubic Kobra 3",
    process: proc("0.28mm SuperDraft @Anycubic Kobra 3 0.4 nozzle", "0.20mm Standard @Anycubic Kobra 3 0.4 nozzle"),
    filament: fil("Generic PLA @Anycubic", "Generic PETG @Anycubic", "Generic ABS @Anycubic Kobra 3 0.4 nozzle"),
  }),
  "anycubic-kobra-s1": only({
    vendor: "Anycubic",
    machine: "Anycubic Kobra S1 0.4 nozzle",
    model: "Anycubic Kobra S1",
    process: proc("0.20mm Standard @Anycubic Kobra S1 0.4 nozzle", "0.20mm Standard @Anycubic Kobra S1 0.4 nozzle"),
    filament: fil(
      "Anycubic PLA @Anycubic Kobra S1 0.4 nozzle",
      "Anycubic PETG @Anycubic Kobra S1 0.4 nozzle",
      "Anycubic ABS @Anycubic Kobra S1 0.4 nozzle"
    ),
  }),
  "elegoo-neptune-4-pro": only({
    vendor: "Elegoo",
    machine: "Elegoo Neptune 4 Pro 0.4 nozzle",
    model: "Elegoo Neptune 4 Pro",
    process: proc(
      "0.28mm Extra Draft @Elegoo N4Pro 0.4 nozzle",
      "0.20mm Standard @Elegoo N4Pro 0.4 nozzle",
      "0.20mm Strength @Elegoo N4Pro 0.4 nozzle"
    ),
    filament: fil("Generic PLA @Elegoo", "Generic PETG @Elegoo", "Generic ABS @Elegoo"),
  }),
  "elegoo-centauri-carbon": only({
    vendor: "Elegoo",
    machine: "Elegoo Centauri Carbon 0.4 nozzle",
    model: "Elegoo Centauri Carbon",
    process: proc(
      "0.28mm Extra Draft @Elegoo CC 0.4 nozzle",
      "0.20mm Standard @Elegoo CC 0.4 nozzle",
      "0.20mm Strength @Elegoo CC 0.4 nozzle"
    ),
    filament: fil("Generic PLA @Elegoo Centauri", "Elegoo PETG @ECC", "Generic ABS @Elegoo Centauri"),
  }),
  "qidi-q1-pro": only(qidiOrca("Qidi Q1 Pro", "Q1 Pro"), qidiPrusa("Q1 Pro")),
  "qidi-plus4": only(qidiOrca("Qidi X-Plus 4", "XPlus4"), qidiPrusa("X-Plus 4")),
};

export function getPrinterSlicing(printerId: string): PrinterSlicing | null {
  return Object.prototype.hasOwnProperty.call(PRINTER_SLICING, printerId) ? PRINTER_SLICING[printerId] : null;
}

/** Motores que saben laminar para esta impresora, el preferido primero. */
export function enginesForPrinter(printerId: string): SliceEngineId[] {
  const slicing = getPrinterSlicing(printerId);
  if (!slicing || slicing.native) return [];
  return slicing.prusaslicer ? ["prusaslicer", "orcaslicer"] : ["orcaslicer"];
}

/** Nombres con los que un G-code oficial declara esta impresora. */
export function officialGcodeModels(printerId: string): string[] {
  const slicing = getPrinterSlicing(printerId);
  if (!slicing) return [];
  return [slicing.orcaslicer.model, slicing.prusaslicer?.model].filter((m): m is string => Boolean(m));
}

export interface ResolvedSlicing {
  vendor: string;
  machine: string;
  model: string;
  process: string;
  filament: string;
}

/** Perfiles oficiales de una combinación, o `null` si el fabricante no la publica. */
export function resolveSlicing(
  printerId: string,
  engine: SliceEngineId,
  profile: ProfileId,
  material: MaterialId
): ResolvedSlicing | null {
  const mapping = getPrinterSlicing(printerId)?.[engine];
  const filament = mapping?.filament[material];
  if (!mapping || !filament) return null;
  return {
    vendor: mapping.vendor,
    machine: mapping.machine,
    model: mapping.model,
    process: mapping.process[profile],
    filament,
  };
}

export interface SliceToggles {
  support: boolean;
  brim: boolean;
}

/** Cambios de Andros sobre el proceso oficial (claves de OrcaSlicer). */
export function orcaProcessOverrides(
  profile: PrintProfile,
  { support, brim }: SliceToggles
): Record<string, string | string[]> {
  return {
    wall_loops: String(profile.wallCount),
    top_shell_layers: String(profile.topBottomLayers),
    bottom_shell_layers: String(profile.topBottomLayers),
    sparse_infill_density: `${profile.infillPercent}%`,
    sparse_infill_pattern: profile.infillPattern,
    enable_support: support ? "1" : "0",
    ...(support ? { support_type: "tree(auto)", support_style: "default" } : {}),
    brim_type: brim ? "outer_only" : "no_brim",
    ...(brim ? { brim_width: "5" } : {}),
    // Un perfil nunca puede lanzar programas del equipo.
    post_process: [],
  };
}

/** Cambios de Andros sobre el perfil oficial (claves de PrusaSlicer). */
export function prusaPrintOverrides(profile: PrintProfile, { support, brim }: SliceToggles): Record<string, string> {
  return {
    perimeters: String(profile.wallCount),
    top_solid_layers: String(profile.topBottomLayers),
    bottom_solid_layers: String(profile.topBottomLayers),
    fill_density: `${profile.infillPercent}%`,
    fill_pattern: profile.infillPattern,
    support_material: support ? "1" : "0",
    support_material_auto: support ? "1" : "0",
    ...(support ? { support_material_style: "organic" } : {}),
    brim_type: brim ? "outer_only" : "no_brim",
    ...(brim ? { brim_width: "5" } : {}),
    // Texto plano: Andros lee los metadatos y Moonraker espera .gcode.
    binary_gcode: "0",
  };
}
