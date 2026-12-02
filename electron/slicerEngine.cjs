// ============================================================================
// ANDROS — MOTOR DE LAMINADO EN SEGUNDO PLANO (OrcaSlicer / PrusaSlicer por CLI)
//
//   · Detecta el laminador en las carpetas estándar de Windows o en
//     resources/slicer/ de Andros Desktop y lo ejecuta sin ventana con
//     child_process.execFile (sin shell):
//       OrcaSlicer  → --slice 0 --outputdir  (no tiene --export-gcode: con
//                     --slice escribe plate_1.gcode en la carpeta de salida)
//       PrusaSlicer → --export-gcode --output
//   · Perfiles: los oficiales instalados con el propio laminador (mapa de las 21
//     impresoras en src/lib/printers/slicerProfiles.ts). Según la versión:
//       JSON en disco → se aplanan aquí (herencia + plantillas).
//       Caché .opc    → carpeta de datos aislada con perfiles que heredan del
//                       oficial por su nombre.
//       .ini          → se aplanan aquí (PrusaSlicer).
//   · Seguridad: la web solo manda identificadores de lista cerrada y los bytes
//     de un STL binario (nunca rutas, argumentos ni un .3mf, que puede traer
//     scripts `post_process`). Cada trabajo vive en una carpeta temporal propia
//     que se borra al terminar; toda ruta se comprueba tras resolver enlaces.
//
// Sin dependencias de Electron: scripts/verify-printers.ts lo prueba en Node.
// ============================================================================

const { execFile } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const core = require("./generated/slicer.cjs");

const MAX_STL_BYTES = 128 * 1024 * 1024;
const MAX_GCODE_BYTES = 128 * 1024 * 1024;
const MAX_PROFILE_BYTES = 32 * 1024 * 1024;
const SLICE_TIMEOUT_MS = 15 * 60 * 1000;
const INSTALL_TIMEOUT_MS = 20 * 60 * 1000;
const MAX_INHERIT_DEPTH = 24;
const JOB_ID = /^[A-Za-z0-9-]{8,64}$/;
const ORCA_LIBRARY = "OrcaFilamentLibrary";
const PRESET_VERSION = "2.3.0.0";

const ENGINES = {
  orcaslicer: {
    name: "OrcaSlicer",
    wingetId: "SoftFever.OrcaSlicer",
    downloadUrl: "https://github.com/OrcaSlicer/OrcaSlicer/releases/latest",
    relative: [["OrcaSlicer", "orca-slicer.exe"], ["orca-slicer.exe"]],
  },
  prusaslicer: {
    name: "PrusaSlicer",
    wingetId: "Prusa3D.PrusaSlicer",
    downloadUrl: "https://www.prusa3d.com/page/prusaslicer_424/",
    // La variante «console» es la CLI: no abre ventana y espera a terminar.
    relative: [["Prusa3D", "PrusaSlicer", "prusa-slicer-console.exe"], ["PrusaSlicer", "prusa-slicer-console.exe"]],
  },
};

class SliceError extends Error {}

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

// ---------------------------------------------------------------------------
// Rutas seguras
// ---------------------------------------------------------------------------

