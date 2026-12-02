// ============================================================================
// ANDROS — ICONOS DE LA APP A PARTIR DEL SVG OFICIAL
// Ejecuta: npm run icons   (solo si cambia src/app/icon.svg)
//
// El doble chevrón de src/app/icon.svg es la única fuente: cada tamaño se
// dibuja desde el vector (no se reescala un PNG), así que sale nítido.
//   electron/icon.ico, icon.png        ventana, notificaciones e instalador
//   public/icons/icon.ico, icon.png    los mismos, servidos por la web
//   public/icons/icon-192 / 512.png    PWA
//   public/icons/icon-maskable-512.png PWA con recorte del sistema (zona segura)
//   public/icons/apple-touch-icon.png  pantalla de inicio (sin transparencia)
//   src/app/favicon.ico                pestaña del navegador
// `sharp` llega con Next.js: no hay dependencias nuevas.
// ============================================================================

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = fs.readFileSync(path.join(ROOT, "src/app/icon.svg"), "utf8");

function swap(svg, from, to) {
  if (!svg.includes(from)) throw new Error(`src/app/icon.svg ya no contiene ${from}: revisa scripts/build-icons.mjs`);
  return svg.replace(from, to);
}

/** Fondo a sangre: el sistema pone su propia forma. `scale` = tamaño de la marca. */
function fullBleed(scale) {
  const offset = Number((16 - 16 * scale).toFixed(3));
  return swap(swap(SOURCE, ' rx="7"', ""), "translate(3.2 3.2) scale(0.8)", `translate(${offset} ${offset}) scale(${scale})`);
}

const draw = (svg, size) => sharp(Buffer.from(swap(svg, "<svg ", `<svg width="${size}" height="${size}" `)));
const png = (svg, size) => draw(svg, size).png({ compressionLevel: 9 }).toBuffer();

/** Entrada BMP de 32 bits: la que mejor leen el instalador y el Explorador en tamaños chicos. */
async function bmpEntry(svg, size) {
  const rgba = await draw(svg, size).ensureAlpha().raw().toBuffer();
  const maskRow = Math.ceil(size / 32) * 4;
  const out = Buffer.alloc(40 + size * size * 4 + maskRow * size);
  out.writeUInt32LE(40, 0);
  out.writeInt32LE(size, 4);
  out.writeInt32LE(size * 2, 8); // imagen + máscara
  out.writeUInt16LE(1, 12);
  out.writeUInt16LE(32, 14);
  out.writeUInt32LE(size * size * 4 + maskRow * size, 20);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const from = (y * size + x) * 4;
      const to = 40 + ((size - 1 - y) * size + x) * 4;
      out[to] = rgba[from + 2];
      out[to + 1] = rgba[from + 1];
      out[to + 2] = rgba[from];
      out[to + 3] = rgba[from + 3];
      if (rgba[from + 3] === 0) out[40 + size * size * 4 + (size - 1 - y) * maskRow + (x >> 3)] |= 0x80 >> (x & 7);
    }
  }
  return out;
}

async function ico(svg, sizes) {
  const images = await Promise.all(sizes.map((size) => (size >= 256 ? png(svg, size) : bmpEntry(svg, size))));
  const header = Buffer.alloc(6 + 16 * sizes.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(sizes.length, 4);
  let offset = header.length;
  images.forEach((image, i) => {
    const at = 6 + 16 * i;
    header[at] = sizes[i] % 256; // 0 = 256
    header[at + 1] = sizes[i] % 256;
    header.writeUInt16LE(1, at + 4);
    header.writeUInt16LE(32, at + 6);
    header.writeUInt32LE(image.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += image.length;
  });
  return Buffer.concat([header, ...images]);
}

const appIco = await ico(SOURCE, [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]);
const icon512 = await png(SOURCE, 512);

const files = {
  "electron/icon.ico": appIco,
  "electron/icon.png": icon512,
  "public/icons/icon.ico": appIco,
  "public/icons/icon.png": icon512,
  "public/icons/icon-192.png": await png(SOURCE, 192),
  "public/icons/icon-512.png": icon512,
  // Zona segura de un icono recortable: círculo del 80 % del lado.
  "public/icons/icon-maskable-512.png": await png(fullBleed(0.72), 512),
  "public/icons/apple-touch-icon.png": await draw(fullBleed(0.8), 180).removeAlpha().png({ compressionLevel: 9 }).toBuffer(),
  "src/app/favicon.ico": await ico(SOURCE, [16, 32, 48]),
};

for (const [file, data] of Object.entries(files)) {
  fs.writeFileSync(path.join(ROOT, file), data);
  console.log(`✓ ${file} (${Math.max(1, Math.round(data.length / 1024))} KB)`);
}
