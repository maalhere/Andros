// ============================================================================
// ANDROS — VERIFICACIÓN DE IMPRESIÓN 3D MULTI-IMPRESORA (sin navegador)
// Ejecuta: npm run verify:printers   (tras `npm run build` para el punto 6)
//
//   1. Registro: ≥ 20 impresoras (21: todas las familias pedidas), Creality
//      K2 SE y FlashForge Adventurer 3 destacadas al inicio, datos válidos y
//      perfiles Rápido / Estándar / Fuerte × PLA / PETG / ABS coherentes.
//   2. Verificación de volumen de cama (incluida la K2 SE 220 × 215 × 245 mm):
//      cabe / no cabe, eje limitante, % exacto de escala y giro de 90°.
//   3. Anti-SSRF del adaptador Klipper: solo IPv4 RFC 1918 + puertos 7125 /
//      4408 / 80; las IPs públicas / loopback / metadatos no hacen NINGUNA
//      petición; la ruta y Electron usan la misma validación.
//   4. ¿El G-code es para esta impresora? (bloqueo FlashForge, coincidencia,
//      desconocido y otra máquina).
//   5. Telemetría: sin variables de entorno no hay ninguna petición de red;
//      las propiedades descartan texto libre.
//   6. Carga diferida: el registro solo vive en fragmentos diferidos (Modo
//      Experto) y nunca en el JS inicial de `/` (lee `.next`).
//   7. (Sprint 17B) FlashForge: validador común RFC 1918 (bloquea 169.254/16)
//      y SOLO el puerto 8899 en la ruta web, el navegador y Electron.
//   8. (Sprint 17B) Rutas HTTP de impresora: apagadas por defecto, nunca en
//      Vercel, cabecera `X-Andros-Bridge: 1` y `Origin` = `Host` (anti-CSRF).
//   9. (Sprint 17B) Anti-SSRF de /api/link-preview: esquemas, puertos, IPs
//      privadas/locales (v4 y v6), DNS de localhost, sesión y límite de tasa.
//  10. (Bloque 4) Creality K2 SE de punta a punta: Wi-Fi directo por el puente de
//      Windows o la ruta local, laminador en 1 clic y descarga solo con permiso.
//  11. Motor de laminado de Andros Desktop: perfiles oficiales de las 21 impresoras,
//      metadatos del G-code, rutas inseguras bloqueadas, CLI sin shell (ejecutable
//      simulado) y envío a la K2 SE por 7125 / 4408.
// ============================================================================

import fs from "node:fs";
import { EventEmitter } from "node:events";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import {
  K2_SE_ID,
  MATERIALS,
  PRINTERS,
  PROFILES,
  SLICERS,
  checkBedFit,
  getPrinter,
  printerGroups,
  type BedVolume,
  type PrinterModel,
} from "@/lib/printers/registry";
import { isRfc1918IPv4, parseKlipperTarget } from "@/lib/printers/network";
import { readKlipperStatus, safeGcodeFileName, uploadAndPrintKlipper } from "@/lib/printers/moonrakerNet";
import { gcodeTextSample, inspectGcode, matchPrinterModel } from "@/lib/printers/gcodeCheck";
import { parseGcodeMetadata, parseSlicerDuration } from "@/lib/printers/gcodeMeta";
import {
  PRINTER_SLICING,
  buildPlateFor,
  enginesForPrinter,
  officialGcodeModels,
  orcaPrinterArgs,
  orcaProcessOverrides,
  prusaPrintOverrides,
  resolveSlicing,
} from "@/lib/printers/slicerProfiles";
import { SLICE_STAGES, type SliceEngineId, type SliceProgress, type SliceResult } from "@/lib/printer/slicerShared";
import { TELEMETRY_EVENTS, isTelemetryConfigured, sanitizeProps, track } from "@/lib/analytics/telemetry";
import { FLASHFORGE_DEFAULT_PORT, isPrivateIPv4, parseFlashforgeTarget } from "@/lib/printer/flashforgeShared";
import {
  PRINTER_BRIDGE_HEADER,
  PRINTER_BRIDGE_HEADERS,
  checkPrinterBridgeRequest,
  isLocalBridgeHost,
  type BridgeRequestInfo,
} from "@/lib/printer/bridgeGuard";
import { checkPreviewUrl, isPublicIpAddress, parseIPv6 } from "@/lib/net/publicAddress";
import { BlockedTargetError, safeFetch } from "@/lib/net/safeFetch";
import { createRateLimiter } from "@/lib/net/rateLimit";
import { getAdapter } from "@/lib/printers/adapters";
import { useDownloadPermissionStore } from "@/lib/downloadWithPermission";

type FakeExec = (exe: string, args: string[], options: Record<string, unknown>, done: (error: unknown) => void) => unknown;
interface EngineModule {
  resolveInside(base: string, ...parts: string[]): string;
  isPathInside(child: string, parent: string): boolean;
  parseRequest(raw: unknown): unknown;
  assertBinaryStl(data: unknown): void;
  findEngineExe(id: string, options?: object): string | null;
  detectEngines(options?: object): { id: string; name: string; installed: boolean }[];
  flattenOrcaPreset(dir: string, vendor: string, type: string, name: string): Record<string, unknown>;
  parseProgressLine(line: string): { stage: string; percent: number } | null;
  slice(job: { request: unknown; data: unknown; onProgress?: (p: SliceProgress) => void; signal?: AbortSignal; options: object }): Promise<SliceResult>;
  installEngine(id: unknown, deps: { openDownloadPage: (url: string) => unknown; options: object }): Promise<{ ok: boolean; openedDownloadPage?: boolean; error?: string }>;
  wingetArgs(id: string): string[];
}

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail?: unknown): void {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.log(`  ✗ ${name}${detail !== undefined ? ` → ${JSON.stringify(detail).slice(0, 300)}` : ""}`);
  }
}

const ROOT = process.cwd();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

// ----------------------------------------------------------------------------
// Sustituto de fetch que cuenta las peticiones (para anti-SSRF y telemetría)
// ----------------------------------------------------------------------------

interface FetchCall {
  url: string;
  init?: RequestInit;
}
const calls: FetchCall[] = [];
let responder: (url: string, init?: RequestInit) => Response = () => new Response("{}", { status: 404 });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  calls.push({ url, init });
  return responder(url, init);
}) as typeof fetch;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

