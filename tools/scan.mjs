#!/usr/bin/env node
// ============================================================================
// tools/scan.mjs —— 扫 cartridges/ 生成内置卡带索引
//
// 用法：node tools/scan.mjs
// 产出：cartridges/index.json
//   [{ id, title, subject, file, questions, totalScore }]  按 title 排序
//
// 只有过校验的卡带才进索引；坏卡带打一行警告后跳过，不写进 index
// （app 启动时 loadBuiltin() 会照着索引去拉文件，索引里不能有装不进来的东西）。
// 规则与 app/js/cart.js 共用 app/js/cart-rules.mjs。
// ============================================================================

import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkCart, compareByTitle, countQuestions, sumPoints } from '../app/js/cart-rules.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CART_DIR = path.join(ROOT, 'cartridges');
const INDEX_FILE = path.join(CART_DIR, 'index.json');

async function main() {
  let names = [];
  try {
    names = await fs.readdir(CART_DIR);
  } catch (err) {
    console.error(`[scan] 读不到 ${path.relative(ROOT, CART_DIR)}：${err.code || err.message}`);
    process.exit(1);
  }

  const files = names.filter((name) => name.endsWith('.cart.json')).sort();
  const entries = [];
  const skipped = [];

  for (const file of files) {
    const full = path.join(CART_DIR, file);
    let text;
    try {
      text = await fs.readFile(full, 'utf8');
    } catch (err) {
      skipped.push({ file, reason: `读不到：${err.code || err.message}` });
      continue;
    }

    let raw;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      skipped.push({ file, reason: `JSON 解析失败：${err.message}` });
      continue;
    }

    const checked = checkCart(raw);
    if (!checked.ok) {
      const first = checked.errors[0];
      const more = checked.errors.length > 1 ? ` 等 ${checked.errors.length} 条` : '';
      skipped.push({ file, reason: `${first.qid || first.path}：${first.message}${more}` });
      continue;
    }

    const cart = checked.cart;
    entries.push({
      id: cart.id,
      title: cart.title,
      subject: cart.subject,
      file,
      revision: createHash('sha256').update(text).digest('hex'),
      questions: countQuestions(cart),
      totalScore: sumPoints(cart),
    });
  }

  entries.sort(compareByTitle);

  for (const item of skipped) {
    console.warn(`[scan] 跳过 ${item.file} —— ${item.reason}`);
  }

  const body = `${JSON.stringify(entries, null, 2)}\n`;
  await fs.writeFile(INDEX_FILE, body, 'utf8');

  console.log(`[scan] ${files.length} 个 .cart.json → 收录 ${entries.length} 张，跳过 ${skipped.length} 张`);
  console.log(`[scan] 写入 ${path.relative(ROOT, INDEX_FILE)}`);
  for (const entry of entries) {
    console.log(`  ${entry.id}  ${entry.title}  ${entry.questions}题 ${entry.totalScore}分  ${entry.file}`);
  }
}

main().catch((err) => {
  console.error('[scan] 失败：', err);
  process.exit(1);
});
