#!/usr/bin/env node
// OVERLOAD / 过载 —— 便宜模型出口的命令行（只给人用，app/ 不引用）
//
//   node tools/ask.mjs --profile fast "只回两个字：收到"
//   node tools/ask.mjs --profile fast --in a.md --out b.txt
//   node tools/ask.mjs --task extract --in 卷A-基础覆盖.md --out cartridges/mcu-a.cart.json \
//        --id mcu-a --title "卷A · 基础覆盖" --subject "单片机原理及接口技术" --duration 90 --total-score 100
//   node tools/ask.mjs --task ocr --in paper/IMG_001.jpg --out paper/IMG_001.md
//   node tools/ask.mjs --dry-run --profile fast "ping"
//
// 退出码：0 成功 / 1 用法或读写错误 / 2 未配置或已禁用 / 3 接口错误 / 4 输出不是合法 JSON

import fs from 'node:fs';
import path from 'node:path';
import { PROFILES, isEnabled, maskKey, resolveModel, ask } from './llm/provider.mjs';
import { buildExtractMessages, extractCart, ocrImage } from './llm/tasks.mjs';

const USAGE = `用法：
  node tools/ask.mjs --profile fast "提示词"
  node tools/ask.mjs --profile fast --in a.md --out b.txt
  node tools/ask.mjs --task extract --in 卷A.md --out cartridges/mcu-a.cart.json \\
       --id mcu-a --title "卷A · 基础覆盖" --subject "单片机原理及接口技术" --duration 90 --total-score 100
  node tools/ask.mjs --task ocr --in paper/IMG_001.jpg --out paper/IMG_001.md
  node tools/ask.mjs --dry-run --profile fast "ping"

参数：--profile fast|mid|vision  --task extract|ocr  --in <路径>  --out <路径>
      --id --title --subject --duration --total-score  --max-tokens  --temperature
      --dry-run（只打印将要发出的请求，不发请求、不打印 key）

退出码：0 成功 / 1 用法或读写错误 / 2 未配置或已禁用 / 3 接口错误 / 4 输出不是合法 JSON`;

const VALUE_FLAGS = new Set([
  '--profile', '--task', '--in', '--out', '--id', '--title', '--subject',
  '--duration', '--total-score', '--max-tokens', '--temperature',
]);

class UsageError extends Error {}