async function rejects(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

async function main(): Promise<void> {
  // --------------------------------------------------------------------------
  console.log("\n1) Registro de impresoras");
  const ids = PRINTERS.map((p) => p.id);
  check(`≥ 20 impresoras en el registro (hay ${PRINTERS.length})`, PRINTERS.length >= 20, PRINTERS.length);
  check("identificadores únicos", new Set(ids).size === ids.length);
  check("Creality K2 SE es la primera y destacada", PRINTERS[0].id === K2_SE_ID && PRINTERS[0].featured);
  check("FlashForge Adventurer 3 es la segunda y destacada", PRINTERS[1].id === "flashforge-adventurer-3" && PRINTERS[1].featured);
  check("el selector agrupa «Destacadas» primero", printerGroups()[0].label === "Destacadas" && printerGroups()[0].printers.length === 2);

  const wanted = [
    "Creality K2 SE", "Creality K1", "Creality K1 Max", "Creality Ender-3 V3 SE", "Creality Ender-3 V3 KE",
    "Bambu Lab A1 Mini", "Bambu Lab A1", "Bambu Lab P1S", "Bambu Lab X1 Carbon",
    "FlashForge Adventurer 3", "FlashForge Adventurer 5M", "FlashForge Adventurer 5M Pro",
    "Prusa MK4S", "Prusa Core One", "Prusa MINI+",
    "Anycubic Kobra 3", "Anycubic Kobra S1",
    "Elegoo Neptune 4 Pro", "Elegoo Centauri Carbon",
    "QIDI Q1 Pro", "QIDI Plus4",
  ];
  const names = new Set(PRINTERS.map((p) => `${p.brand} ${p.model}`));
  const missing = wanted.filter((w) => !names.has(w));
  check("están todas las familias pedidas (Creality, Bambu, FlashForge, Prusa, Anycubic, Elegoo, QIDI)", missing.length === 0, missing);

  const ECOS = ["klipper-moonraker", "flashforge-tcp", "bambu-slicer-handoff", "generic-slicer-download"];
  const bad = PRINTERS.filter(
    (p) =>
      !(p.bed.x >= 100 && p.bed.x <= 400 && p.bed.y >= 100 && p.bed.y <= 400 && p.bed.z >= 100 && p.bed.z <= 400) ||
      !(p.nozzleMm > 0.1 && p.nozzleMm < 1.2) ||
      !["direct", "bowden"].includes(p.extruder) ||
      !ECOS.includes(p.ecosystem) ||
      !SLICERS[p.slicer] ||
      p.altSlicers.some((s) => !SLICERS[s])
  );
  check("cama 100–400 mm, boquilla, extrusor, ecosistema y laminador válidos en todas", bad.length === 0, bad.map((p) => p.id));
  check("los 4 ecosistemas tienen al menos una impresora", ECOS.every((e) => PRINTERS.some((p) => p.ecosystem === e)));
  check(
    "laminadores recomendados cubren Creality Print, OrcaSlicer, Bambu Studio, PrusaSlicer y FlashPrint",
    ["creality-print", "orcaslicer", "bambu-studio", "prusaslicer", "flashprint"].every((s) => PRINTERS.some((p) => p.slicer === s))
  );
  check(
    "las impresoras Klipper ofrecen los puertos 7125 / 4408 / 80",
    PRINTERS.filter((p) => p.ecosystem === "klipper-moonraker").every((p) => [7125, 4408, 80].every((port) => p.networkPorts.includes(port)))
  );

  const k2 = getPrinter(K2_SE_ID) as PrinterModel;
  check(
    "K2 SE: 220 × 215 × 245 mm, boquilla 0.4, directo, Klipper, Creality Print",
    k2.bed.x === 220 && k2.bed.y === 215 && k2.bed.z === 245 && k2.nozzleMm === 0.4 && k2.extruder === "direct" &&
      k2.ecosystem === "klipper-moonraker" && k2.slicer === "creality-print"
  );
  const adv3 = getPrinter("flashforge-adventurer-3") as PrinterModel;
  check("Adventurer 3: 150³ mm y adaptador flashforge-tcp (integración existente)", adv3.bed.x === 150 && adv3.bed.z === 150 && adv3.ecosystem === "flashforge-tcp");
  check("Prusa MINI+ es Bowden", getPrinter("prusa-mini-plus")?.extruder === "bowden");

  let profileProblems: string[] = [];
  for (const p of PRINTERS) {
    for (const m of MATERIALS) {
      for (const pr of PROFILES) {
        const v = p.profiles[m.id]?.[pr.id];
        if (!v) {
          profileProblems.push(`${p.id}:${m.id}:${pr.id} falta`);
          continue;
        }
        if (v.layerHeight <= 0 || v.layerHeight > p.nozzleMm * 0.8) profileProblems.push(`${p.id} capa ${v.layerHeight}`);
        if (v.nozzleTemp > p.maxNozzleC || v.bedTemp > p.maxBedC) profileProblems.push(`${p.id} temp ${v.nozzleTemp}/${v.bedTemp}`);
        if (v.speed < 20 || v.speed > p.practicalSpeed) profileProblems.push(`${p.id} velocidad ${v.speed}`);
      }
    }
  }
  check(`9 perfiles por impresora (${PRINTERS.length * 9}) dentro de los límites de cada máquina`, profileProblems.length === 0, profileProblems.slice(0, 5));
  profileProblems = PRINTERS.filter((p) => {
    const s = p.profiles.pla;
    return !(s.fast.layerHeight >= s.standard.layerHeight && s.strong.wallCount > s.standard.wallCount && s.strong.infillPercent > s.standard.infillPercent && s.fast.speed >= s.standard.speed);
  }).map((p) => p.id);
  check("Rápido = capa gruesa y veloz; Fuerte = más paredes y relleno", profileProblems.length === 0, profileProblems);
  check("ABS en impresora abierta avisa (K2 SE)", Boolean(k2.profiles.abs.standard.warning) && !k2.profiles.pla.standard.warning);
  check("ABS en impresora cerrada no avisa (P1S)", !getPrinter("bambu-p1s")?.profiles.abs.standard.warning);
  check("Adventurer 3 limita ABS a 240 °C", adv3.profiles.abs.standard.nozzleTemp === 240 && Boolean(adv3.profiles.abs.standard.warning));

  // --------------------------------------------------------------------------
  console.log("\n2) Verificación de volumen de cama");
  const cube = (n: number): BedVolume => ({ x: n, y: n, z: n });
  let f = checkBedFit(cube(200), k2.bed);
  check("K2 SE: 200³ mm cabe", f.fits && f.scalePercent === 100 && f.limitingAxis === null);
  f = checkBedFit({ x: 230, y: 100, z: 100 }, k2.bed);
  check("K2 SE: 230 mm de ancho no cabe → escala 95.6 % (eje X)", !f.fits && f.scalePercent === 95.6 && f.limitingAxis === "x", f);
  f = checkBedFit({ x: 214, y: 220, z: 100 }, k2.bed);
  check("K2 SE: 214 × 220 no cabe (fondo 215), pero sí girada 90°", !f.fits && f.fitsRotated, f);
  f = checkBedFit({ x: 100, y: 100, z: 300 }, k2.bed);
  check("K2 SE: 300 mm de alto → escala 81.6 % (eje Z)", !f.fits && f.scalePercent === 81.6 && f.limitingAxis === "z", f);
  f = checkBedFit(cube(150), adv3.bed);
  check("Adventurer 3: 150³ mm cabe justo", f.fits);
  f = checkBedFit(cube(160), adv3.bed);
  check("Adventurer 3: 160³ mm → escala 93.7 %", !f.fits && f.scalePercent === 93.7, f);
  // El % sugerido siempre cabe de verdad (todas las impresoras, piezas variadas).
  const pieces: BedVolume[] = [cube(400), { x: 333, y: 120, z: 90 }, { x: 80, y: 512, z: 40 }, { x: 260, y: 260, z: 290 }, { x: 1000, y: 3, z: 3 }];
  const wrongScale: string[] = [];
  for (const p of PRINTERS) {
    for (const piece of pieces) {
      const r = checkBedFit(piece, p.bed);
      if (r.fits) continue;
      const k = r.scalePercent / 100;
      const after = checkBedFit({ x: piece.x * k, y: piece.y * k, z: piece.z * k }, p.bed);
      if (!after.fits || r.scalePercent <= 0 || r.scalePercent >= 100) wrongScale.push(`${p.id} ${JSON.stringify(piece)} → ${r.scalePercent}`);
    }
  }
  check(`la escala sugerida siempre hace caber la pieza (${PRINTERS.length} impresoras × ${pieces.length} piezas)`, wrongScale.length === 0, wrongScale.slice(0, 3));

  // --------------------------------------------------------------------------
  console.log("\n3) Anti-SSRF del adaptador Klipper");
  const accepted = ["192.168.1.45", "10.0.0.5", "172.16.0.1", "172.31.255.254", "192.168.0.1"];
  const rejected = [
    "8.8.8.8", "1.1.1.1", "127.0.0.1", "169.254.169.254", "0.0.0.0", "100.64.0.1", "172.32.0.1", "172.15.0.1",
    "192.169.1.1", "192.168.1.0", "192.168.1.255", "192.168.1.256", "192.168.1", "010.0.0.1", "0x0a.0.0.1",
    "192.168.1.45.nip.io", "localhost", "::1", "[::ffff:192.168.1.1]", "::ffff:192.168.1.1", "printer.local",
    " 192.168.1.4", "192.168.1.4/24", "192.168.1.4:7125", "", "203.0.113.7",
  ];
  check("acepta las IPv4 privadas RFC 1918", accepted.every(isRfc1918IPv4), accepted.filter((ip) => !isRfc1918IPv4(ip)));
  const leaked = rejected.filter(isRfc1918IPv4);
  check(`rechaza ${rejected.length} destinos públicos, loopback, metadatos, IPv6, hosts y formatos raros`, leaked.length === 0, leaked);
  check("puertos: 7125 / 4408 / 80 sí", [7125, 4408, 80].every((port) => typeof parseKlipperTarget("192.168.1.45", port) !== "string"));
  check(
    "puertos: 22, 443, 8080, 8899, 6379, 0 y texto no",
    [22, 443, 8080, 8899, 6379, 0, "abc", 7125.5].every((port) => typeof parseKlipperTarget("192.168.1.45", port) === "string")
  );
  check("puerto por defecto 7125", (parseKlipperTarget("192.168.1.45", undefined) as { port: number }).port === 7125);

  calls.length = 0;
  for (const ip of ["8.8.8.8", "169.254.169.254", "127.0.0.1", "metadata.google.internal"]) {
    await rejects(() => readKlipperStatus({ ip, port: 7125 }));
    await rejects(() => uploadAndPrintKlipper({ ip, port: 7125 }, "x.gcode", new Uint8Array([71, 49])));
  }
  await rejects(() => readKlipperStatus({ ip: "192.168.1.45", port: 22 }));
  check("IPs públicas / metadatos / puertos no permitidos: 0 peticiones de red", calls.length === 0, calls.map((c) => c.url));

  calls.length = 0;
  responder = (url) => {
    if (url.endsWith("/printer/info")) return json({ result: { state: "ready", hostname: "K2SE-ejemplo", software_version: "v0.12" } });
    if (url.includes("/printer/objects/query"))
      return json({
        result: {
          status: {
            extruder: { temperature: 219.6, target: 220 },
            heater_bed: { temperature: 59.8, target: 60 },
            print_stats: { state: "printing", filename: "pieza.gcode" },
            virtual_sdcard: { progress: 0.423 },
          },
        },
      });
    if (url.endsWith("/server/files/upload")) return json({ result: { item: { path: "ANDROS_pieza.gcode", root: "gcodes" }, print_started: true } });
    return new Response("", { status: 404 });
  };
  const st = await readKlipperStatus({ ip: "192.168.1.45", port: 4408 });
  check("estado Moonraker: temperaturas, trabajo y 42 %", st.ok && st.temperatures?.extruder?.current === 220 && st.progress?.percent === 42 && st.progress.printing, st);
  check("estado: URL local exacta y sin seguir redirecciones", calls[0]?.url === "http://192.168.1.45:4408/printer/info" && calls.every((c) => c.init?.redirect === "error"), calls.map((c) => c.url));
  calls.length = 0;
  const up = await uploadAndPrintKlipper({ ip: "10.0.0.20", port: 80 }, "Pieza ñandú.gcode", new Uint8Array(new TextEncoder().encode("G28\nG1 X10\n")));
  const form = calls[0]?.init?.body as FormData | undefined;
  check("subida: POST /server/files/upload en el puerto 80", calls[0]?.url === "http://10.0.0.20/server/files/upload" && calls[0]?.init?.method === "POST");
  check("subida: root=gcodes y print=true (empieza a imprimir)", form?.get("root") === "gcodes" && form?.get("print") === "true" && up.ok);
  check("nombre de archivo saneado", safeGcodeFileName("Pieza ñandú/../x.gcode") === "Pieza_nandu_x.gcode", safeGcodeFileName("Pieza ñandú/../x.gcode"));
  responder = () => new Response("", { status: 401 });
  const authMsg = await rejects(() => readKlipperStatus({ ip: "192.168.1.45", port: 7125 }));
  check("401 de Moonraker → mensaje claro de trusted_clients", Boolean(authMsg?.includes("trusted_clients")), authMsg);

  const route = read("src/app/api/printer/klipper/route.ts");
  check("la ruta valida con parseKlipperTarget (GET y POST)", (route.match(/parseKlipperTarget\(/g) ?? []).length >= 2);
  check(
    "la ruta pasa por el guardián del puente (Vercel, apagado por defecto, CSRF) en GET y POST",
    route.includes("checkPrinterBridgeRequest") && (route.match(/bridgeRefusal\(request\)/g) ?? []).length >= 2
  );
  check("la ruta no usa la validación laxa de FlashForge (169.254)", !route.includes("isPrivateIPv4"));
  const main = read("electron/main.cjs");
  check(
    "Electron: Klipper con assertTrusted + parseKlipperTarget",
    /andros:klipper:status[\s\S]{0,200}assertTrusted[\s\S]{0,200}parseKlipperTarget/.test(main) &&
      /andros:klipper:print[\s\S]{0,200}assertTrusted[\s\S]{0,200}parseKlipperTarget/.test(main)
  );
  check(
    "Electron: laminadores con lista cerrada, extensión permitida y spawn sin shell",
    main.includes("SLICER_EXTENSIONS") && /spawn\(exe, \[target\], \{[^}]*shell: false/.test(main) && /andros:slicers:open[\s\S]{0,120}assertTrusted/.test(main)
  );

  // --------------------------------------------------------------------------
  console.log("\n4) ¿El G-code es para esta impresora?");
  check("G-code de FlashForge en la K2 SE → bloqueado", inspectGcode(";FLAVOR:FlashForge\nG28", k2).verdict === "blocked");
  check("printer_model = Creality K2 SE → coincide", inspectGcode("; generated by OrcaSlicer\n; printer_model = Creality K2 SE\nG28", k2).verdict === "match");
  check("sin modelo declarado → pide confirmación", inspectGcode("G28\nG1 X1", k2).verdict === "unknown");
  const k1 = getPrinter("creality-k1") as PrinterModel;
  check("G-code de K1 Max enviado a K1 → otra máquina", inspectGcode("; printer_model = Creality K1 Max", k1).verdict === "mismatch");
  check("«Bambu Lab A1 mini» se reconoce como A1 Mini (no Prusa MINI+)", matchPrinterModel("Bambu Lab A1 mini")?.id === "bambu-a1-mini");

  // --------------------------------------------------------------------------
  console.log("\n5) Telemetría sin variables de entorno");
  const store = new Map<string, string>([["andros-cookie-consent", JSON.stringify({ version: 1, choice: "all", decidedAt: new Date().toISOString() })]]);
  (globalThis as unknown as { window: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
    matchMedia: () => ({ matches: true }),
  };
  calls.length = 0;
  check("NEXT_PUBLIC_CLARITY_ID / NEXT_PUBLIC_POSTHOG_KEY no definidas", !isTelemetryConfigured());
  for (const event of TELEMETRY_EVENTS) track(event, {} as never);
  track("deliverable_exported", { type: "pdf", ai: true });
  check("con consentimiento pero sin variables: 0 peticiones y nada guardado", calls.length === 0 && !store.has("andros-telemetry-id"), calls.length);
  check("8 eventos clave definidos", TELEMETRY_EVENTS.length === 8);
  const clean = sanitizeProps("printer_selected", { printer: "creality-k2-se", ecosystem: "klipper-moonraker", nota: "Paciente Juan Pérez" });
  check("propiedades: solo claves permitidas", JSON.stringify(clean) === JSON.stringify({ printer: "creality-k2-se", ecosystem: "klipper-moonraker" }), clean);
  const free = sanitizeProps("deliverable_exported", { type: "Informe de María con diagnóstico", ai: true });
  check("propiedades: el texto libre se descarta", !("type" in free) && free.ai === true, free);
  const gate = read("src/components/legal/AnalyticsGate.tsx");
  check("el proveedor se carga con dynamic() y solo con variables + consentimiento", /dynamic\(\(\) => import\("@\/components\/legal\/TelemetryProvider"\)/.test(gate) && gate.includes("TELEMETRY_ENV && allowed"));
  const masked = ["src/components/shared/EngineeringNode.tsx", "src/components/shared/OracleModal.tsx", "src/components/social/SocialDialog.tsx", "src/components/share/PublicBoardClient.tsx"];
  check("Clarity enmascara tarjetas, Oráculo IA, diálogos de fichas/fórmulas y Vista Invitado", masked.every((f) => read(f).includes('data-clarity-mask="true"')), masked.filter((f) => !read(f).includes('data-clarity-mask="true"')));

  // --------------------------------------------------------------------------
  console.log("\n6) Carga diferida (solo Modo Experto, bajo demanda)");
  const srcFiles: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) srcFiles.push(path.relative(ROOT, full).replace(/\\/g, "/"));
    }
  };
  walk(path.join(ROOT, "src"));
  const LAZY_OK = /^src\/(lib\/printers\/|components\/nodes\/Print3DModal\.tsx$|app\/api\/printer\/klipper\/)/;
  const importers = srcFiles.filter((f) => /from\s+["']@\/lib\/printers\//.test(read(f)) && !LAZY_OK.test(f));
  check("solo Print3DModal (diferido), la ruta Klipper y el propio módulo importan @/lib/printers", importers.length === 0, importers);
  const fileNode = read("src/components/nodes/FileNodeView.tsx");
  check("FileNodeView carga Print3DModal con dynamic(ssr: false)", /dynamic\(\s*\(\) => import\("@\/components\/nodes\/Print3DModal"\)/.test(fileNode));
  check("el botón y el diálogo de impresión exigen Modo Experto", fileNode.includes("useIsExpert()") && fileNode.includes("canPrint3D && expert") && fileNode.includes("isPrintOpen && canOpenPrinter"));

  const nextDir = path.join(ROOT, ".next");
  const manifestPath = path.join(nextDir, "server", "app", "page_client-reference-manifest.js");
  const buildManifestPath = path.join(nextDir, "build-manifest.json");
  if (!fs.existsSync(manifestPath) || !fs.existsSync(buildManifestPath)) {
    check("existe un build de producción (ejecuta `npm run build` antes)", false);
  } else {
    const initial = new Set<string>();
    const buildManifest = JSON.parse(fs.readFileSync(buildManifestPath, "utf8")) as Record<string, unknown>;
    for (const key of ["polyfillFiles", "rootMainFiles", "lowPriorityFiles"]) {
      for (const file of (buildManifest[key] as string[] | undefined) ?? []) if (file.endsWith(".js")) initial.add(file);
    }
    const entryJson = /=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(fs.readFileSync(manifestPath, "utf8"))?.[1];
    if (entryJson) {
      const parsed = JSON.parse(entryJson) as Record<string, { entryJSFiles?: Record<string, string[]> }>;
      for (const value of Object.values(parsed)) {
        for (const files of Object.values(value.entryJSFiles ?? {})) for (const file of files) if (file.endsWith(".js")) initial.add(file);
      }
    }
    const readChunk = (file: string) => {
      const full = path.join(nextDir, file.replace(/^\/?_next\//, ""));
      return fs.existsSync(full) ? fs.readFileSync(full, "utf8") : "";
    };
    const initialFiles = [...initial].filter((file) => readChunk(file));
    const totalKb = Math.round(initialFiles.reduce((n, file) => n + Buffer.byteLength(readChunk(file)), 0) / 1024);
    check(`se localizaron los ${initialFiles.length} archivos JS iniciales de «/» (${totalKb} KB)`, initialFiles.length > 0);
    // Firmas del registro y de los adaptadores (no aparecen en otro código de Andros).
    const SIGNATURE = /creality-k2-se|bambu-slicer-handoff|generic-slicer-download|andros-klipper-targets/;
    const leaking = initialFiles.filter((file) => SIGNATURE.test(readChunk(file)));
    check("ningún archivo inicial contiene el registro de impresoras ni los adaptadores", leaking.length === 0, leaking);
    const chunkDir = path.join(nextDir, "static", "chunks");
    const lazyChunks = fs.existsSync(chunkDir) ? fs.readdirSync(chunkDir).filter((file) => file.endsWith(".js")) : [];
    const lazyRegistry = lazyChunks.filter(
      (file) => !initial.has(`static/chunks/${file}`) && SIGNATURE.test(fs.readFileSync(path.join(chunkDir, file), "utf8"))
    );
    check("el registro vive en un fragmento diferido (se descarga al abrir «Imprimir en 3D»)", lazyRegistry.length > 0);
  }

  // --------------------------------------------------------------------------
  console.log("\n7) FlashForge: validador común RFC 1918 y solo el puerto 8899 (Sprint 17B)");
  const ffOk = parseFlashforgeTarget("192.168.1.45", 8899);
  check("192.168.1.45:8899 → aceptada", typeof ffOk !== "string" && ffOk.ip === "192.168.1.45" && ffOk.port === 8899, ffOk);
  const ffDefault = parseFlashforgeTarget("10.0.0.7", "");
  check("sin puerto → 8899 por defecto", typeof ffDefault !== "string" && ffDefault.port === FLASHFORGE_DEFAULT_PORT, ffDefault);
  for (const [ip, why] of [
    ["169.254.169.254", "metadatos de la nube"],
    ["169.254.10.20", "enlace local 169.254/16"],
    ["127.0.0.1", "loopback"],
    ["8.8.8.8", "IP pública"],
    ["192.168.1.255", "difusión"],
    ["impresora.local", "nombre de host"],
  ] as const) {
    check(`bloquea ${ip} (${why})`, typeof parseFlashforgeTarget(ip, 8899) === "string");
  }
  for (const port of [80, 443, 7125, 8898, 8900, 22, 0, 65535]) {
    check(`bloquea el puerto ${port} (solo 8899)`, typeof parseFlashforgeTarget("192.168.1.45", port) === "string");
  }
  check("isPrivateIPv4 ya no acepta 169.254/16 (alias de isRfc1918IPv4)", !isPrivateIPv4("169.254.1.1") && isPrivateIPv4("172.16.0.9"));
  const ffRoute = read("src/app/api/printer/flashforge/route.ts");
  check("la ruta FlashForge valida con parseFlashforgeTarget (sin la validación laxa)", ffRoute.includes("parseFlashforgeTarget") && !ffRoute.includes("isPrivateIPv4"));
  check("Electron usa el mismo validador (parseFlashforgeTarget)", /function parseTarget[\s\S]{0,120}printer\.parseFlashforgeTarget\(/.test(main) && !main.includes("port < 1 || port > 65535"));
  const generated = path.join(ROOT, "electron", "generated", "flashforge.cjs");
  check(
    "el núcleo compilado de Electron exporta parseFlashforgeTarget (node electron/build-printer.cjs)",
    fs.existsSync(generated) && fs.readFileSync(generated, "utf8").includes("parseFlashforgeTarget")
  );

  // --------------------------------------------------------------------------
  console.log("\n8) Rutas HTTP de impresora: apagadas por defecto y anti-CSRF (Sprint 17B)");
  const ON = { ANDROS_LOCAL_PRINTER_BRIDGE: "1" };
  const req = (over: Partial<BridgeRequestInfo> = {}): BridgeRequestInfo => ({
    method: "GET",
    host: "localhost:3000",
    origin: null,
    bridgeHeader: "1",
    secFetchSite: "same-origin",
    ...over,
  });
  const offCheck = checkPrinterBridgeRequest(req(), {});
  check("sin ANDROS_LOCAL_PRINTER_BRIDGE=1 → desactivada (403)", !offCheck.ok && offCheck.status === 403 && offCheck.disabled === true);
  const vercelCheck = checkPrinterBridgeRequest(req(), { ...ON, VERCEL: "1" });
  check("en Vercel siempre desactivada (409), aunque esté la variable", !vercelCheck.ok && vercelCheck.status === 409 && vercelCheck.remote === true);
  check("sin la cabecera X-Andros-Bridge → 403", !checkPrinterBridgeRequest(req({ bridgeHeader: null }), ON).ok);
  check("cabecera con otro valor → 403", !checkPrinterBridgeRequest(req({ bridgeHeader: "true" }), ON).ok);
  check("GET del mismo origen con cabecera → permitido", checkPrinterBridgeRequest(req(), ON).ok);
  check(
    "POST con Origin = Host → permitido",
    checkPrinterBridgeRequest(req({ method: "POST", origin: "http://localhost:3000" }), ON).ok
  );
  check(
    "POST desde otro sitio (Origin ≠ Host) → 403",
    !checkPrinterBridgeRequest(req({ method: "POST", origin: "https://sitio-ajeno.example" }), ON).ok
  );
  check("Origin con otro puerto → 403", !checkPrinterBridgeRequest(req({ method: "POST", origin: "http://localhost:4000" }), ON).ok);
  check("POST sin Origin → 403", !checkPrinterBridgeRequest(req({ method: "POST" }), ON).ok);
  check("GET entre sitios sin Origin (sec-fetch-site: cross-site) → 403", !checkPrinterBridgeRequest(req({ secFetchSite: "cross-site" }), ON).ok);
  check(
    "DNS rebinding (Host público aunque Origin coincida) → 403",
    !checkPrinterBridgeRequest(req({ method: "POST", host: "rebind.example:3000", origin: "http://rebind.example:3000" }), ON).ok
  );
  check(
    "Host local válido: localhost, [::1], 127.0.0.1, 192.168.x.x y *.local",
    ["localhost:3000", "[::1]:3000", "127.0.0.1:3000", "192.168.1.20:3000", "taller.local"].every(isLocalBridgeHost) &&
      !isLocalBridgeHost("8.8.8.8:3000") &&
      !isLocalBridgeHost(null)
  );
  check(`el cliente añade ${PRINTER_BRIDGE_HEADER}: 1`, PRINTER_BRIDGE_HEADERS[PRINTER_BRIDGE_HEADER] === "1");
  const ffClient = read("src/lib/printer/printerClient.ts");
  const kpClient = read("src/lib/printers/adapters/klipperMoonraker.ts");
  check("printerClient: las 3 peticiones a /api/printer/flashforge llevan la cabecera", (ffClient.match(/PRINTER_BRIDGE_HEADERS/g) ?? []).length >= 4);
  check("adaptador Klipper: las 2 peticiones a /api/printer/klipper llevan la cabecera", (kpClient.match(/PRINTER_BRIDGE_HEADERS/g) ?? []).length >= 3);
  check(
    "ruta FlashForge: guardián en GET y POST",
    ffRoute.includes("checkPrinterBridgeRequest") && (ffRoute.match(/bridgeRefusal\(request\)/g) ?? []).length >= 2
  );

  // --------------------------------------------------------------------------
  console.log("\n9) Anti-SSRF de /api/link-preview (Sprint 17B)");
  for (const raw of ["https://github.com/vercel/next.js", "http://example.com/a?b=1", "https://example.com:443/x"]) {
    check(`URL pública aceptada: ${raw}`, checkPreviewUrl(raw).ok);
  }
  for (const [raw, why] of [
    ["ftp://example.com/x", "esquema ftp"],
    ["file:///etc/passwd", "esquema file"],
    ["javascript:alert(1)", "esquema javascript"],
    ["http://example.com:8080/", "puerto 8080"],
    ["https://example.com:22/", "puerto 22"],
    ["http://user:pass@example.com/", "credenciales en la URL"],
    ["http://localhost/", "localhost"],
    ["http://intranet.local/", "*.local"],
    ["http://127.0.0.1/", "loopback IPv4"],
    ["http://127.1/", "loopback abreviado"],
    ["http://2130706433/", "loopback en decimal"],
    ["http://0x7f000001/", "loopback en hex"],
    ["http://10.0.0.5/", "RFC 1918 10/8"],
    ["http://172.20.1.1/", "RFC 1918 172.16/12"],
    ["http://192.168.0.1/", "RFC 1918 192.168/16"],
    ["http://169.254.169.254/latest/meta-data/", "metadatos de la nube"],
    ["http://100.64.0.1/", "CGNAT"],
    ["http://0.0.0.0/", "0.0.0.0"],
    ["http://[::1]/", "loopback IPv6"],
    ["http://[fe80::1]/", "enlace local IPv6"],
    ["http://[fd12:3456::1]/", "IPv6 ULA fc00::/7"],
    ["http://[::ffff:127.0.0.1]/", "IPv4 mapeada a IPv6"],
    ["http://[::ffff:a9fe:a9fe]/", "metadatos mapeados a IPv6"],
    ["http://[64:ff9b::a00:1]/", "NAT64 hacia 10.0.0.1"],
  ] as const) {
    check(`bloquea ${why}: ${raw}`, !checkPreviewUrl(raw).ok);
  }
  check(
    "IPs públicas v4/v6 se aceptan",
    isPublicIpAddress("93.184.216.34") && isPublicIpAddress("2606:2800:220:1:248:1893:25c8:1946") && isPublicIpAddress("8.8.8.8")
  );
  check(
    "IPs privadas v4/v6 se rechazan",
    !isPublicIpAddress("192.168.1.1") && !isPublicIpAddress("fc00::1") && !isPublicIpAddress("fe80::abcd") && !isPublicIpAddress("::") && !isPublicIpAddress("2002:c0a8:0101::1")
  );
  check("parseIPv6 expande :: y rechaza basura", parseIPv6("::1")?.[7] === 1 && parseIPv6("1:2:3:4:5:6:7:8:9") === null && parseIPv6("1::2::3") === null && parseIPv6("1:2:3:4::5:6:7:8") === null);

  // safeFetch: NINGUNA conexión a destinos locales (ni literales ni por DNS).
  for (const target of ["http://127.0.0.1/", "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://localhost:80/"]) {
    let blocked = false;
    try {
      await safeFetch(target, { timeoutMs: 2000, maxBytes: 1000 });
    } catch (error) {
      blocked = error instanceof BlockedTargetError;
    }
    check(`safeFetch rechaza ${target} antes de conectar`, blocked);
  }
  const { assertPublicHost } = await import("@/lib/net/safeFetch");
  const dnsBlocked = await assertPublicHost("localhost").then(
    () => false,
    (error: unknown) => error instanceof BlockedTargetError
  );
  check("DNS: «localhost» resuelve a loopback → bloqueado tras resolver", dnsBlocked);

  const limiter = createRateLimiter({ max: 3, windowMs: 60_000 });
  const t0 = 1_000_000;
  const takes = [limiter.take("u1", t0), limiter.take("u1", t0 + 1), limiter.take("u1", t0 + 2), limiter.take("u1", t0 + 3)];
  check("límite de tasa: 3 por minuto y usuario (el 4.º se rechaza)", takes.join(",") === "true,true,true,false", takes);
  check("límite de tasa: otro usuario no se ve afectado", limiter.take("u2", t0 + 3));
  check("límite de tasa: tras la ventana se libera", limiter.take("u1", t0 + 61_000));

  const lp = read("src/app/api/link-preview/route.ts");
  const sf = read("src/lib/net/safeFetch.ts");
  check("la ruta exige sesión (getRequestUser) y limita por userId", lp.includes("getRequestUser(request)") && /previewLimiter\.take\(caller\.userId\)/.test(lp));
  check("la ruta valida la URL (checkPreviewUrl) y descarga con safeFetch", lp.includes("checkPreviewUrl(rawUrl)") && lp.includes("safeFetch("));
  check("la ruta ya no usa fetch directo ni redirect: \"follow\"", !/\bfetch\(/.test(lp.replace(/safeFetch\(|fetchWithTimeout\(/g, "")) && !lp.includes('redirect: "follow"'));
  check(
    "safeFetch: redirecciones manuales (máx. 3) revalidando URL y DNS en cada salto",
    /SAFE_FETCH_MAX_REDIRECTS = 3/.test(sf) &&
      /for \(let hop = 0;[\s\S]*checkPreviewUrl\(current\)[\s\S]*assertPublicHost\([\s\S]*hop >= maxRedirects/.test(sf)
  );
  check("safeFetch: la IP se revalida al conectar (lookup propio, anti DNS rebinding)", /lookup: guardedLookup/.test(sf));

  // --------------------------------------------------------------------------
  console.log("\n10) Creality K2 SE de punta a punta (Bloque 4)");
  const k2Adapter = getAdapter(k2.ecosystem);
  const bytes = new TextEncoder().encode("; printer_model = Creality K2 SE\nG28\n");
  const piece = { bytes, fileName: "pieza.3mf", mimeType: "model/3mf", description: "Pieza" };
  const openIn = (slicer: "creality-print" | "orcaslicer") =>
    k2Adapter.handoff(k2, piece, { slicer, originalCloudLink: null, fileIsOriginal: true });
  const native: string[] = [];
  let installed = true;
  const desktop = {
    isDesktop: true,
    platform: "win32",
    klipper: {
      status: async (ip: string, port: number) => (native.push(`status ${ip}:${port}`), { ok: true }),
      print: async (ip: string, port: number, name: string, data: Uint8Array) => (native.push(`print ${ip}:${port} ${name} ${data.length}`), { ok: true }),
    },
    slicers: {
      open: async (id: string, name: string) => (native.push(`open ${id} ${name}`), installed ? { ok: true } : { ok: false, notInstalled: true }),
    },
  };
  const w = globalThis as unknown as { window: Record<string, unknown> };
  w.window.location = { hostname: "andros.example", origin: "https://andros.example", href: "https://andros.example/" };
  calls.length = 0;
  const target = { ip: "192.168.1.45", port: 4408 };
  check("web en la nube: sin Wi-Fi directo", !k2Adapter.canUseNetwork());
  w.window.androsDesktop = { isDesktop: true, platform: "win32" };
  check("app de Windows anterior (sin puente Klipper): tampoco, sin error", !k2Adapter.canUseNetwork());
  w.window.androsDesktop = desktop;
  check("app de Windows: Wi-Fi directo", k2Adapter.canUseNetwork());
  await k2Adapter.status!(target);
  await k2Adapter.send!(target, "pieza.gcode", bytes);
  check("app de Windows: estado y envío por el puente nativo, sin pasar por el servidor", native.join("|") === `status 192.168.1.45:4408|print 192.168.1.45:4408 pieza.gcode ${bytes.length}` && calls.length === 0, native);
  native.length = 0;
  const opened = [await openIn("creality-print"), await openIn("orcaslicer")];
  const queue = () => useDownloadPermissionStore.getState().queue;
  check("1 clic: Creality Print y OrcaSlicer, sin descargar nada", native.join("|") === "open creality-print pieza.3mf|open orcaslicer pieza.3mf" && opened.every((o) => o.outcome === "native") && queue().length === 0, native);
  installed = false;
  useDownloadPermissionStore.getState().setModalMounted(1);
  const fallback = openIn("creality-print");
  await new Promise((r) => setTimeout(r, 0));
  check("sin el laminador: se PREGUNTA antes de descargar", queue().length === 1 && queue()[0].phase === "asking" && queue()[0].filename === "pieza.3mf");
  const { declineDownload } = await import("@/lib/downloadWithPermission");
  declineDownload(queue()[0].id);
  const declined = await fallback;
  check("y si se cancela, no se descarga nada", declined.outcome === "none" && declined.notInstalled === true && queue().length === 0, declined);
  delete w.window.androsDesktop;
  w.window.location = { hostname: "localhost", origin: "http://localhost:3000", href: "http://localhost:3000/" };
  responder = () => json({ ok: true });
  calls.length = 0;
  await k2Adapter.send!(target, "pieza.gcode", bytes);
  check(
    "sin la app, en la red local: POST a la ruta con la cabecera del puente",
    k2Adapter.canUseNetwork() && calls[0]?.url === "/api/printer/klipper?action=print&ip=192.168.1.45&port=4408&name=pieza.gcode" &&
      (calls[0].init?.headers as Record<string, string>)[PRINTER_BRIDGE_HEADER] === "1",
    calls.map((c) => c.url)
  );
  const core = path.join(ROOT, "electron", "generated", "klipper.cjs");
  check("el núcleo Klipper compilado para Electron está al día", fs.existsSync(core) && ["readKlipperStatus", "uploadAndPrintKlipper", "parseKlipperTarget"].every((name) => fs.readFileSync(core, "utf8").includes(name)));
  const preload = read("electron/preload.cjs");
  check("preload: canales de la K2 SE y laminadores", ["andros:klipper:status", "andros:klipper:print", "andros:slicers:detect", "andros:slicers:open"].every((c) => preload.includes(c) && main.includes(`ipcMain.handle("${c}"`)));
  const node3d = read("src/components/shared/EngineeringNode.tsx");
  check(
    "ficha sin permiso de edición: imprimir y descargar siguen disponibles, y nada más",
    node3d.includes("[&_[data-view-action]]:pointer-events-auto") && (fileNode.match(/data-view-action\s+onClick=\{\(\) =>\s+(?:setIsPrintOpen\(true\)|void requestFileDownload)/g) ?? []).length === 2 &&
      (fileNode.match(/data-view-action/g) ?? []).length === 2
  );
  check("todas las descargas del diálogo de impresión piden permiso", !/\.download\s*=|download=\{/.test(read("src/components/nodes/Print3DModal.tsx")));

  // --------------------------------------------------------------------------
  console.log("\n11) Motor de laminado en segundo plano (Andros Desktop)");
  const engine = createRequire(path.join(ROOT, "package.json"))(path.join(ROOT, "electron", "slicerEngine.cjs")) as EngineModule;

  // --- Perfiles oficiales
  check("las 21 impresoras del registro tienen perfiles, y no sobra ninguna", PRINTERS.length === 21 && Object.keys(PRINTER_SLICING).sort().join() === [...ids].sort().join());
  const ENGINE_IDS: SliceEngineId[] = ["orcaslicer", "prusaslicer"];
  const mapProblems: string[] = [];
  let combos = 0;
  for (const p of PRINTERS) {
    for (const id of ENGINE_IDS) {
      const mapping = PRINTER_SLICING[p.id][id];
      if (!mapping) continue;
      for (const m of MATERIALS)
        for (const pr of PROFILES) {
          const r = resolveSlicing(p.id, id, pr.id, m.id);
          if (!r) {
            if (!(p.id === "bambu-a1-mini" && m.id === "abs")) mapProblems.push(`${p.id} ${id} ${m.id}`);
            continue;
          }
          combos += 1;
          if (![r.vendor, r.machine, r.model, r.process, r.filament].every((s) => s.trim().length > 2)) mapProblems.push(`${p.id} vacío`);
          if (id === "orcaslicer" && !new RegExp(m.id, "i").test(r.filament)) mapProblems.push(`${p.id} ${r.filament} no es ${m.id}`);
          const layer = Number(/^([\d.]+)mm/.exec(r.process)?.[1]);
          if (!(layer > 0 && layer <= p.nozzleMm * 0.8)) mapProblems.push(`${p.id} capa ${r.process}`);
        }
    }
  }
  check(`Rápido / Estándar / Fuerte × PLA / PETG / ABS en ${combos} combinaciones (solo falta ABS en la A1 Mini: no es oficial)`, mapProblems.length === 0 && combos === 231, [combos, mapProblems.slice(0, 5)]);
  const k2Slice = resolveSlicing(K2_SE_ID, "orcaslicer", "standard", "pla");
  check(
    "K2 SE: máquina, proceso y filamento oficiales",
    k2Slice?.machine === "Creality K2 SE 0.4 nozzle" && k2Slice.process === "0.20mm Standard @Creality K2 SE 0.4 nozzle" && k2Slice.filament === "Generic PLA @K2 SE-all",
    k2Slice
  );
  const machines = PRINTERS.map((p) => PRINTER_SLICING[p.id].orcaslicer.machine);
  check("cada impresora usa una máquina distinta", new Set(machines).size === machines.length);
  check("Adventurer 3 intacta: sigue con su .gx propio, fuera del motor", PRINTER_SLICING["flashforge-adventurer-3"].native === "flashforge-gx" && enginesForPrinter("flashforge-adventurer-3").length === 0);
  check("las otras 20 tienen OrcaSlicer; Prusa y QIDI también PrusaSlicer", PRINTERS.every((p) => p.id === "flashforge-adventurer-3" || enginesForPrinter(p.id).includes("orcaslicer")) && PRINTERS.filter((p) => enginesForPrinter(p.id).includes("prusaslicer")).length === 5);
  check("el G-code oficial de cada impresora se reconoce como suyo", PRINTERS.every((p) => officialGcodeModels(p.id).every((m) => p.ecosystem === "flashforge-tcp" || inspectGcode(`; printer_model = ${m}`, p).verdict === "match")));
  check("el G-code oficial de una impresora no sirve para otra", PRINTERS.every((p) => PRINTERS.every((q) => p.id === q.id || !officialGcodeModels(q.id).some((m) => officialGcodeModels(p.id).includes(m)))));
  // Comprobado con OrcaSlicer 2.5.3 real: sin placa, la CLI usa «Cool Plate» y calienta mal la cama.
  const textured = PRINTERS.filter((p) => buildPlateFor(p.id) === "Textured PEI Plate").map((p) => p.id);
  check("placa oficial: K2 SE y Bambu texturizada; Prusa y QIDI lisa", textured.length === 11 && [K2_SE_ID, "bambu-a1-mini", "bambu-x1c", "elegoo-centauri-carbon"].every((id) => textured.includes(id)) && ["prusa-mk4s", "qidi-q1-pro", "anycubic-kobra-3"].every((id) => !textured.includes(id)), textured);
  check("la placa siempre se pasa a la CLI y nunca es «Cool Plate»", PRINTERS.every((p) => orcaPrinterArgs(p.id)[0] === "--curr-bed-type" && /^(Textured PEI|High Temp) Plate$/.test(orcaPrinterArgs(p.id)[1])));
  check("Kobra 3: zona útil dentro del marco de 2 mm de su perfil", orcaPrinterArgs("anycubic-kobra-3").join(" ").includes("2x2,253x2,253x253,2x253") && PRINTERS.filter((p) => orcaPrinterArgs(p.id).length > 2).length === 1);
  const strong = k2.profiles.pla.strong;
  const on = orcaProcessOverrides(strong, { support: true, brim: true });
  const off = orcaProcessOverrides(strong, { support: false, brim: false });
  check("soportes y borde: true / false (OrcaSlicer)", on.enable_support === "1" && on.support_type === "tree(auto)" && on.brim_type === "outer_only" && off.enable_support === "0" && off.brim_type === "no_brim" && on.wall_loops === "5");
  const pOn = prusaPrintOverrides(strong, { support: true, brim: true });
  const pOff = prusaPrintOverrides(strong, { support: false, brim: false });
  check("soportes y borde: true / false (PrusaSlicer, G-code de texto)", pOn.support_material === "1" && pOn.brim_type === "outer_only" && pOff.support_material === "0" && pOff.brim_type === "no_brim" && pOn.binary_gcode === "0");

  // --- Metadatos
  const orcaMeta = parseGcodeMetadata(
    "; HEADER_BLOCK_START\n; total layer number: 125\n; HEADER_BLOCK_END\nG1 X1 E.1\n; filament used [mm] = 4120.50\n; filament used [g] = 12.29\n; total filament used [g] = 12.29\n; estimated printing time (normal mode) = 1h 2m 3s\n; layer_height = 0.2\n; printer_model = Creality K2 SE\n"
  );
  check(
    "OrcaSlicer: tiempo, gramos, metros, capas, altura y modelo",
    orcaMeta.printTimeSec === 3723 && orcaMeta.filamentGrams === 12.29 && orcaMeta.filamentMeters === 4.12 && orcaMeta.layers === 125 && orcaMeta.layerHeightMm === 0.2 && orcaMeta.printerModel === "Creality K2 SE",
    orcaMeta
  );
  const bblMeta = parseGcodeMetadata("; model printing time: 10m 5s; total estimated time: 17m 6s\n; total filament weight [g] : 3.10,1.05\n");
  check("Bambu: tiempo total (no solo el del modelo) y suma por filamento", bblMeta.printTimeSec === 1026 && bblMeta.filamentGrams === 4.15, bblMeta);
  const crlfMeta = parseGcodeMetadata("; estimated printing time (normal mode) = 1d 3h 0m 5s\r\n; total filament used [g] = 410.5\r\n");
  check("impresión de más de un día y finales de línea de Windows", crlfMeta.printTimeSec === 97205 && crlfMeta.filamentGrams === 410.5, crlfMeta);
  check("sin datos → null (nunca se inventa una estimación)", Object.values(parseGcodeMetadata("G28\nG1 X1 E1\n")).every((v) => v === null));
  check("valores corruptos → null", parseSlicerDuration("pronto") === null && parseGcodeMetadata("; filament used [g] = abc\n; layer_height = -\n").filamentGrams === null);

  // --- Rutas inseguras
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "andros-verify-"));
  try {
    const base = path.join(sandbox, "base");
    const outside = path.join(sandbox, "fuera");
    fs.mkdirSync(base);
    fs.mkdirSync(outside);
    const blocked = (parts: string[]) => {
      try {
        engine.resolveInside(base, ...parts);
        return false;
      } catch {
        return true;
      }
    };
    const badPaths = [["..", "fuera"], ["a", "..", "..", "fuera"], ["..\\fuera"], ["C:\\Windows\\System32\\cmd.exe"], ["/etc/passwd"], ["\\\\servidor\\c$"], ["a\0b"], ["x.gcode:oculto"], ["a;b"], ["a|b"], [""], ["."], [".."]];
    const leakedPaths = badPaths.filter((parts) => !blocked(parts));
    check(`bloquea ${badPaths.length} rutas inseguras (.., absolutas, UNC, NUL, flujos ADS, separadores)`, leakedPaths.length === 0, leakedPaths);
    check("acepta rutas normales dentro de la carpeta", !blocked(["out", "plate_1.gcode"]) && engine.isPathInside(path.join(base, "x"), base) && !engine.isPathInside(base, base) && !engine.isPathInside(`${base}-otra`, base));
    fs.symlinkSync(outside, path.join(base, "enlace"), "junction");
    check("un enlace (junction) que sale de la carpeta se bloquea", blocked(["enlace"]));

    // --- Petición
    const good = { jobId: "trabajo-0001", printerId: K2_SE_ID, profile: "standard", material: "pla", support: true, brim: false };
    const refused = (over: Record<string, unknown>) => {
      try {
        engine.parseRequest({ ...good, ...over });
        return false;
      } catch {
        return true;
      }
    };
    check("petición válida aceptada", !refused({}));
    const badRequests: Record<string, unknown>[] = [
      { printerId: "../../etc" }, { printerId: "__proto__" }, { printerId: "constructor" }, { printerId: 7 }, { printerId: "flashforge-adventurer-3" },
      { profile: "toString" }, { profile: "--load x" }, { material: "nylon" }, { support: "true" }, { brim: 1 }, { jobId: "../x" }, { jobId: "" },
    ];
    check(`${badRequests.length} peticiones manipuladas rechazadas`, badRequests.every(refused), badRequests.filter((r) => !refused(r)));
    const stl = new Uint8Array(84 + 50 * 2);
    new DataView(stl.buffer).setUint32(80, 2, true);
    const stlOk = (data: unknown) => {
      try {
        engine.assertBinaryStl(data);
        return true;
      } catch {
        return false;
      }
    };
    const zip = new Uint8Array(400);
    zip.set([0x50, 0x4b, 3, 4]);
    check("solo STL binario exacto: ni .3mf (puede traer post_process), ni truncado, ni texto", stlOk(stl) && !stlOk(zip) && !stlOk(stl.slice(0, 150)) && !stlOk("solid x") && !stlOk(null));

    // --- Laminador simulado en una instalación de prueba
    const programs = path.join(sandbox, "Programas");
    const orcaHome = path.join(programs, "OrcaSlicer");
    const profiles = path.join(orcaHome, "resources", "profiles");
    const put = (file: string, body: unknown) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
    };
    const env = { ProgramFiles: programs };
    check("sin instalar: no se detecta nada y no se expone ninguna ruta", engine.detectEngines({ env }).every((e) => !e.installed && Object.keys(e).sort().join() === "id,installed,name"));
    check("motor desconocido → null", engine.findEngineExe("../cmd", { env }) === null && engine.findEngineExe("__proto__", { env }) === null);
    const bundled = path.join(sandbox, "recursos");
    put(path.join(bundled, "slicer", "OrcaSlicer", "orca-slicer.exe"), "x");
    check("se detecta en resources/slicer de Andros Desktop", engine.findEngineExe("orcaslicer", { env: {}, resourcesDirs: [bundled] })?.startsWith(bundled) === true);
    put(path.join(orcaHome, "orca-slicer.exe"), "x");
    check("se detecta en Archivos de programa", engine.detectEngines({ env }).find((e) => e.id === "orcaslicer")?.installed === true);

    const K2M = "Creality K2 SE 0.4 nozzle";
    const K2P = "0.20mm Standard @Creality K2 SE 0.4 nozzle";
    const K2F = "Generic PLA @K2 SE-all";
    put(path.join(profiles, "Creality.json"), {
      machine_list: [{ name: "base_m", sub_path: "machine/base_m.json" }, { name: "plantilla", sub_path: "machine/plantilla.json" }, { name: K2M, sub_path: "machine/k2.json" }],
      process_list: [{ name: "base_p", sub_path: "process/base_p.json" }, { name: K2P, sub_path: "process/k2.json" }],
      filament_list: [{ name: K2F, sub_path: "filament/k2.json" }, { name: "fuga", sub_path: "../../../../fuera/x.json" }, { name: "bucle", sub_path: "filament/bucle.json" }],
    });
    put(path.join(profiles, "OrcaFilamentLibrary.json"), { filament_list: [{ name: "lib_pla", sub_path: "filament/lib.json" }] });
    put(path.join(profiles, "OrcaFilamentLibrary", "filament", "lib.json"), { name: "lib_pla", filament_type: ["PLA"], nozzle_temperature: ["200"] });
    put(path.join(profiles, "Creality", "machine", "base_m.json"), { name: "base_m", gcode_flavor: "klipper", machine_start_gcode: "BASE", printable_height: "1" });
    put(path.join(profiles, "Creality", "machine", "plantilla.json"), { name: "plantilla", machine_start_gcode: "PLANTILLA" });
    put(path.join(profiles, "Creality", "machine", "k2.json"), { name: K2M, inherits: "base_m", include: ["plantilla"], instantiation: "true", printer_model: "Creality K2 SE", printable_height: "245" });
    put(path.join(profiles, "Creality", "process", "base_p.json"), { name: "base_p", layer_height: "0.3", wall_loops: "2", post_process: ["malware.exe"] });
    put(path.join(profiles, "Creality", "process", "k2.json"), { name: K2P, inherits: "base_p", layer_height: "0.2", compatible_printers: [K2M] });
    put(path.join(profiles, "Creality", "filament", "k2.json"), { name: K2F, inherits: "lib_pla", nozzle_temperature: ["220"] });
    put(path.join(profiles, "Creality", "filament", "bucle.json"), { name: "bucle", inherits: "bucle" });
    const flat = engine.flattenOrcaPreset(profiles, "Creality", "machine", K2M);
    check("herencia: padre → plantilla → claves propias, sin restos", flat.gcode_flavor === "klipper" && flat.machine_start_gcode === "PLANTILLA" && flat.printable_height === "245" && !("inherits" in flat) && !("include" in flat), flat);
    check("filamento que hereda de la biblioteca común", engine.flattenOrcaPreset(profiles, "Creality", "filament", K2F).filament_type?.toString() === "PLA");
    const throws = (fn: () => unknown) => {
      try {
        fn();
        return null;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
    put(path.join(outside, "x.json"), { name: "fuga", secreto: true });
    check("un sub_path que sale de la carpeta del fabricante se bloquea", throws(() => engine.flattenOrcaPreset(profiles, "Creality", "filament", "fuga")) === "Ruta no permitida.");
    check("herencia circular se corta", Boolean(throws(() => engine.flattenOrcaPreset(profiles, "Creality", "filament", "bucle"))?.includes("circular")));
    check("perfil ausente → pide actualizar el laminador", Boolean(throws(() => engine.flattenOrcaPreset(profiles, "Creality", "machine", "no-existe"))?.includes("Actualízalo")));

    interface Run {
      exe: string;
      args: string[];
      options: Record<string, unknown>;
      presets: Record<string, Record<string, unknown>>;
      ini: string;
    }
    const runs: Run[] = [];
    const PLATE = "; curr_bed_type = Textured PEI Plate\n; textured_plate_temp_initial_layer = 60\n";
    let gcodeBody = "; printer_model = Creality K2 SE\n; curr_bed_type = Textured PEI Plate\n; textured_plate_temp_initial_layer = 60\nG1 X10 Y10 E.5\n; estimated printing time (normal mode) = 42m 0s\n; total filament used [g] = 8.4\n";
    let exitError: unknown = null;
    let lines = ["[info] default_status: percent=15, warning_step=-1, message=Slicing mesh, message_type=0", "[info] percent=85, warning_step=-1, message=Generating G-code, message_type=0"];
    const fakeExec: FakeExec = (exe, args, options, done) => {
      const child = { stdout: new EventEmitter(), stderr: new EventEmitter() };
      setImmediate(() => {
        const orca = args.includes("--outputdir");
        const json = (f: string) => JSON.parse(fs.readFileSync(f, "utf8")) as Record<string, unknown>;
        const [m, p] = orca ? args[args.indexOf("--load-settings") + 1].split(";") : [];
        runs.push({
          exe, args, options,
          presets: orca ? { machine: json(m), process: json(p), filament: json(args[args.indexOf("--load-filaments") + 1]) } : {},
          ini: orca ? "" : fs.readFileSync(args[args.indexOf("--load") + 1], "utf8"),
        });
        // OrcaSlicer en Windows escribe el avance en el registro, no en la salida.
        if (orca) fs.writeFileSync(args[args.indexOf("--logfile") + 1], `${lines.join("\r\n")}\r\n`);
        child.stderr.emit("data", `${lines.join("\r\n")}\r\n`.replace(/percent=/g, "x="));
        if (gcodeBody) fs.writeFileSync(orca ? path.join(args[args.indexOf("--outputdir") + 1], "plate_1.gcode") : args[args.indexOf("--output") + 1], gcodeBody);
        done(exitError);
      });
      return child;
    };
    const tempRoot = path.join(sandbox, "tmp");
    const options = { env, tempRoot, execFileImpl: fakeExec };
    const progress: SliceProgress[] = [];
    const done = await engine.slice({ request: good, data: stl, onProgress: (p) => progress.push(p), options });
    const run = runs[0];
    check("K2 SE: lamina y devuelve G-code, 42 min y 8.4 g", done.ok && done.engine === "orcaslicer" && done.metadata?.printTimeSec === 2520 && done.metadata.filamentGrams === 8.4 && done.metadata.printerModel === "Creality K2 SE", done.error);
    check("execFile sin shell, sin ventana y con tiempo límite", run.options.shell === false && run.options.windowsHide === true && Number(run.options.timeout) > 0 && run.exe === path.join(orcaHome, "orca-slicer.exe"));
    check("CLI: --slice 0, --outputdir, carpeta de datos aislada y todas las rutas dentro del trabajo", ["--slice", "--outputdir", "--datadir"].every((a) => run.args.includes(a)) && run.args[run.args.indexOf("--slice") + 1] === "0" && run.args.filter((a) => path.isAbsolute(a)).flatMap((a) => a.split(";")).every((a) => engine.isPathInside(a, fs.realpathSync(tempRoot))), run.args);
    check("CLI: placa de la K2 SE y avance leído del registro del trabajo", run.args[run.args.indexOf("--curr-bed-type") + 1] === "Textured PEI Plate" && progress.some((p) => p.percent === 15) && progress.some((p) => p.percent === 85), progress);
    check("el laminador no hereda claves del entorno", !Object.keys(run.options.env as object).some((k) => /key|token|secret|supabase|andros/i.test(k)));
    check("perfil: oficial + soportes + paredes de Andros, sin post_process", run.presets.process.layer_height === "0.2" && run.presets.process.enable_support === "1" && run.presets.process.wall_loops === "3" && String(run.presets.process.post_process) === "" && run.presets.machine.printer_model === "Creality K2 SE");
    const stageOrder = SLICE_STAGES.map((s) => s.id);
    const seen = progress.map((p) => stageOrder.indexOf(p.stage));
    check("progreso: malla → capas → G-code, sin retroceder", [0, 1, 2].every((i) => seen.includes(i)) && seen.every((s, i) => i === 0 || s >= seen[i - 1]) && progress.every((p) => p.jobId === good.jobId), progress);
    check("las 4 etapas se llaman como pide el flujo", SLICE_STAGES.map((s) => s.label).join(" → ") === "Preparando malla → Calculando soportes y capas → Generando G-code → Enviando a impresora");
    check("progreso de PrusaSlicer y texto suelto", engine.parseProgressLine("42 => Generating perimeters")?.stage === "layers" && engine.parseProgressLine("88 => Exporting G-code")?.stage === "gcode" && engine.parseProgressLine("hola") === null);
    check("no queda ningún archivo temporal", fs.readdirSync(tempRoot).length === 0);

    gcodeBody = gcodeBody.replace("Creality K2 SE", "Creality K1 Max");
    check("G-code de otra máquina → descartado", (await engine.slice({ request: good, data: stl, options })).data === undefined);
    for (const [why, plate] of [
      ["cama a 0 °C", "; curr_bed_type = Textured PEI Plate\n; textured_plate_temp_initial_layer = 0\n"],
      ["otra placa", "; curr_bed_type = Cool Plate\n; textured_plate_temp_initial_layer = 60\n"],
      ["sin datos de placa", ""],
    ]) {
      gcodeBody = `; printer_model = Creality K2 SE\n${plate}G1 X10 Y10 E.5\n`;
      check(`G-code con ${why} → descartado`, Boolean((await engine.slice({ request: good, data: stl, options })).error?.includes("cama")));
    }
    gcodeBody = `; printer_model = Creality K2 SE\n${PLATE}G28\n`;
    check("G-code sin extrusiones → descartado", !(await engine.slice({ request: good, data: stl, options })).ok);
    gcodeBody = "";
    exitError = Object.assign(new Error("x"), { code: 4294967247 });
    lines = ["C:\\Users\\alguien\\secreto.stl Nothing to be sliced"];
    const failure = await engine.slice({ request: good, data: stl, options });
    check("fallo del laminador: mensaje claro y sin rutas del equipo", !failure.ok && Boolean(failure.error?.includes("no cabe")) && !/[A-Z]:\\|alguien/.test(failure.error ?? ""), failure.error);
    lines = [];
    for (const [code, text] of [[-50, "zona útil"], [-64, "zona útil"], [-61, "placa"], [-59, "compleja"], [-5, "Actualízalo"]] as const) {
      exitError = Object.assign(new Error("x"), { code: code >>> 0 });
      check(`código ${code} de OrcaSlicer (Windows lo da sin signo) → mensaje claro`, Boolean((await engine.slice({ request: good, data: stl, options })).error?.includes(text)));
    }
    const controller = new AbortController();
    controller.abort();
    check("cancelar no devuelve nada que imprimir", (await engine.slice({ request: good, data: stl, options, signal: controller.signal })).cancelled === true);
    check("los fallos tampoco dejan temporales", fs.readdirSync(tempRoot).length === 0);
    const before = runs.length;
    const rejectedRuns = [
      await engine.slice({ request: { ...good, printerId: "../x" }, data: stl, options }),
      await engine.slice({ request: good, data: zip, options }),
      await engine.slice({ request: { ...good, printerId: "bambu-a1-mini", material: "abs" }, data: stl, options }),
    ];
    check("petición o pieza no válida: ni siquiera se ejecuta el laminador", rejectedRuns.every((r) => !r.ok && Boolean(r.error)) && runs.length === before, rejectedRuns);
    check("sin motor instalado → asistente (notInstalled)", (await engine.slice({ request: good, data: stl, options: { ...options, env: {} } })).notInstalled === true);

    // Instalaciones con perfiles en caché (.opc, OrcaSlicer ≥ 2.5)
    exitError = null;
    gcodeBody = `; printer_model = Creality K2 SE\n${PLATE}G1 X10 Y10 E.5\n`;
    fs.rmSync(path.join(profiles, "Creality.json"));
    put(path.join(profiles, "Creality.opc"), "cache");
    put(path.join(profiles, "OrcaFilamentLibrary.opc"), "cache");
    runs.length = 0;
    const opc = await engine.slice({ request: good, data: stl, options });
    const opcRun = runs[0];
    const userDir = opcRun && path.join(opcRun.args[opcRun.args.indexOf("--datadir") + 1], "user", "default");
    check(
      "perfiles en caché (.opc): heredan del oficial por nombre dentro de la carpeta de datos aislada",
      opc.ok && opcRun.presets.machine.inherits === K2M && opcRun.presets.process.inherits === K2P && opcRun.presets.filament.inherits === K2F &&
        opcRun.presets.process.enable_support === "1" && opcRun.args[opcRun.args.indexOf("--load-settings") + 1].split(";").every((f) => engine.isPathInside(f, userDir)),
      opc.error
    );
    fs.rmSync(path.join(profiles, "Creality.opc"));
    check("OrcaSlicer sin perfiles de la marca → pide actualizar", Boolean((await engine.slice({ request: good, data: stl, options })).error?.includes("Actualízalo")));

    // PrusaSlicer (MK4S)
    const prusaHome = path.join(programs, "Prusa3D", "PrusaSlicer");
    put(path.join(prusaHome, "prusa-slicer-console.exe"), "x");
    put(
      path.join(prusaHome, "resources", "profiles", "PrusaResearch.ini"),
      "[vendor]\nname = Prusa\n[printer:*base*]\nprinter_model = X\nbed_shape = 0x0\n[printer:HF]\ninherits = *base*\nprinter_model = MK4S\nbinary_gcode = 1\n[printer:Original Prusa MK4S 0.4 nozzle]\ninherits = HF; *base2*\nstart_gcode = M104 S{temperature}\\nG28 ; home\n[printer:*base2*]\nnozzle_diameter = 0.4\n[print:0.20mm SPEED @MK4S 0.4]\nperimeters = 2\npost_process = malware.exe\ncompatible_printers_condition = x\n[filament:Generic PLA @MK4S]\ntemperature = 215\n"
    );
    gcodeBody = "; printer_model = MK4S\nG1 X10 Y10 E.5\n";
    runs.length = 0;
    const mk4 = await engine.slice({ request: { ...good, printerId: "prusa-mk4s" }, data: stl, options });
    const ini = runs[0]?.ini ?? "";
    check("MK4S con PrusaSlicer: --export-gcode, herencia del .ini y G-code de texto", mk4.ok && mk4.engine === "prusaslicer" && runs[0].args.includes("--export-gcode") && /^printer_model = MK4S$/m.test(ini) && /^nozzle_diameter = 0.4$/m.test(ini) && /^start_gcode = M104 S\{temperature\}\\nG28 ; home$/m.test(ini) && /^binary_gcode = 0$/m.test(ini) && /^support_material = 1$/m.test(ini), mk4.error ?? ini);
    check("el .ini no conserva post_process ni condiciones", !/post_process|compatible_|inherits/.test(ini));

    // --- Instalación
    const opened: string[] = [];
    const openDownloadPage = (url: string) => opened.push(url);
    const noWinget = await engine.installEngine("orcaslicer", { openDownloadPage, options: { env: {}, wingetPath: null } });
    check("sin winget: abre la página oficial (https) y lo dice", !noWinget.ok && noWinget.openedDownloadPage === true && opened[0] === "https://github.com/OrcaSlicer/OrcaSlicer/releases/latest", opened);
    const installs: string[][] = [];
    const installHome = path.join(sandbox, "Instalado");
    const fakeInstall = (works: boolean): FakeExec => (_exe, args, o, finish) => {
      installs.push([String(o.shell), ...args]);
      if (works) put(path.join(installHome, "OrcaSlicer", "orca-slicer.exe"), "x");
      setImmediate(() => finish(null));
      return { stdout: new EventEmitter(), stderr: new EventEmitter() };
    };
    const installOptions = { env: { ProgramFiles: installHome }, wingetPath: "winget.exe" };
    const badInstall = await engine.installEngine("orcaslicer", { openDownloadPage, options: { ...installOptions, execFileImpl: fakeInstall(false) } });
    const okInstall = await engine.installEngine("orcaslicer", { openDownloadPage, options: { ...installOptions, execFileImpl: fakeInstall(true) } });
    check("winget: id exacto, origen oficial, sin shell; el éxito se comprueba en disco", !badInstall.ok && okInstall.ok && installs[0][0] === "false" && installs[0].includes("SoftFever.OrcaSlicer") && installs[0].includes("--exact"), installs);
    check("instalar un motor desconocido se rechaza", !(await engine.installEngine("calc.exe", { openDownloadPage, options: {} })).ok && !(await engine.installEngine("constructor", { openDownloadPage, options: {} })).ok);
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }

  // --- De extremo a extremo: G-code del motor → Moonraker de la K2 SE
  const k2Gcode = new TextEncoder().encode("; printer_model = Creality K2 SE\nG1 X10 Y10 E.5\n; total filament used [g] = 8.4\n");
  check("el G-code del motor pasa el control de impresora antes de enviarse", inspectGcode(gcodeTextSample(k2Gcode), k2).verdict === "match" && inspectGcode(gcodeTextSample(k2Gcode), k1).verdict === "mismatch");
  for (const port of [7125, 4408]) {
    responder = () => json({ result: { item: { path: "ANDROS_pieza.gcode" }, print_started: true } });
    calls.length = 0;
    const sent = await uploadAndPrintKlipper({ ip: "192.168.1.45", port }, "ANDROS_pieza.gcode", k2Gcode);
    check(`K2 SE por ${port}: sube e inicia la impresión`, sent.ok && calls[0].url === `http://192.168.1.45:${port}/server/files/upload` && (calls[0].init?.body as FormData).get("print") === "true");
  }

  // --- Cableado Electron + diálogo
  const channels = ["detect", "slice", "cancel", "install", "download-page"].map((c) => `andros:engine:${c}`);
  check("preload y main: los 5 canales del motor, todos con assertTrusted", channels.every((c) => preload.includes(`"${c}"`) && new RegExp(`ipcMain\\.handle\\("${c}"[^\\n]*\\n\\s*assertTrusted\\(event\\);`).test(main)));
  const engineSource = read("electron/slicerEngine.cjs");
  check("el motor solo usa execFile (ni exec, ni spawn, ni shell)", engineSource.includes('const { execFile } = require("node:child_process")') && (engineSource.match(/shell: false/g) ?? []).length === 1 && !/shell: true|\bspawn\(|\bexecSync\(|[^.\w]exec\(/.test(engineSource));
  const builder = read("electron-builder.yml");
  check("el instalador de Windows incluye el motor y sus perfiles", builder.includes("electron/slicerEngine.cjs") && builder.includes("electron/generated/slicer.cjs"));
  const modal = read("src/components/nodes/Print3DModal.tsx");
  check("diálogo: botones «Laminar e Imprimir Ahora» / «Laminar y Descargar G-code» y «Soportes automáticos»", ["Laminar e Imprimir Ahora", "Laminar y Descargar G-code", 'label="Soportes automáticos"'].every((s) => modal.includes(s)));
  check("diálogo: el G-code se descarga siempre con permiso", /const downloadSliced = async[\s\S]{0,120}await downloadBytes\(/.test(modal) && /function downloadBytes[\s\S]{0,200}return requestFileDownload\(/.test(modal));
  check("diálogo: se controla la impresora antes de enviar y cerrar cancela", /inspectGcode\(gcodeTextSample\(job\.bytes\), printer\)[\s\S]{0,900}sendKlipperBytes\(job\.bytes\)/.test(modal) && modal.includes("void engineBridge?.cancel(sliceJobRef.current)"));
  check("diálogo: al motor va un STL generado aquí, nunca el archivo original", /const stl = buildPreparedStl\(/.test(modal) && !/engineBridge\.slice\([\s\S]{0,200}downloadUrl/.test(modal));

  console.log(`\n${passed} correctas, ${failed} fallidas.`);
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
