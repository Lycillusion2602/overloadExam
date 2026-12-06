#!/usr/bin/env node
// ============================================================================
// tools/make-icons.mjs —— 生成 PWA 图标（192 / 512）
//
// 零依赖：只用 node:zlib 手写 PNG（IHDR / IDAT / IEND），不装 sharp / canvas。
// 图形照品牌标：米白底 #FBF6EE + 三条黛青 #2E5F66 竖条（比例 8 : 16 : 12，
// 底对齐，条宽 3 / 间距 4 —— 与 app.css 的 .brand-mark 同一套数字，按 192 放大）。
//
// 用法：node tools/make-icons.mjs
// 输出：app/assets/icon-192.png、app/assets/icon-512.png
// ============================================================================

import { deflateSync } from 'node:zlib';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(HERE, '..', 'app', 'assets');

// 色板 v4.1（与 app/css/app.css 一致，不引入第 10 个颜色）
const BG = [0xfb, 0xf6, 0xee]; // #FBF6EE
const BAR = [0x2e, 0x5f, 0x66]; // #2E5F66 黛青

// 192 基准几何：条宽 20 / 间距 16 / 高 56·112·84 / 基线 152（上留 40 下留 40）
const BASE = 192;
const BASE_BAR = 20;
const BASE_GAP = 16;
const BASE_HEIGHTS = [56, 112, 84];
const BASE_BASELINE = 152;

/* --------------------------------------------------------------------------
   PNG 底层：CRC32 + 分块
   -------------------------------------------------------------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** chunk = 长度(4) + 类型(4) + 数据 + CRC(4)，CRC 覆盖「类型 + 数据」 */
function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([length, tag, data, crc]);
}

/* --------------------------------------------------------------------------
   画一张：RGB 8bit、无滤波、不交错
   -------------------------------------------------------------------------- */

function geometry(size) {
  const scale = size / BASE;
  const barW = Math.max(1, Math.round(BASE_BAR * scale));
  const gap = Math.max(1, Math.round(BASE_GAP * scale));
  const heights = BASE_HEIGHTS.map((value) => Math.max(1, Math.round(value * scale)));
  const baseline = Math.round(BASE_BASELINE * scale);
  const total = barW * heights.length + gap * (heights.length - 1);
  const left = Math.round((size - total) / 2);
  return { barW, gap, heights, baseline, left };
}

function makePng(size) {
  const { barW, gap, heights, baseline, left } = geometry(size);
  const stride = size * 3 + 1; // 每行：1 字节滤波类型 + RGB
  const raw = Buffer.alloc(size * stride);

  // 铺底：每行 filter=0，其余填米白
  for (let y = 0; y < size; y += 1) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < size; x += 1) {
      const at = row + 1 + x * 3;
      raw[at] = BG[0];
      raw[at + 1] = BG[1];
      raw[at + 2] = BG[2];
    }
  }

  // 三条竖条：底对齐，从左往右
  let cursor = left;
  for (const height of heights) {
    const top = baseline - height;
    for (let y = Math.max(0, top); y < Math.min(size, baseline); y += 1) {
      const row = y * stride;
      for (let x = cursor; x < cursor + barW; x += 1) {
        if (x < 0 || x >= size) continue;
        const at = row + 1 + x * 3;
        raw[at] = BAR[0];
        raw[at + 1] = BAR[1];
        raw[at + 2] = BAR[2];
      }
    }
    cursor += barW + gap;
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type：truecolor RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* --------------------------------------------------------------------------
   落盘
   -------------------------------------------------------------------------- */

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  for (const size of [192, 512]) {
    const file = path.join(OUT_DIR, `icon-${size}.png`);
    await writeFile(file, makePng(size));
    const info = await stat(file);
    console.log(`  ${path.relative(process.cwd(), file)}  ${info.size} 字节  ${size}×${size}`);
  }
  console.log('  图标生成完毕（米白底 + 三条黛青竖条）');
}

main().catch((err) => {
  console.error('[make-icons] 失败', err);
  process.exitCode = 1;
});