function parseArgs(argv) {
  const o = {
    profile: 'fast', task: null, in: null, out: null, id: null, title: null, subject: null,
    duration: null, totalScore: null, maxTokens: 8192, temperature: 0.2,
    dryRun: false, help: false, words: [],
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') { o.dryRun = true; continue; }
    if (a === '--help' || a === '-h') { o.help = true; continue; }
    if (VALUE_FLAGS.has(a)) {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} 缺值`);
      i++;
      if (a === '--profile') o.profile = v;
      else if (a === '--task') o.task = v;
      else if (a === '--in') o.in = v;
      else if (a === '--out') o.out = v;
      else if (a === '--id') o.id = v;
      else if (a === '--title') o.title = v;
      else if (a === '--subject') o.subject = v;
      else if (a === '--duration') o.duration = num(v, a);
      else if (a === '--total-score') o.totalScore = num(v, a);
      else if (a === '--max-tokens') o.maxTokens = num(v, a);
      else if (a === '--temperature') o.temperature = num(v, a);
      continue;
    }
    if (a.startsWith('-')) throw new UsageError(`未知参数 ${a}`);
    o.words.push(a);
  }
  return o;
}

function num(v, flag) {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new UsageError(`${flag} 需要数字，收到 ${v}`);
  return n;
}

function validate(o) {
  if (o.help) return;
  if (!Object.hasOwn(PROFILES, o.profile)) {
    throw new UsageError(`--profile 只能是 ${Object.keys(PROFILES).join(' / ')}`);
  }
  if (o.task && o.task !== 'extract' && o.task !== 'ocr') {
    throw new UsageError('--task 只能是 extract / ocr');
  }
  if (o.task === 'extract') {
    for (const k of ['in', 'id', 'title', 'subject']) {
      if (!o[k]) throw new UsageError(`--task extract 需要 --${k}${k === 'in' ? '' : ''}`);
    }
  } else if (o.task === 'ocr') {
    if (!o.in) throw new UsageError('--task ocr 需要 --in <图片路径>');
  } else if (!o.in && o.words.length === 0) {
    throw new UsageError('没有输入：给一段提示词，或用 --in 指定文件');
  }
}

/** 说出去的 profile 跟真发的一致（extract 固定 fast，ocr 固定 vision）。 */
function profileOf(o) {
  if (o.task === 'extract') return 'fast';
  if (o.task === 'ocr') return 'vision';
  return o.profile;
}

function readInput(file) {
  return fs.readFileSync(file, 'utf8');
}

function writeOutput(file, text) {
  const abs = path.resolve(file);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, text, 'utf8');
  console.error(`[ask] wrote ${file} (${text.length}ch)`);
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
    validate(o);
  } catch (err) {
    if (!(err instanceof UsageError)) throw err;
    console.error(`[ask] ${err.message}\n`);
    console.error(USAGE);
    return 1;
  }
  if (o.help) {
    console.error(USAGE);
    return 0;
  }

  // ---- dry-run：只报计划，不读 key、不发请求 ----
  if (o.dryRun) {
    const model = resolveModel(profileOf(o));
    let chars = 0;
    let extra = '';
    if (o.task === 'ocr') {
      extra = ` img=${Math.round(fs.statSync(o.in).size / 1024)}KB`;
    } else if (o.task === 'extract') {
      const md = readInput(o.in);
      const { system, user } = buildExtractMessages({
        md, id: o.id, title: o.title, subject: o.subject, duration: o.duration, totalScore: o.totalScore,
      });
      chars = system.length + user.length;
    } else {
      chars = (o.words.length ? o.words.join(' ') : readInput(o.in)).length;
    }
    const messages = o.task ? 2 : 1;
    console.error(`[dry-run] profile=${profileOf(o)} model=${model} messages=${messages} chars=${chars}${extra} max_tokens=${o.maxTokens}`);
    console.error('[dry-run] 未发请求，未打印 key');
    return 0;
  }

  if (!isEnabled()) {
    console.error('[ask] disabled：没有 key（.env 的 ZHIPU_API_KEY）或 ZHIPU_ENABLED=false');
    return 2;
  }

  const t0 = Date.now();
  console.error(`[ask] key=${maskKey()} profile=${profileOf(o)}`);

  const res = o.task === 'extract'
    ? await extractCart({
      md: readInput(o.in), id: o.id, title: o.title, subject: o.subject,
      duration: o.duration, totalScore: o.totalScore,
    })
    : o.task === 'ocr'
      ? await ocrImage({ imagePath: o.in })
      : await ask({
        profile: o.profile,
        user: o.words.length ? o.words.join(' ') : readInput(o.in),
        maxTokens: o.maxTokens,
        temperature: o.temperature,
      });

  if (!res.ok) {
    const bits = [`reason=${res.reason}`];
    if (res.status) bits.push(`status=${res.status}`);
    if (res.code) bits.push(`code=${res.code}`);
    if (res.message) bits.push(`message=${res.message}`);
    if (res.missing) bits.push(`missing=${res.missing.join(',')}`);
    console.error(`[ask] failed ${bits.join(' ')}`);
    if (res.reason === 'bad-json' || res.reason === 'invalid-cartridge') return 4;
    return 3;
  }

  const u = res.usage || {};
  console.error(
    `[ask] model=${res.model} profile=${profileOf(o)} usage.prompt=${u.prompt_tokens} ` +
    `usage.completion=${u.completion_tokens} elapsed=${Date.now() - t0}ms`,
  );

  const payload = o.task === 'extract'
    ? `${JSON.stringify(res.cartridge, null, 2)}\n`
    : String(res.text || '').replace(/\s+$/, '') + '\n';

  if (o.out) writeOutput(o.out, payload);
  else process.stdout.write(payload);
  return 0;
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(`[ask] ${err?.code || ''} ${err?.message || err}`.trim());
  process.exitCode = 1;
}
