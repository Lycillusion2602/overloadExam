// ============================================================================
// cart-rules.mjs —— 卡带规范 v1（overload-cartridge/1）的唯一实现
//
// 依据：docs/design/cartridge-spec.md（唯一契约）。
// 浏览器与 Node 共用这一份：app/js/cart.js 与 tools/validate.mjs / tools/scan.mjs
// 都 import 它。**不许另写第二套规则。**
//
// 这里是纯数据代码：不碰 DOM、不碰 node: 内置模块、不 fetch、不读环境变量。
// 校验（checkCart）与归一化（normalizeCart）分开：先判合法，再谈补默认值。
// ============================================================================

export const FORMAT = 'overload-cartridge/1';

/** 7 种题型，不多不少（规范 §3） */
export const SECTION_TYPES = Object.freeze([
  'single',
  'multi',
  'fill',
  'judge',
  'short',
  'codefill',
  'codewrite',
]);

/** 单文件上限：超过就拒绝（提示「卡带过大」） */
export const MAX_CART_BYTES = 5 * 1024 * 1024;

const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const EPSILON = 1e-6;

/** 卡带里不许出现的文本片段（规范 §1：只放文本与数据） */
const BANNED_TEXT = [
  { re: /<\s*script/i, label: '<script' },
  { re: /onerror\s*=/i, label: 'onerror=' },
  { re: /javascript\s*:/i, label: 'javascript:' },
];

