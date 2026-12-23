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
//   gradeAttempt(cart, attempt) → 整卷聚合（M3）
//   weakestTags(byTag) → 全部得分率低于 60% 的知识点（M4 起不再只取前 3 个）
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
 * 归一化：全角转半角、常见中英文标点统一、去所有空白、转小写。
 * 只用于比较，不用于显示。
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeAnswer(value) {
  if (value == null) return '';
  return String(value)
    .replace(FULLWIDTH, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .replace(/[～∼]/g, '~')
    .replace(/[—–−‐]/g, '-')
    .replace(/[，、]/g, ',')
    .replace(/；/g, ';')
    .replace(/：/g, ':')
    .replace(/（/g, '(')
    .replace(/）/g, ')')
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
      : 1;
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

// ----------------------------------------------------------------------------
// M3：整卷聚合
//
// 主观题（short / codewrite）按 D-04 走自评：attempt.self[qid] 是与 rubric
// 对齐的布尔数组，勾一项得该项分值。self 里没有这个 qid（不是数组）= 没评过
// → pending，不计入 earned，但 max 照样计入满分。
// ----------------------------------------------------------------------------

const SUBJECTIVE_TYPES = new Set(['short', 'codewrite']);

/** 薄弱线：得分率低于 60% 才算薄弱（60% 整不算） */
const WEAK_RATE = 0.6;
const EPS = 1e-9;

/** 保留两位小数（2.5 分那种）；不用 toFixed，避免字符串化 */
function round2(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round(num * 100) / 100;
}

/** 评分点分值：非正数 / 缺省一律 0（rubric 没有"默认 1 分"这一说） */
function rubricPoint(item) {
  const num = item && Number(item.points);
  return Number.isFinite(num) && num > 0 ? num : 0;
}

/** rubric 合计与题目 points 不一致时按比例折到满分（与客观题同一手法） */
function gradeRubric(question, type, marks) {
  const rubric = question && Array.isArray(question.rubric) ? question.rubric : [];
  const max = questionMax(question, type);
  let raw = 0;
  let sum = 0;

  rubric.forEach((item, index) => {
    const points = rubricPoint(item);
    sum += points;
    if (marks[index] === true) raw += points;
  });

  const scale = sum > 0 && max > 0 ? max / sum : 1;
  return round2(raw * scale);
}

/**
 * 一次作答的整卷判分 + 诊断。
 * 不写库、不改入参；调用方（结果页）负责落盘与错题入库。
 *
 * @param {object} cart 卡带数据（cartridges 记录的 data 字段）
 * @param {object} attempt 作答记录（形状见 exam.js §作答记录形状）
 * @returns {{
 *   earned:number, max:number,
 *   objective:{earned:number,max:number},
 *   subjective:{earned:number,max:number,pending:number},
 *   sections:Array<{id:string,title:string,type:string,earned:number,max:number,
 *     items:Array<{qid:string,earned:number,max:number,state:string}>}>,
 *   byTag:Record<string,{earned:number,max:number,count:number,wrong:number}>,
 *   wrong:string[]
 * }}
 */
export function gradeAttempt(cart, attempt) {
  const runtime = attempt && typeof attempt === 'object' ? attempt : {};
  const answers = runtime.answers && typeof runtime.answers === 'object' ? runtime.answers : {};
  const self = runtime.self && typeof runtime.self === 'object' ? runtime.self : {};
  const rawSections = cart && Array.isArray(cart.sections) ? cart.sections : [];

  const sections = [];
  // 无原型，标签叫 __proto__ 也不会打穿
  const byTag = Object.create(null);
  const wrong = [];
  let objectiveEarned = 0;
  let objectiveMax = 0;
  let subjectiveEarned = 0;
  let subjectiveMax = 0;
  let pending = 0;

  for (const section of rawSections) {
    if (!section || typeof section !== 'object') continue;
    const type = String(section.type || '');
    const questions = Array.isArray(section.questions) ? section.questions : [];
    const isSubjective = SUBJECTIVE_TYPES.has(type);
    const items = [];
    let sectionEarned = 0;
    let sectionMax = 0;

    for (const question of questions) {
      const qid = String(question && question.id != null ? question.id : '');
      const max = round2(questionMax(question, type));
      const tags = Array.isArray(question && question.tags) ? question.tags : [];
      let earned = 0;
      let state = 'wrong';

      if (isSubjective) {
        const marks = Array.isArray(self[qid]) ? self[qid] : null;
        if (marks === null) {
          state = 'pending';
          pending += 1;
        } else if (max <= 0) {
          state = 'wrong';
        } else {
          earned = gradeRubric(question, type, marks);
          state = earned >= max - 1e-9 ? 'correct' : (earned > 0 ? 'partial' : 'wrong');
        }
        subjectiveEarned += earned;
        subjectiveMax += max;
        // 主观题只有自评过才算进错题（没评过是 pending，不算错）
        if (state !== 'pending' && state !== 'correct') wrong.push(qid);
      } else {
        const verdict = gradeObjective(question, type, answers[qid]);
        earned = round2(verdict.earned);
        const correct = Boolean(verdict.detail && verdict.detail.correct);
        state = correct ? 'correct' : (earned > 0 ? 'partial' : 'wrong');
        objectiveEarned += earned;
        objectiveMax += max;
        // 客观题没答/答错/部分得分都算错题（§四：earned < max）
        if (!correct) wrong.push(qid);
      }

      // 一题多个标签就各记一次，max 也各记一次（同题在两个知识点上各占一份）
      for (const raw of tags) {
        const tag = String(raw == null ? '' : raw);
        if (tag === '') continue;
        const cell = byTag[tag] || (byTag[tag] = { earned: 0, max: 0, count: 0, wrong: 0 });
        if (state === 'pending') continue;
        cell.earned += earned;
        cell.max += max;
        cell.count += 1;
        if (state !== 'correct' && state !== 'pending') cell.wrong += 1;
      }

      items.push({ qid, earned: round2(earned), max, state });
      sectionEarned += earned;
      sectionMax += max;
    }

    sections.push({
      id: String(section.id == null ? '' : section.id),
      title: String(section.title == null ? '' : section.title),
      type,
      earned: round2(sectionEarned),
      max: round2(sectionMax),
      items,
    });
  }

  for (const tag of Object.keys(byTag)) {
    byTag[tag].earned = round2(byTag[tag].earned);
    byTag[tag].max = round2(byTag[tag].max);
  }

  return {
    earned: round2(objectiveEarned + subjectiveEarned),
    max: round2(objectiveMax + subjectiveMax),
    objective: { earned: round2(objectiveEarned), max: round2(objectiveMax) },
    subjective: {
      earned: round2(subjectiveEarned),
      max: round2(subjectiveMax),
      pending,
    },
    sections,
    byTag,
    wrong,
  };
}

/**
 * 薄弱的知识点：得分率 < 60% 的全部返回，按得分率升序。
 * M4 修口径：原来的「只取前 3 个」会让 0/4 的知识点落在第 4 位时漏标；
 * 现在不再截断，阈值就是唯一标准（60% 整不算薄弱）。
 * @param {Record<string,{earned:number,max:number,count:number,wrong:number}>} byTag
 * @returns {Array<{tag:string, earned:number, max:number, count:number, wrong:number, rate:number}>}
 */
export function weakestTags(byTag) {
  const source = byTag && typeof byTag === 'object' ? byTag : {};
  const rows = [];

  for (const tag of Object.keys(source)) {
    const cell = source[tag];
    if (!cell || typeof cell !== 'object') continue;
    const max = Number(cell.max);
    if (!Number.isFinite(max) || max <= 0) continue;
    const earnedRaw = Number(cell.earned);
    const earned = Number.isFinite(earnedRaw) ? earnedRaw : 0;

    rows.push({
      tag,
      earned: round2(earned),
      max: round2(max),
      count: Number(cell.count) || 0,
      wrong: Number(cell.wrong) || 0,
      rate: earned / max,
    });
  }

  rows.sort((a, b) => a.rate - b.rate
    || b.count - a.count
    || a.tag.localeCompare(b.tag, 'zh-Hans-CN'));

  return rows.filter((row) => row.rate < WEAK_RATE - EPS);
}

export default { normalizeAnswer, questionMax, gradeObjective, gradeAttempt, weakestTags };
