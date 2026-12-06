#!/usr/bin/env node
// ============================================================================
// tools/validate.mjs —— 卡带校验器（Node CLI，零依赖）
//
// 用法：
//   node tools/validate.mjs <file.cart.json> [...]
//   node tools/validate.mjs --json <file.cart.json> [...]
//
// 规则不在这里：与 app/js/cart.js 共用 app/js/cart-rules.mjs 那一份实现。
// 有错 exit 1，全过 exit 0（并打印 OK <id> <title> <n>题 <分>分）。
// ============================================================================

import fs from 'node:fs/promises';
import path from 'node:path';
import { checkCart, countQuestions, sumPoints } from '../app/js/cart-rules.mjs';

const USAGE = `用法：
  node tools/validate.mjs <file.cart.json> [...]
  node tools/validate.mjs --json <file.cart.json> [...]

有错 exit 1，全过 exit 0。`;

const argv = process.argv.slice(2);
const asJson = argv.includes('--json');
const wantsHelp = argv.includes('--help') || argv.includes('-h');
const files = argv.filter((arg) => !arg.startsWith('-'));

if (wantsHelp) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}

if (files.length === 0) {
  process.stderr.write(`${USAGE}\n`);
  process.exit(1);
}

/** 逐份校验，返回给打印用的结果 */
async function validateFile(file) {
  const label = path.basename(file);

  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (err) {
    return {
      file: label,
      ok: false,
      errors: [{ path: 'file', message: `读不到：${err && err.code ? err.code : err.message}` }],
    };
  }

  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { file: label, ok: false, errors: [{ path: 'file', message: `JSON 解析失败：${err.message}` }] };
  }

  const checked = checkCart(raw);
  if (!checked.ok) return { file: label, ok: false, errors: checked.errors };

  const cart = checked.cart;
  return {
    file: label,
    ok: true,
    id: cart.id,
    title: cart.title,
    subject: cart.subject,
    questions: countQuestions(cart),
    totalScore: sumPoints(cart),
    errors: [],
  };
}

const results = [];
for (const file of files) {
  results.push(await validateFile(file));
}

const allOk = results.every((result) => result.ok);

if (asJson) {
  const payload = {
    ok: allOk,
    files: results.map((result) => {
      if (result.ok) {
        return {
          file: result.file,
          ok: true,
          id: result.id,
          title: result.title,
          subject: result.subject,
          questions: result.questions,
          totalScore: result.totalScore,
          errors: [],
        };
      }
      return { file: result.file, ok: false, errors: result.errors };
    }),
  };
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
} else {
  for (const result of results) {
    if (result.ok) {
      process.stdout.write(`OK ${result.id} ${result.title} ${result.questions}题 ${result.totalScore}分\n`);
      continue;
    }
    for (const error of result.errors) {
      // 文件:题目id: 问题（顶层错误没有题目 id，就用字段路径顶上）
      const where = error.qid || error.path || '-';
      process.stdout.write(`${result.file}:${where}: ${error.message}\n`);
    }
  }
}

process.exit(allOk ? 0 : 1);