/* --------------------------------------------------------------------------
   小工具
   -------------------------------------------------------------------------- */

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFilledString(value) {
  return typeof value === 'string' && value.trim() !== '';
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function isPositiveNumber(value) {
  return isFiniteNumber(value) && value > 0;
}

/** 报错信息里怎么念一个值 */
function describeValue(value) {
  if (value === undefined) return '（缺失）';
  if (typeof value === 'string') {
    const text = value.length > 24 ? `${value.slice(0, 24)}…` : value;
    return JSON.stringify(text);
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return String(value);
  if (Array.isArray(value)) return `数组（${value.length} 项）`;
  if (isPlainObject(value)) return '对象';
  return typeof value;
}

/** 题干里 `{{}}` 的个数（规范 §4.3） */
export function countHoles(stem) {
  if (typeof stem !== 'string') return 0;
  const found = stem.match(/\{\{\}\}/g);
  return found ? found.length : 0;
}

/** 空的分值：没写按 1 分（规范 §5.4） */
export function blankPoints(blank) {
  if (isPlainObject(blank) && isPositiveNumber(blank.points)) return Number(blank.points);
  return 1;
}

export function sumBlankPoints(question) {
  const blanks = isPlainObject(question) && Array.isArray(question.blanks) ? question.blanks : [];
  return blanks.reduce((total, blank) => total + blankPoints(blank), 0);
}

export function sumSlotPoints(question) {
  const slots = isPlainObject(question) && Array.isArray(question.slots) ? question.slots : [];
  return slots.reduce((total, slot) => {
    return total + (isPlainObject(slot) && isPositiveNumber(slot.points) ? Number(slot.points) : 0);
  }, 0);
}

export function sumRubricPoints(question) {
  const rubric = isPlainObject(question) && Array.isArray(question.rubric) ? question.rubric : [];
  return rubric.reduce((total, item) => {
    if (!isPlainObject(item)) return total;
    return total + (isFiniteNumber(item.points) ? Number(item.points) : 0);
  }, 0);
}

/**
 * 一道题实际算多少分。默认值全按规范 §5：
 * fill 由各空相加、codefill 由各空相加、single/judge 默认 1。
 */
export function questionPoints(question, type) {
  if (!isPlainObject(question)) return 0;
  if (isPositiveNumber(question.points)) return Number(question.points);
  if (type === 'fill') return sumBlankPoints(question);
  if (type === 'codefill') return sumSlotPoints(question);
  if (type === 'single' || type === 'judge') return 1;
  return 0;
}

export function countQuestions(cart) {
  const sections = isPlainObject(cart) && Array.isArray(cart.sections) ? cart.sections : [];
  let total = 0;
  for (const section of sections) {
    const questions = isPlainObject(section) && Array.isArray(section.questions) ? section.questions : [];
    total += questions.length;
  }
  return total;
}

export function sumPoints(cart) {
  const sections = isPlainObject(cart) && Array.isArray(cart.sections) ? cart.sections : [];
  let total = 0;
  for (const section of sections) {
    if (!isPlainObject(section) || !Array.isArray(section.questions)) continue;
    for (const question of section.questions) {
      total += questionPoints(question, section.type);
    }
  }
  return total;
}

/** 卡带记录 / 索引条目统一按 title 排（app 与 tools 用同一套，免得两处顺序不一样） */
export function compareByTitle(a, b) {
  const left = String((a && (a.title || (a.meta && a.meta.title))) || '');
  const right = String((b && (b.title || (b.meta && b.meta.title))) || '');
  const byTitle = left.localeCompare(right, 'zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  if (byTitle !== 0) return byTitle;
  return String((a && a.id) || '').localeCompare(String((b && b.id) || ''));
}

/* --------------------------------------------------------------------------
   校验
   -------------------------------------------------------------------------- */

/**
 * 校验一份已经 JSON.parse 过的卡带。**不碰**输入对象。
 * @param {unknown} raw
 * @returns {{ok: true, cart: object} | {ok: false, errors: Array<{path: string, message: string, qid?: string}>}}
 */
export function checkCart(raw) {
  if (!isPlainObject(raw)) {
    return { ok: false, errors: [{ path: 'cart', message: '顶层必须是 JSON 对象（{ … }）' }] };
  }

  /** @type {Array<{path: string, message: string, qid?: string}>} */
  const errors = [];
  const push = (path, message, qid) => {
    const entry = { path, message };
    if (qid) entry.qid = qid;
    errors.push(entry);
  };

  /* ---- 顶层（规范 §2） ---- */

  if (raw.format !== FORMAT) {
    push('format', `format 必须是 "${FORMAT}"，实际是 ${describeValue(raw.format)}`);
  }

  if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) {
    push('id', `id 只能小写字母/数字/连字符、且以字母或数字开头（如 mcu-a），实际是 ${describeValue(raw.id)}`);
  }

  if (!isFilledString(raw.title)) push('title', 'title 不能为空');
  if (!isFilledString(raw.subject)) push('subject', 'subject 不能为空');

  if (!isPositiveNumber(raw.duration)) {
    push('duration', `duration 必须是正数（分钟），实际是 ${describeValue(raw.duration)}`);
  }
  if (!isPositiveNumber(raw.totalScore)) {
    push('totalScore', `totalScore 必须是正数，实际是 ${describeValue(raw.totalScore)}`);
  }

  if (raw.tags != null && !Array.isArray(raw.tags)) {
    push('tags', 'tags 写了就必须是字符串数组');
  }

  /* ---- 大题与题目 ---- */

  const sectionIds = new Set();
  const questionIds = new Set();

  if (!Array.isArray(raw.sections) || raw.sections.length === 0) {
    push('sections', 'sections 必须是非空数组（至少 1 个大题）');
  } else {
    raw.sections.forEach((section, index) => {
      checkSection(section, index, { push, sectionIds, questionIds });
    });
  }

  /* ---- 分数自洽（规范 §5.1） ---- */

  if (isPositiveNumber(raw.totalScore) && Array.isArray(raw.sections) && raw.sections.length > 0) {
    const sum = sumPoints(raw);
    const diff = Math.abs(Number(raw.totalScore) - sum);
    if (diff > 0.05 + EPSILON) {
      push('totalScore', `totalScore ${raw.totalScore} 与全部题目分数之和 ${round(sum)} 相差 ${round(diff)}，允许误差 ±0.05`);
    }
  }

  /* ---- 文本禁令（规范 §1） ---- */

  walkStrings(raw, '', (path, text) => {
    for (const banned of BANNED_TEXT) {
      if (banned.re.test(text)) {
        push(path, `文本里出现了 ${banned.label}，卡带只许放文本与数据`);
        return;
      }
    }
  });

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, cart: normalizeCart(raw) };
}

function checkSection(section, index, ctx) {
  const { push, sectionIds, questionIds } = ctx;
  const base = `sections[${index}]`;

  if (!isPlainObject(section)) {
    push(base, '大题必须是对象');
    return;
  }

  if (!isFilledString(section.id)) {
    push(`${base}.id`, '大题缺 id');
  } else if (sectionIds.has(section.id)) {
    push(`${base}.id`, `大题 id 重复：${section.id}`);
  } else {
    sectionIds.add(section.id);
  }

  if (!SECTION_TYPES.includes(section.type)) {
    push(
      `${base}.type`,
      `type 只能是 ${SECTION_TYPES.join(' / ')}，实际是 ${describeValue(section.type)}`
    );
  }

  if (!isFilledString(section.title)) push(`${base}.title`, '大题缺 title');

  if (!Array.isArray(section.questions) || section.questions.length === 0) {
    push(`${base}.questions`, '大题的 questions 必须是非空数组');
    return;
  }

  section.questions.forEach((question, qi) => {
    checkQuestion(question, `${base}.questions[${qi}]`, section.type, ctx);
  });
}

function checkQuestion(question, path, type, ctx) {
  const { push, questionIds } = ctx;

  if (!isPlainObject(question)) {
    push(path, '题目必须是对象');
    return;
  }

  const qid = isFilledString(question.id) ? String(question.id).trim() : null;
  const at = (field) => `${path}.${field}`;

  if (!qid) {
    push(at('id'), '题目缺 id（全卷唯一，建议 a-1-3）');
  } else if (questionIds.has(qid)) {
    push(at('id'), `题目 id 重复：${qid}`, qid);
  } else {
    questionIds.add(qid);
  }

  if (!isFilledString(question.stem)) push(at('stem'), '题干 stem 不能为空', qid);

  if (!Array.isArray(question.tags) || question.tags.length === 0) {
    push(at('tags'), 'tags 必须是非空数组（至少 1 个知识点标签）', qid);
  } else if (question.tags.some((tag) => !isFilledString(tag))) {
    push(at('tags'), 'tags 里不许有空标签', qid);
  }

  switch (type) {
    case 'single':
      checkOptions(question, path, qid, push);
      checkLetterAnswer(question, path, qid, push, false);
      checkPointsDefaultOne(question, path, qid, push);
      break;

    case 'multi':
      checkOptions(question, path, qid, push);
      checkLetterAnswer(question, path, qid, push, true);
      checkPointsDefaultOne(question, path, qid, push);
      break;

    case 'judge':
      if (typeof question.answer !== 'boolean') {
        push(
          `${path}.answer`,
          `判断题 answer 必须是布尔值 true / false，实际是 ${describeValue(question.answer)}（"√" / "×" 都不收）`,
          qid
        );
      }
      checkPointsDefaultOne(question, path, qid, push);
      break;

    case 'fill':
      checkFill(question, path, qid, push);
      break;

    case 'codefill':
      checkCodefill(question, path, qid, push);
      break;

    case 'short':
    case 'codewrite':
      checkRubric(question, path, qid, push, type);
      break;

    default:
      // type 本身已经在 checkSection 里报过了，这里不重复
      break;
  }
}

function checkOptions(question, path, qid, push) {
  const options = question.options;
  if (!Array.isArray(options)) {
    push(`${path}.options`, 'options 必须是数组（不带 A. 前缀）', qid);
    return;
  }
  if (options.length < 2 || options.length > 6) {
    push(`${path}.options`, `options 只能是 2–6 项，实际 ${options.length} 项`, qid);
    return;
  }
  options.forEach((option, index) => {
    if (!isFilledString(option)) push(`${path}.options[${index}]`, '选项不能为空', qid);
  });
}

function checkLetterAnswer(question, path, qid, push, multiple) {
  const answer = question.answer;
  const count = Array.isArray(question.options) ? question.options.length : 0;

  const checkOne = (letter, where) => {
    if (typeof letter !== 'string' || !/^[A-Z]$/.test(letter)) {
      push(where, `答案必须是大写字母（A–F），实际是 ${describeValue(letter)}`, qid);
      return;
    }
    if (count > 0 && letter.charCodeAt(0) - 65 >= count) {
      push(where, `答案 ${letter} 超出选项范围（本题 ${count} 个选项）`, qid);
    }
  };

  if (multiple) {
    if (!Array.isArray(answer) || answer.length === 0) {
      push(`${path}.answer`, `多选题 answer 必须是非空字母数组，如 ["A","C"]，实际是 ${describeValue(answer)}`, qid);
      return;
    }
    answer.forEach((letter, index) => checkOne(letter, `${path}.answer[${index}]`));
    return;
  }

  if (Array.isArray(answer)) {
    push(`${path}.answer`, '单选题 answer 是一个字母，不是数组', qid);
    return;
  }
  checkOne(answer, `${path}.answer`);
}

function checkPointsDefaultOne(question, path, qid, push) {
  if (question.points == null) return; // 规范 §5.5：默认 1 分
  if (!isPositiveNumber(question.points)) {
    push(`${path}.points`, `points 必须是正数，实际是 ${describeValue(question.points)}`, qid);
  }
}

function checkFill(question, path, qid, push) {
  const blanks = question.blanks;
  if (!Array.isArray(blanks) || blanks.length === 0) {
    push(`${path}.blanks`, 'fill 题必须有非空的 blanks 数组', qid);
  }

  const holes = countHoles(question.stem);
  if (Array.isArray(blanks) && blanks.length > 0 && holes !== blanks.length) {
    push(
      `${path}.stem`,
      `题干里 {{}} 有 ${holes} 个，blanks 有 ${blanks.length} 个，必须一一对应`,
      qid
    );
  }

  if (Array.isArray(blanks)) {
    blanks.forEach((blank, index) => {
      if (!isPlainObject(blank)) {
        push(`${path}.blanks[${index}]`, '每个空必须是对象', qid);
        return;
      }
      if (!Array.isArray(blank.accept) || blank.accept.length === 0) {
        push(`${path}.blanks[${index}].accept`, '每个空必须有非空 accept 列表（命中任一即得分）', qid);
      } else if (blank.accept.some((item) => !isFilledString(item))) {
        push(`${path}.blanks[${index}].accept`, 'accept 里不许有空答案', qid);
      }
      if (blank.points != null && !isPositiveNumber(blank.points)) {
        push(`${path}.blanks[${index}].points`, `空的分值必须是正数，实际是 ${describeValue(blank.points)}`, qid);
      }
    });
  }

  if (question.points != null) {
    if (!isPositiveNumber(question.points)) {
      push(`${path}.points`, `points 必须是正数，实际是 ${describeValue(question.points)}`, qid);
      return;
    }
    if (Array.isArray(blanks) && blanks.length > 0) {
      const sum = sumBlankPoints(question);
      if (Math.abs(Number(question.points) - sum) > EPSILON) {
        push(`${path}.points`, `points ${question.points} 必须等于各空分值之和 ${round(sum)}`, qid);
      }
    }
  }
}

function checkCodefill(question, path, qid, push) {
  const slots = question.slots;
  if (!Array.isArray(slots) || slots.length === 0) {
    push(`${path}.slots`, 'codefill 题必须有非空的 slots 数组', qid);
    return;
  }

  slots.forEach((slot, index) => {
    if (!isPlainObject(slot)) {
      push(`${path}.slots[${index}]`, '每个空位必须是对象', qid);
      return;
    }
    if (!isFilledString(slot.mark)) {
      push(`${path}.slots[${index}].mark`, '空位缺 mark（①②③ 这种）', qid);
    }
    if (!Array.isArray(slot.accept) || slot.accept.length === 0) {
      push(`${path}.slots[${index}].accept`, '每个空位必须有非空 accept 列表', qid);
    } else if (slot.accept.some((item) => !isFilledString(item))) {
      push(`${path}.slots[${index}].accept`, 'accept 里不许有空答案', qid);
    }
    if (!isPositiveNumber(slot.points)) {
      push(`${path}.slots[${index}].points`, `空位必须有正数 points，实际是 ${describeValue(slot.points)}`, qid);
    }
  });

  const sum = sumSlotPoints(question);
  if (question.points == null) {
    if (sum <= 0) push(`${path}.points`, 'points 缺失，且没有可用的空位分值', qid);
    return;
  }
  if (!isPositiveNumber(question.points)) {
    push(`${path}.points`, `points 必须是正数，实际是 ${describeValue(question.points)}`, qid);
    return;
  }
  if (Math.abs(Number(question.points) - sum) > EPSILON) {
    push(`${path}.points`, `points ${question.points} 必须等于各空位分值之和 ${round(sum)}`, qid);
  }
}

function checkRubric(question, path, qid, push, type) {
  const rubric = question.rubric;
  if (!Array.isArray(rubric) || rubric.length === 0) {
    push(`${path}.rubric`, `${type} 题必须有非空 rubric（评分点）`, qid);
  } else {
    rubric.forEach((item, index) => {
      if (!isPlainObject(item)) {
        push(`${path}.rubric[${index}]`, '评分点必须是对象', qid);
        return;
      }
      if (!isFilledString(item.text)) push(`${path}.rubric[${index}].text`, '评分点缺 text', qid);
      if (!isFiniteNumber(item.points) || item.points < 0) {
        push(`${path}.rubric[${index}].points`, `评分点分值必须是非负数，实际是 ${describeValue(item.points)}`, qid);
      }
    });
  }

  if (question.points == null) {
    push(`${path}.points`, `${type} 题必须写 points`, qid);
    return;
  }
  if (!isPositiveNumber(question.points)) {
    push(`${path}.points`, `points 必须是正数，实际是 ${describeValue(question.points)}`, qid);
    return;
  }
  if (Array.isArray(rubric) && rubric.length > 0) {
    const sum = sumRubricPoints(question);
    if (Math.abs(Number(question.points) - sum) > EPSILON) {
      push(`${path}.points`, `points ${question.points} 必须等于 rubric 分值之和 ${round(sum)}`, qid);
    }
  }
}

/** 遍历所有字符串值，给每条带上路径（用于禁词扫描） */
function walkStrings(value, path, visit) {
  if (typeof value === 'string') {
    visit(path || 'cart', value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkStrings(item, `${path}[${index}]`, visit));
    return;
  }
  if (isPlainObject(value)) {
    for (const key of Object.keys(value)) {
      walkStrings(value[key], path ? `${path}.${key}` : key, visit);
    }
  }
}

function round(value) {
  return Math.round(value * 100) / 100;
}

/* --------------------------------------------------------------------------
   归一化：只补默认值、把数字收成数字，不动任何答案与解析原文
   -------------------------------------------------------------------------- */

export function normalizeCart(raw) {
  const cart = clone(raw);

  cart.format = FORMAT;
  cart.id = String(cart.id).trim();
  cart.title = String(cart.title).trim();
  cart.subject = String(cart.subject).trim();
  cart.duration = Number(cart.duration);
  cart.totalScore = Number(cart.totalScore);

  cart.sections = cart.sections.map((section) => {
    const out = { ...section };
    out.id = String(section.id).trim();
    out.title = String(section.title).trim();
    out.questions = section.questions.map((question) => normalizeQuestion(question, section.type));
    return out;
  });

  return cart;
}

function normalizeQuestion(question, type) {
  const out = clone(question);

  out.id = String(question.id).trim();
  out.tags = Array.isArray(question.tags)
    ? question.tags.map((tag) => String(tag).trim()).filter(Boolean)
    : [];

  switch (type) {
    case 'single':
    case 'judge':
      out.points = isPositiveNumber(question.points) ? Number(question.points) : 1;
      break;
    case 'fill':
      out.points = isPositiveNumber(question.points) ? Number(question.points) : sumBlankPoints(question);
      break;
    case 'codefill':
      out.points = isPositiveNumber(question.points) ? Number(question.points) : sumSlotPoints(question);
      break;
    default:
      out.points = Number(question.points);
      break;
  }

  return out;
}

/** 卡带是纯 JSON 数据，直接走 JSON 克隆，顺带断掉调用方手里的引用 */
function clone(value) {
  return JSON.parse(JSON.stringify(value));
}