/** `child` está estrictamente dentro de `parent` (comparación léxica). */
function isPathInside(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel !== "" && !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${path.sep}`);
}

/** Une `parts` a `base` y rechaza cualquier escape («..», rutas absolutas, flujos ADS, NUL, enlaces). */
function resolveInside(base, ...parts) {
  for (const part of parts) {
    if (typeof part !== "string" || part === "" || part.includes("\0") || /[:*?"<>|;]/.test(part) || path.isAbsolute(part)) {
      throw new SliceError("Ruta no permitida.");
    }
  }
  const target = path.resolve(base, ...parts);
  if (!isPathInside(target, base)) throw new SliceError("Ruta no permitida.");
  if (fs.existsSync(target) && !isPathInside(fs.realpathSync(target), fs.realpathSync(base))) {
    throw new SliceError("Ruta no permitida.");
  }
  return target;
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

function readCapped(file, max) {
  if (fs.statSync(file).size > max) throw new SliceError("Un archivo supera el tamaño permitido.");
  return fs.readFileSync(file);
}

// ---------------------------------------------------------------------------
// Detección
// ---------------------------------------------------------------------------

/** Carpetas base donde puede estar instalado un laminador (lista cerrada). */
function engineRoots({ env = process.env, resourcesDirs = [] } = {}) {
  return [
    ...resourcesDirs.map((dir) => dir && path.join(dir, "slicer")),
    env.ProgramFiles,
    env["ProgramFiles(x86)"],
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, "Programs"),
  ].filter((dir) => typeof dir === "string" && path.isAbsolute(dir));
}

/** Ejecutable del motor, o `null`. Un enlace que salga de su carpeta base no vale. */
function findEngineExe(id, options = {}) {
  if (!own(ENGINES, id)) return null;
  for (const root of engineRoots(options)) {
    for (const parts of ENGINES[id].relative) {
      try {
        const exe = resolveInside(root, ...parts);
        if (isFile(exe)) return exe;
      } catch {
        // Fuera de la carpeta base: se ignora.
      }
    }
  }
  return null;
}

/** Solo { id, name, installed }: la web nunca recibe rutas del disco. */
function detectEngines(options = {}) {
  return Object.keys(ENGINES).map((id) => ({ id, name: ENGINES[id].name, installed: Boolean(findEngineExe(id, options)) }));
}

// ---------------------------------------------------------------------------
// Petición y pieza
// ---------------------------------------------------------------------------

/** Petición validada (lista cerrada), o lanza SliceError. */
function parseRequest(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  if (typeof r.jobId !== "string" || !JOB_ID.test(r.jobId)) throw new SliceError("Trabajo no válido.");
  const printer = typeof r.printerId === "string" ? core.getPrinter(r.printerId) : null;
  const slicing = printer && core.getPrinterSlicing(printer.id);
  if (!printer || !slicing) throw new SliceError("Impresora no soportada.");
  if (slicing.native) throw new SliceError("Esta impresora se lamina con su propio flujo en Andros.");
  if (!["fast", "standard", "strong"].includes(r.profile)) throw new SliceError("Perfil no válido.");
  if (!["pla", "petg", "abs"].includes(r.material)) throw new SliceError("Material no válido.");
  if (typeof r.support !== "boolean" || typeof r.brim !== "boolean") throw new SliceError("Opciones no válidas.");
  return { jobId: r.jobId, printer, profile: r.profile, material: r.material, support: r.support, brim: r.brim };
}

/** STL binario exacto (84 + 50·n bytes): lo genera Andros a partir de la pieza. */
function assertBinaryStl(data) {
  if (!(data instanceof Uint8Array) || data.byteLength < 134) throw new SliceError("La pieza está vacía.");
  if (data.byteLength > MAX_STL_BYTES) throw new SliceError("La pieza supera 128 MB.");
  const triangles = new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(80, true);
  if (data.byteLength !== 84 + triangles * 50) throw new SliceError("La pieza no es un STL válido.");
}

// ---------------------------------------------------------------------------
// Perfiles de OrcaSlicer
// ---------------------------------------------------------------------------

const MANIFEST_LISTS = { machine: "machine_list", process: "process_list", filament: "filament_list" };
const META_KEYS = new Set(["inherits", "include", "instantiation", "setting_id", "renamed_from", "post_process"]);

function missingProfile(engine, name) {
  return new SliceError(
    `${ENGINES[engine].name} no trae el perfil oficial «${name}». Actualízalo a la última versión y vuelve a intentarlo.`
  );
}

/** Perfil oficial con su herencia y plantillas resueltas (instalaciones con JSON en disco). */
function flattenOrcaPreset(profilesDir, vendor, type, name, cache = new Map()) {
  const manifest = (id) => {
    if (cache.has(id)) return cache.get(id);
    const file = resolveInside(profilesDir, `${id}.json`);
    const data = isFile(file) ? JSON.parse(readCapped(file, MAX_PROFILE_BYTES).toString("utf8")) : null;
    cache.set(id, data);
    return data;
  };
  const load = (presetName) => {
    for (const id of type === "filament" ? [vendor, ORCA_LIBRARY] : [vendor]) {
      const list = manifest(id)?.[MANIFEST_LISTS[type]];
      const entry = Array.isArray(list) ? list.find((item) => item?.name === presetName) : null;
      if (!entry) continue;
      // sub_path viene de un archivo: no puede salir de la carpeta del fabricante.
      const file = resolveInside(resolveInside(profilesDir, id), ...String(entry.sub_path).split(/[\\/]+/));
      if (isFile(file)) return JSON.parse(readCapped(file, MAX_PROFILE_BYTES).toString("utf8"));
    }
    throw missingProfile("orcaslicer", presetName);
  };
  const resolve = (presetName, depth) => {
    if (depth > MAX_INHERIT_DEPTH) throw new SliceError("Los perfiles del laminador tienen una herencia circular.");
    const preset = load(presetName);
    const base = preset.inherits ? resolve(String(preset.inherits), depth + 1) : {};
    // Mismo orden que OrcaSlicer: padre → plantillas → claves propias.
    const includes = Array.isArray(preset.include) ? preset.include : preset.include ? [preset.include] : [];
    for (const include of includes) Object.assign(base, resolve(String(include), depth + 1));
    return Object.assign(base, preset);
  };
  const flat = {};
  for (const [key, value] of Object.entries(resolve(name, 0))) if (!META_KEYS.has(key)) flat[key] = value;
  return { ...flat, type, name, from: "system" };
}

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 1));
  return file;
}

/** Escribe los 3 perfiles del trabajo y devuelve sus rutas + la carpeta de datos aislada. */
function writeOrcaPresets({ exe, work, resolved, overrides }) {
  const profilesDir = path.join(path.dirname(exe), "resources", "profiles");
  const datadir = resolveInside(work, "data");
  const names = { machine: resolved.machine, process: resolved.process, filament: resolved.filament };
  const files = {};

  if (isFile(path.join(profilesDir, `${resolved.vendor}.json`))) {
    fs.mkdirSync(datadir, { recursive: true });
    const cache = new Map();
    for (const type of ["machine", "process", "filament"]) {
      const flat = flattenOrcaPreset(profilesDir, resolved.vendor, type, names[type], cache);
      files[type] = writeJson(resolveInside(work, "presets", `${type}.json`), type === "process" ? { ...flat, ...overrides } : flat);
    }
    return { datadir, files };
  }

  // Versiones que publican los perfiles como caché (.opc): el propio laminador
  // resuelve la herencia, siempre que el perfil viva en su carpeta de datos.
  if (!isFile(path.join(profilesDir, `${resolved.vendor}.opc`))) throw missingProfile("orcaslicer", resolved.machine);
  const system = resolveInside(datadir, "system");
  fs.mkdirSync(system, { recursive: true });
  for (const id of [resolved.vendor, ORCA_LIBRARY]) {
    const source = path.join(profilesDir, `${id}.opc`);
    if (isFile(source)) fs.copyFileSync(source, resolveInside(system, `${id}.opc`));
  }
  const settingsId = { machine: "printer_settings_id", process: "print_settings_id", filament: "filament_settings_id" };
  for (const type of ["machine", "process", "filament"]) {
    const name = `Andros ${type}`;
    files[type] = writeJson(resolveInside(datadir, "user", "default", type, `${name}.json`), {
      type,
      name,
      from: "User",
      version: PRESET_VERSION,
      inherits: names[type],
      [settingsId[type]]: type === "filament" ? [name] : name,
      ...(type === "process" ? overrides : {}),
    });
  }
  return { datadir, files };
}

function orcaArgs({ datadir, files, output, model, log, printerArgs }) {
  return [
    "--datadir", datadir,
    "--arrange", "1",
    "--orient", "0",
    "--load-settings", `${files.machine};${files.process}`,
    "--load-filaments", files.filament,
    ...printerArgs,
    "--slice", "0",
    // En Windows no escribe el avance en la salida estándar: va al registro, que
    // se lee en vivo y se borra con el trabajo (nivel 4 = incluye porcentajes).
    "--debug", "4",
    "--logfile", log,
    "--outputdir", output,
    model,
  ];
}

// ---------------------------------------------------------------------------
// Perfiles de PrusaSlicer (.ini)
// ---------------------------------------------------------------------------

const INI_META = /^(inherits|renamed_from|compatible_(printers|prints)(_condition)?|default_(print|filament|sla_print|sla_material)_profile|post_process|alias)$/;

/** Secciones `[tipo:Nombre]` → Map de clave → valor. */
function parsePrusaBundle(text) {
  const sections = new Map();
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*[;#]/.test(line)) continue;
    const header = /^\[([a-z_]+):(.+)\]\s*$/.exec(line);
    if (header) {
      current = new Map();
      sections.set(`${header[1]}:${header[2]}`, current);
      continue;
    }
    if (/^\[/.test(line)) {
      current = null;
      continue;
    }
    const pair = current && /^([A-Za-z0-9_]+)\s*=\s?(.*)$/.exec(line);
    if (pair) current.set(pair[1], pair[2].trimEnd());
  }
  return sections;
}

function flattenPrusaPreset(sections, type, name, depth = 0) {
  if (depth > MAX_INHERIT_DEPTH) throw new SliceError("Los perfiles del laminador tienen una herencia circular.");
  const section = sections.get(`${type}:${name}`);
  if (!section) throw missingProfile("prusaslicer", name);
  const out = {};
  for (const parent of (section.get("inherits") ?? "").split(";").map((p) => p.trim()).filter(Boolean)) {
    Object.assign(out, flattenPrusaPreset(sections, type, parent, depth + 1));
  }
  for (const [key, value] of section) if (!INI_META.test(key)) out[key] = value;
  return out;
}

function writePrusaConfig({ exe, work, resolved, overrides }) {
  const profilesDir = path.join(path.dirname(exe), "resources", "profiles");
  const file = resolveInside(profilesDir, `${resolved.vendor}.ini`);
  if (!isFile(file)) throw missingProfile("prusaslicer", resolved.machine);
  const sections = parsePrusaBundle(readCapped(file, MAX_PROFILE_BYTES).toString("utf8"));
  const config = {
    ...flattenPrusaPreset(sections, "printer", resolved.machine),
    ...flattenPrusaPreset(sections, "filament", resolved.filament),
    ...flattenPrusaPreset(sections, "print", resolved.process),
    ...overrides,
    printer_settings_id: resolved.machine,
    print_settings_id: resolved.process,
    filament_settings_id: `"${resolved.filament}"`,
  };
  const datadir = resolveInside(work, "data");
  fs.mkdirSync(datadir, { recursive: true });
  const target = resolveInside(work, "config.ini");
  fs.writeFileSync(target, `${Object.entries(config).map(([key, value]) => `${key} = ${value}`).join("\n")}\n`);
  return { datadir, config: target };
}

function prusaArgs({ datadir, config, output, model }) {
  return ["--datadir", datadir, "--load", config, "--export-gcode", "--output", path.join(output, "plate_1.gcode"), model];
}

// ---------------------------------------------------------------------------
// Progreso
// ---------------------------------------------------------------------------

/** «percent=42, …, message=…» (OrcaSlicer) o «42 => …» (PrusaSlicer). */
function parseProgressLine(line) {
  const orca = /\bpercent=(\d{1,3})\b.*?(?:\bmessage=([^,]*))?/.exec(line);
  const prusa = /^\s*(\d{1,3})\s*%?\s*=>\s*(.*)$/.exec(line);
  const match = prusa ?? orca;
  if (!match) return null;
  const percent = Math.min(100, Number(match[1]));
  return { percent, stage: percent >= 80 || /g-?code/i.test(line) ? "gcode" : percent >= 10 ? "layers" : "mesh" };
}

const STAGE_ORDER = { mesh: 0, layers: 1, gcode: 2 };

/** Emite etapas que nunca retroceden. */
function createProgress(jobId, emit) {
  let stage = null;
  let percent = null;
  return (nextStage, nextPercent = null) => {
    const keep = stage !== null && STAGE_ORDER[nextStage] < STAGE_ORDER[stage];
    const newStage = keep ? stage : nextStage;
    const newPercent = nextPercent === null ? percent : Math.max(percent ?? 0, nextPercent);
    if (newStage === stage && newPercent === percent) return;
    stage = newStage;
    percent = newPercent;
    emit({ jobId, stage, percent });
  };
}

// ---------------------------------------------------------------------------
// Ejecución
// ---------------------------------------------------------------------------

/** Sigue un registro que otro proceso escribe. Devuelve la función que lo detiene. */
function followLog(file, onLine, intervalMs = 250) {
  let offset = 0;
  let pending = "";
  const read = () => {
    let fd = null;
    try {
      fd = fs.openSync(file, "r");
      const chunk = Buffer.alloc(256 * 1024);
      for (let n = fs.readSync(fd, chunk, 0, chunk.length, offset); n > 0; n = fs.readSync(fd, chunk, 0, chunk.length, offset)) {
        offset += n;
        pending += chunk.toString("latin1", 0, n);
        const lines = pending.split(/\r?\n/);
        pending = (lines.pop() ?? "").slice(-4096);
        for (const line of lines) onLine(line);
      }
    } catch {
      // Todavía no existe.
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  };
  const timer = setInterval(read, intervalMs);
  return () => {
    clearInterval(timer);
    read();
  };
}

/** Entorno mínimo: el laminador no hereda claves ni variables de Andros. */
function childEnv(env = process.env) {
  const keep = /^(systemroot|windir|path|pathext|comspec|temp|tmp|userprofile|homedrive|homepath|appdata|localappdata|programdata|programfiles|programfiles\(x86\)|number_of_processors|processor_architecture|os)$/i;
  return Object.fromEntries(Object.entries(env).filter(([key]) => keep.test(key)));
}

function runCli({ exe, args, cwd, signal, onLine, timeout, execFileImpl = execFile }) {
  return new Promise((resolve) => {
    let tail = "";
    const child = execFileImpl(
      exe,
      args,
      { cwd, env: childEnv(), shell: false, windowsHide: true, timeout, signal, maxBuffer: 64 * 1024 * 1024, killSignal: "SIGKILL" },
      (error) => resolve({ error, tail })
    );
    const listen = (stream) => {
      let pending = "";
      stream?.on("data", (chunk) => {
        pending += String(chunk);
        const lines = pending.split(/\r?\n|\r/);
        pending = lines.pop() ?? "";
        for (const line of lines) {
          if (line.trim()) tail = `${tail}\n${line}`.slice(-4000);
          onLine(line);
        }
      });
      stream?.on("end", () => {
        if (pending.trim()) tail = `${tail}\n${pending}`.slice(-4000);
      });
    };
    listen(child.stdout);
    listen(child.stderr);
  });
}

/** El .gcode del trabajo (el más reciente de la carpeta de salida, sin enlaces). */
function readGcode(output) {
  const names = fs.existsSync(output) ? fs.readdirSync(output).filter((name) => /\.gcode$/i.test(name)) : [];
  if (names.length === 0) return null;
  if (names.length > 1) throw new SliceError("La pieza no cabe en una sola placa. Reduce su tamaño.");
  const file = resolveInside(output, names[0]);
  if (!isFile(file)) return null;
  const size = fs.statSync(file).size;
  if (size > MAX_GCODE_BYTES) throw new SliceError("El G-code supera 128 MB. Reduce el tamaño de la pieza o usa el perfil Rápido.");
  return fs.readFileSync(file);
}

/** Motivo legible sin rutas del equipo. */
function describeFailure(engine, { error, tail }) {
  // Códigos de OrcaSlicer (Utils.hpp); Windows los entrega sin signo.
  const code = typeof error?.code === "number" ? error.code | 0 : null;
  if (engine === "orcaslicer") {
    if (code === -50 || code === -52 || code === -64) return "La pieza no cabe por completo en la zona útil de esta impresora.";
    if (code === -61) return "Este material no es compatible con la placa de esta impresora.";
    if (code === -58 || code === -59 || code === -14) return "La pieza es demasiado compleja. Simplifica la malla o usa el perfil Rápido.";
    if (code === -5 || code === -17) return `${ENGINES[engine].name} no reconoció los perfiles de esta impresora. Actualízalo a la última versión.`;
    if (code === -6) return "El laminador no pudo leer la malla de la pieza.";
  }
  if (error?.killed || error?.code === "ETIMEDOUT") return "El laminado tardó demasiado y se detuvo. Simplifica la pieza o usa el perfil Rápido.";
  if (/print volume|outside|over the boundary|Nothing to print|Nothing to be sliced/i.test(tail)) {
    return "La pieza no cabe por completo en la cama de esta impresora.";
  }
  if (/can not resolve preset|not compatible|preset file is invalid|can not find parent/i.test(tail)) {
    return `${ENGINES[engine].name} no reconoció los perfiles de esta impresora. Actualízalo a la última versión.`;
  }
  if (error?.code === "ENOENT" || error?.code === "EACCES") return `No se pudo abrir ${ENGINES[engine].name}. Reinstálalo y vuelve a intentarlo.`;
  return `${ENGINES[engine].name} no pudo laminar la pieza${code !== null ? ` (código ${code})` : ""}. Revisa que la malla esté cerrada o usa el flujo clásico.`;
}

/** La placa y la cama del G-code de OrcaSlicer son las de la impresora (nunca una cama fría por error). */
function assertOrcaPlate(sample, printerId) {
  const value = (key) => new RegExp(`^;\\s*${key}\\s*=\\s*(.+)$`, "m").exec(sample)?.[1]?.trim() ?? null;
  const plate = core.buildPlateFor(printerId);
  const bed = value(plate === "Textured PEI Plate" ? "textured_plate_temp_initial_layer" : "hot_plate_temp_initial_layer");
  if (value("curr_bed_type") !== plate || !(Number.parseFloat(bed ?? "") > 0)) {
    throw new SliceError("El G-code generado no calienta la cama como pide esta impresora: se descartó por seguridad.");
  }
}

/** Motor instalado que sabe laminar la combinación pedida. */
function pickEngine(request, options) {
  const engines = core.enginesForPrinter(request.printer.id);
  const supported = engines.filter((id) => core.resolveSlicing(request.printer.id, id, request.profile, request.material));
  if (supported.length === 0) {
    throw new SliceError(
      `El fabricante no publica un perfil ${core.MATERIAL_LABEL[request.material]} para la ${core.printerName(request.printer)}. Elige otro material.`
    );
  }
  for (const id of supported) {
    const exe = findEngineExe(id, options);
    if (exe) return { id, exe };
  }
  return null;
}

/**
 * Lamina un STL. Nunca lanza: devuelve { ok, error?, data?, metadata? }.
 * @param {{ request: unknown, data: unknown, onProgress?: Function, signal?: AbortSignal, options?: object }} job
 */
async function slice({ request: rawRequest, data, onProgress = () => {}, signal, options = {} }) {
  let work = null;
  try {
    const request = parseRequest(rawRequest);
    assertBinaryStl(data);
    const engine = pickEngine(request, options);
    if (!engine) return { ok: false, notInstalled: true, error: "El motor de laminado no está instalado en este equipo." };
    const progress = createProgress(request.jobId, onProgress);
    progress("mesh", 0);

    const tempRoot = options.tempRoot ?? path.join(os.tmpdir(), "Andros", "laminar");
    fs.mkdirSync(tempRoot, { recursive: true });
    work = fs.mkdtempSync(path.join(fs.realpathSync(tempRoot), "job-"));
    if (work.includes(";")) throw new SliceError("La carpeta temporal de Windows tiene un nombre no compatible.");
    const output = resolveInside(work, "out");
    fs.mkdirSync(output);
    const model = resolveInside(work, "pieza.stl");
    fs.writeFileSync(model, Buffer.from(data.buffer, data.byteOffset, data.byteLength));

    const resolved = core.resolveSlicing(request.printer.id, engine.id, request.profile, request.material);
    const profile = request.printer.profiles[request.material][request.profile];
    const toggles = { support: request.support, brim: request.brim };
    const log = resolveInside(work, "slice.log");
    const args =
      engine.id === "orcaslicer"
        ? orcaArgs({
            ...writeOrcaPresets({ exe: engine.exe, work, resolved, overrides: core.orcaProcessOverrides(profile, toggles) }),
            output,
            model,
            log,
            printerArgs: core.orcaPrinterArgs(request.printer.id),
          })
        : prusaArgs({
            ...writePrusaConfig({ exe: engine.exe, work, resolved, overrides: core.prusaPrintOverrides(profile, toggles) }),
            output,
            model,
          });

    if (signal?.aborted) return { ok: false, cancelled: true, error: "Laminado cancelado." };
    const onLine = (line) => {
      const parsed = parseProgressLine(line);
      if (parsed) progress(parsed.stage, parsed.percent);
    };
    const stopLog = engine.id === "orcaslicer" ? followLog(log, onLine) : () => {};
    const result = await runCli({
      exe: engine.exe,
      args,
      cwd: work,
      signal,
      timeout: options.timeoutMs ?? SLICE_TIMEOUT_MS,
      execFileImpl: options.execFileImpl,
      onLine,
    }).finally(stopLog);
    if (signal?.aborted) return { ok: false, cancelled: true, error: "Laminado cancelado." };
    if (result.error) return { ok: false, engine: engine.id, error: describeFailure(engine.id, result) };

    progress("gcode", 100);
    const gcode = readGcode(output);
    if (!gcode || gcode.length === 0) return { ok: false, engine: engine.id, error: describeFailure(engine.id, result) };
    const bytes = new Uint8Array(gcode.buffer.slice(gcode.byteOffset, gcode.byteOffset + gcode.length));
    const sample = core.gcodeTextSample(bytes);
    const metadata = core.parseGcodeMetadata(sample);
    // Nunca se entrega un G-code de otra máquina (choque de boquilla, temperaturas).
    if (metadata.printerModel !== resolved.model) {
      return { ok: false, engine: engine.id, error: `El G-code generado no es para la ${core.printerName(request.printer)}: se descartó por seguridad.` };
    }
    if (engine.id === "orcaslicer") assertOrcaPlate(sample, request.printer.id);
    if (!/^G[0123]\s.*\bE-?[\d.]/m.test(sample)) {
      return { ok: false, engine: engine.id, error: "El G-code generado no contiene extrusiones: se descartó." };
    }
    return { ok: true, engine: engine.id, data: bytes, metadata };
  } catch (e) {
    return { ok: false, error: e instanceof SliceError ? e.message : "No se pudo preparar el laminado en este equipo." };
  } finally {
    if (work) {
      try {
        fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // El antivirus puede retener un archivo: se limpia al arrancar (cleanStaleJobs).
      }
    }
  }
}

/** Borra trabajos huérfanos (cierre a mitad de un laminado). */
function cleanStaleJobs(tempRoot = path.join(os.tmpdir(), "Andros", "laminar"), maxAgeMs = 24 * 60 * 60 * 1000) {
  try {
    for (const entry of fs.readdirSync(tempRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith("job-")) continue;
      const dir = resolveInside(tempRoot, entry.name);
      if (Date.now() - fs.statSync(dir).mtimeMs > maxAgeMs) fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // No hay trabajos anteriores.
  }
}

// ---------------------------------------------------------------------------
// Instalación en 1 clic (winget oficial de Windows; respaldo: página oficial)
// ---------------------------------------------------------------------------

function findWinget(env = process.env) {
  if (process.platform !== "win32" || !env.LOCALAPPDATA) return null;
  const exe = path.join(env.LOCALAPPDATA, "Microsoft", "WindowsApps", "winget.exe");
  try {
    // Alias de ejecución de Windows: no es un archivo normal, basta con que exista.
    fs.lstatSync(exe);
    return exe;
  } catch {
    return null;
  }
}

function wingetArgs(id) {
  return [
    "install", "--id", ENGINES[id].wingetId, "--exact", "--source", "winget", "--silent",
    "--accept-package-agreements", "--accept-source-agreements", "--disable-interactivity",
  ];
}

async function installEngine(id, { openDownloadPage, options = {} }) {
  if (typeof id !== "string" || !own(ENGINES, id)) return { ok: false, error: "Motor no soportado." };
  if (findEngineExe(id, options)) return { ok: true };
  const winget = options.wingetPath !== undefined ? options.wingetPath : findWinget();
  if (!winget) {
    await openDownloadPage(ENGINES[id].downloadUrl);
    return { ok: false, openedDownloadPage: true, error: "Se abrió la página oficial de descarga. Instálalo y pulsa «Ya lo instalé»." };
  }
  await runCli({
    exe: winget,
    args: wingetArgs(id),
    cwd: os.tmpdir(),
    timeout: INSTALL_TIMEOUT_MS,
    execFileImpl: options.execFileImpl,
    onLine: () => {},
  });
  // Cuenta el resultado real: el ejecutable está o no está.
  if (findEngineExe(id, options)) return { ok: true };
  return { ok: false, error: `No se pudo instalar ${ENGINES[id].name} automáticamente. Usa la página oficial o el flujo clásico.` };
}

function engineDownloadUrl(id) {
  return typeof id === "string" && own(ENGINES, id) ? ENGINES[id].downloadUrl : null;
}

module.exports = {
  ENGINES,
  MAX_STL_BYTES,
  assertBinaryStl,
  cleanStaleJobs,
  createProgress,
  detectEngines,
  engineDownloadUrl,
  findEngineExe,
  flattenOrcaPreset,
  flattenPrusaPreset,
  installEngine,
  isPathInside,
  parsePrusaBundle,
  parseProgressLine,
  parseRequest,
  resolveInside,
  slice,
  wingetArgs,
};
