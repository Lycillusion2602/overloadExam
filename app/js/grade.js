// ============================================================================
// grade.js —— 客观题判定（M3 直接复用）
//
// 语义与 tools/validate.mjs 共用同一套：分值一律走 cart-rules.mjs 的
// questionPoints（fill 由各空相加、codefill 由各槽相加、single/judge 默认 1）。
// 比较一律走 normalizeAnswer：全角转半角、去所有空白、转小写。
//
// 导出：
//   normalizeAnswer(s)
//   questionMax(question, type)
//   gradeObjective(question, type, answer) → { earned, max, detail }
//
// detail 的形状（M3 会按它归堆错题）：
//   { correct: boolean, parts: [{ key, ok, earned, max, given, expected }] }
//   parts 对 single / multi / judge 只有一项（key = 'answer'），
//   对 fill / codefill 是每个空一项（key = 'b0' / '①'）。
// ============================================================================

import { questionPoints } from './cart-rules.mjs';

const OBJECTIVE_TYPES = new Set(['single', 'multi', 'judge', 'fill', 'codefill']);

/** 全角转半角：U+FF01–U+FF5E 整体前移 0xFEE0，U+3000 当空格 */
const FULLWIDTH = /[\uFF01-\uFF5E]/g;

/**
 * 归一化：全角转半角、去所有空白、转小写。
 * 只用于比较，不用于显示。
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeAnswer(value) {
  if (value == null) return '';
  return String(value)
    .replace(FULLWIDTH, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/**
 * 一道题的满分。和校验器、卡槽读数条同一套口径。
 * @param {object} question
 * @param {string} type
 * @returns {number}
 */
export function questionMax(question, type) {
  const max = Number(questionPoints(question, type));
  return Number.isFinite(max) ? max : 0;
}

function part(key, ok, max, given, expected) {
  return {
    key,
    ok,
    earned: ok ? max : 0,
    max,
    given: given == null ? '' : given,
    expected: Array.isArray(expected) ? expected.slice() : [expected],
  };
}

function emptyDetail(max) {
  return { correct: false, parts: [], max };
}

/** 空串永远算没答，哪怕 accept 里塞了空串 */
function hitAccept(given, accept) {
  const normalized = normalizeAnswer(given);
  if (normalized === '') return false;
  if (!Array.isArray(accept)) return false;
  return accept.some((item) => normalizeAnswer(item) === normalized);
}

function gradeSingle(question, answer) {
  const max = 1;
  const expected = normalizeAnswer(question.answer);
  const ok = normalizeAnswer(answer) !== '' && normalizeAnswer(answer) === expected;
  return { parts: [part('answer', ok, max, answer, [question.answer])], max };
}

function gradeMulti(question, answer) {
  const max = 1;
  const expected = (Array.isArray(question.answer) ? question.answer : []).map(normalizeAnswer);
  const given = (Array.isArray(answer) ? answer : []).map(normalizeAnswer).filter(Boolean);
  const givenSet = new Set(given);
  const expectedSet = new Set(expected);
  // 集合完全相等才满分，多选少选一律 0（不许部分给分）
  const ok = givenSet.size > 0
    && givenSet.size === expectedSet.size
    && [...expectedSet].every((item) => givenSet.has(item));
  return { parts: [part('answer', ok, max, given.join(''), question.answer)], max };
}

function gradeJudge(question, answer) {
  const max = 1;
  const ok = typeof answer === 'boolean' && answer === question.answer;
  return { parts: [part('answer', ok, max, String(answer), [String(question.answer)])], max };
}

function gradeFill(question, answer) {
  const blanks = Array.isArray(question.blanks) ? question.blanks : [];
  const given = answer && typeof answer === 'object' && !Array.isArray(answer) ? answer : {};
  const parts = [];
  let max = 0;

  blanks.forEach((blank, index) => {
    const key = `b${index}`;
    const points = blank && Number.isFinite(Number(blank.points)) && Number(blank.points) > 0
      ? Number(blank.points)
      : 1;
    const accept = blank && Array.isArray(blank.accept) ? blank.accept : [];
    max += points;
    parts.push(part(key, hitAccept(given[key], accept), points, given[key], accept));
  });

  return { parts, max };
}

function gradeCodeFill(question, answer) {
  const slots = Array.isArray(question.slots) ? question.slots : [];
  const given = answer && typeof answer === 'object' && !Array.isArray(answer) ? answer : {};
  const parts = [];
  let max = 0;

  slots.forEach((slot) => {
    const key = slot && slot.mark != null ? String(slot.mark) : '';
    const points = slot && Number.isFinite(Number(slot.points)) && Number(slot.points) > 0
      ? Number(slot.points)
      : 0;
    const accept = slot && Array.isArray(slot.accept) ? slot.accept : [];
    max += points;
    parts.push(part(key, hitAccept(given[key], accept), points, given[key], accept));
  });

  return { parts, max };
}

/**
 * 判定一道客观题。
 * @param {object} question 卡带里的题目对象
 * @param {string} type 大题题型
 * @param {unknown} answer 作答记录里的值（形状按题型，见 journal §1）
 * @returns {{earned:number, max:number, detail:{correct:boolean, parts:Array}}}
 */
export function gradeObjective(question, type, answer) {
  if (!question || !OBJECTIVE_TYPES.has(type)) {
    return { earned: 0, max: questionMax(question, type), detail: emptyDetail(questionMax(question, type)) };
  }

  let graded;
  switch (type) {
    case 'single':
      graded = gradeSingle(question, answer);
      break;
    case 'multi':
      graded = gradeMulti(question, answer);
      break;
    case 'judge':
      graded = gradeJudge(question, answer);
      break;
    case 'fill':
      graded = gradeFill(question, answer);
      break;
    case 'codefill':
      graded = gradeCodeFill(question, answer);
      break;
    default:
      return { earned: 0, max: questionMax(question, type), detail: emptyDetail(questionMax(question, type)) };
  }

  // 单题满分口径以卡带 points 为准；单空分值只用来分账
  const max = questionMax(question, type) || graded.max;
  const raw = graded.parts.reduce((total, item) => total + item.earned, 0);
  const scale = graded.max > 0 ? max / graded.max : 1;
  const earned = Math.round(raw * scale * 1000) / 1000;

  return {
    earned,
    max,
    detail: {
      correct: max > 0 && earned >= max - 1e-9,
      parts: graded.parts,
    },
  };
}

export default { normalizeAnswer, questionMax, gradeObjective };
