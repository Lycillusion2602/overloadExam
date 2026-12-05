// OVERLOAD / 过载 —— 两个跑在便宜模型上的任务
// 1) extract：Markdown 卷子 → 卡带 JSON
// 2) ocr：图片 → Markdown 文本
// 这里不出现真实模型名，只用 fast / vision 两个别名。

import fs from 'node:fs';
import { ask, resolveModel } from './provider.mjs';

/** 精简卡带契约：只讲必填字段与分数自洽，全文 1200 字以内。
 *  刻意不读 docs/design/cartridge-spec.md —— 那会每次多花几千 token。 */
const CARTRIDGE_CONTRACT = `你是「过载」机器的卡带转录器。只输出一个 JSON 对象，不要解释，不要 \`\`\` 围栏。

顶层必填：format="overload-cartridge/1"、id、title、subject、duration(分钟，数字)、totalScore(数字)、sections[](至少 1 个)。

section 必填：id、type、title、questions[](至少 1 题)。

type 只能是这 7 种，各型专属字段（每题还要 id 全卷唯一、stem、tags 至少 1 个、points）：
- single：options(string[]，不带 "A." 前缀)、answer(选项字母，大写)
- multi：options、answer(字母数组，如 ["A","C"])
- fill：stem 用 {{}} 占位，占位个数等于 blanks 个数；blanks:[{accept:[可接受答案...],tags:[...]}]，每空默认 1 分
- judge：answer 必须是 true / false 布尔值，题干不写"（　　）"
- short：answer(参考答案)、rubric:[{text,points}]
- codefill：code(含 ①②③ 标记)、slots:[{mark:"①",accept:[...],points}]，需要时加 where:"after" 与 prompt
- codewrite：given、givenTitle、req:[要求...]、answer、rubric:[{text,points}]

分数自洽（硬性）：
1 totalScore = 全部题目 points 之和（允许 ±1）
2 short / codewrite 的 rubric 分数之和 = 该题 points
3 codefill 的 points = slots 各 points 之和
4 fill 的 points = blanks 各 points 之和（没写则每空 1 分）
5 single / judge 默认 points = 1

保留原卷的答案与解析原文：不要改写、不要补题、不要删题；explain 原卷有就保留。`;

const SYSTEM_OCR = `你是中文试卷转录器。把图片里的文字完整转成 Markdown，只输出正文，不要解释、不要前言后语。
要求：保留题号、A/B/C/D 选项、代码块（用 \`\`\` 围起并尽量标注语言）、表格行列。看不清的字用 □ 代替。`;

/** 剥掉 ```json 围栏（模型偶尔不听话）。 */
function unfence(text) {
  const t = String(text || '').trim();
  const m = t.match(/^```[a-zA-Z]*\s*([\s\S]*?)\s*```$/);
  return (m ? m[1] : t).trim();
}

/** 必填检查：缺任何一项都不算成功，宁可报错也不落脏卡带。 */
function checkRequired(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return ['root'];
  const bad = [];
  if (c.format !== 'overload-cartridge/1') bad.push('format');
  for (const k of ['id', 'title', 'subject']) {
    if (typeof c[k] !== 'string' || !c[k].trim()) bad.push(k);
  }
  if (!Array.isArray(c.sections) || c.sections.length === 0) bad.push('sections');
  return bad;
}

/** 组装 extract 的 system / user（ask.mjs 的 --dry-run 也用它，保证预览就是真发的）。 */
export function buildExtractMessages({ md, id, title, subject, duration, totalScore }) {
  const meta = ['【卷面信息，必须原样写进 JSON】', `id: ${id}`, `title: ${title}`, `subject: ${subject}`];
  if (duration != null) meta.push(`duration: ${duration}`);
  if (totalScore != null) meta.push(`totalScore: ${totalScore}`);
  return {
    system: CARTRIDGE_CONTRACT,
    user: `${meta.join('\n')}\n\n【原卷 Markdown】\n${md}`,
  };
}

/** Markdown 卷子 → 卡带。返回 { ok:true, model, cartridge, text, usage } 或 { ok:false, reason } */
export async function extractCart({ md, id, title, subject, duration, totalScore }) {
  const { system, user } = buildExtractMessages({ md, id, title, subject, duration, totalScore });
  const model = resolveModel('fast');
  const inChars = system.length + user.length;
  console.error(`[task=extract] profile=fast model=${model} in=${inChars}ch`);

  const t0 = Date.now();
  const res = await ask({ profile: 'fast', system, user });
  const elapsed = Date.now() - t0;

  if (!res.ok) {
    console.error(`[task=extract] profile=fast model=${model} failed=${res.reason} elapsed=${elapsed}ms`);
    return res;
  }

  const text = unfence(res.text);
  let cartridge;
  try {
    cartridge = JSON.parse(text);
  } catch (err) {
    console.error(`[task=extract] profile=fast model=${model} bad-json elapsed=${elapsed}ms`);
    return { ok: false, reason: 'bad-json', model, message: String(err?.message || err).slice(0, 160) };
  }

  const missing = checkRequired(cartridge);
  if (missing.length > 0) {
    console.error(`[task=extract] profile=fast model=${model} invalid missing=${missing.join(',')} elapsed=${elapsed}ms`);
    return { ok: false, reason: 'invalid-cartridge', model, missing };
  }

  if (id && cartridge.id !== id) {
    console.error(`[task=extract] warn id=${cartridge.id} ≠ 请求的 ${id}（文件名与内部 id 不一致，导入时注意）`);
  }

  console.error(`[task=extract] profile=fast model=${model} out=${text.length}ch elapsed=${elapsed}ms`);
  return { ok: true, model, cartridge, text, usage: res.usage };
}

/** 图片 → Markdown 文本。保留题号、选项、代码块。 */
export async function ocrImage({ imagePath }) {
  const model = resolveModel('vision');
  let kb = 0;
  try {
    kb = Math.round(fs.statSync(imagePath).size / 1024);
  } catch {
    kb = 0;
  }
  console.error(`[task=ocr] profile=vision model=${model} in=0ch img=${kb}KB`);

  const t0 = Date.now();
  const res = await ask({ profile: 'vision', system: SYSTEM_OCR, user: '转录这张图片的全部文字。', imagePath });
  const elapsed = Date.now() - t0;

  if (!res.ok) {
    console.error(`[task=ocr] profile=vision model=${model} failed=${res.reason} elapsed=${elapsed}ms`);
    return res;
  }

  const text = String(res.text || '').trim();
  console.error(`[task=ocr] profile=vision model=${model} out=${text.length}ch elapsed=${elapsed}ms`);
  return { ok: true, model, text, usage: res.usage };
}
