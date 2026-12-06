// ============================================================================
// views/exam.js —— 答题页（M2 作答层）
//
// 路由：#/exam/:cartId?mode=exam|practice
//   主路由参数只解析 cartId；mode 从 hash 的查询段取（main.js 的 PARAM_KEYS 不动）。
//   所以 cartId 里可能带着 "?mode=practice"，进视图先切掉。
//
// 骨架沿用外壳：rail 换大题导航、main 一次只渲染一道题、sheet 答题卡 + 计时 + 交卷。
// 一屏一题，上下题靠按钮和键盘；不整卷长滚动、不自动跳题、考试模式不判不解析。
//
// 作答记录形状（M3 直接用，不许改）：
//   { id, cartId, mode, startedAt, deadline, submittedAt, status,
//     order[], cursor, answers{}, flags[], self{} }
//
// 卡带内容是外部数据：全部经 md.js 建节点，本文件零 HTML 字符串注入。
// ============================================================================

import { db } from '../db.js';
import { questionPoints } from '../cart-rules.mjs';
import { gradeObjective } from '../grade.js';
import { renderMarkdown } from '../md.js';

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
const OBJECTIVE = new Set(['single', 'multi', 'judge', 'fill', 'codefill']);
const SAVE_DEBOUNCE = 400;
const ALERT_MS = 5 * 60 * 1000;
const HINT = '1-4 选项 · ↑↓ 上下题 · F 标记 · Enter 下一题 · Ctrl+Enter 交卷';
const JUMP_KEY = 'overload.jumpTo';

/** 造元素：文本一律 textContent */
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

const pad2 = (value) => String(value).padStart(2, '0');

function formatPoints(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return Number.isInteger(num) ? String(num) : String(Math.round(num * 100) / 100);
}

/** 毫秒 → mm:ss（超过 99 分钟就往上长，不截断） */
function formatClock(ms) {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

/** 8 位小写字母数字 */
function randomToken(length) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (const byte of bytes) out += alphabet[byte % alphabet.length];
  return out;
}

/** 路由：cartId 切掉查询段，mode 只认 practice */
function parseRoute(params) {
  const hash = String(location.hash || '').replace(/^#/, '');
  const at = hash.indexOf('?');
  const query = new URLSearchParams(at >= 0 ? hash.slice(at + 1) : '');
  const mode = query.get('mode') === 'practice' ? 'practice' : 'exam';
  const raw = String(params && params.cartId != null ? params.cartId : '');
  return { cartId: raw.split('?')[0], mode };
}

export function examView(el, params) {
  const route = parseRoute(params);

  const shell = {
    screen: el,
    rail: document.getElementById('rail'),
    railHead: document.getElementById('rail-head'),
    railList: document.getElementById('rail-list'),
    sheetTitle: document.querySelector('.sheet-title'),
    answerGrid: document.getElementById('answer-grid'),
    answerCount: document.getElementById('answer-count'),
    clock: document.getElementById('sheet-clock'),
    submit: document.getElementById('submit-btn'),
    recent: document.getElementById('sheet-recent'),
    recentLabel: null,
    drawer: document.getElementById('drawer-btn'),
    hint: document.getElementById('hint'),
    status: document.getElementById('status'),
    toast: document.getElementById('toast'),
  };

  if (shell.recent && shell.recent.previousElementSibling) {
    shell.recentLabel = shell.recent.previousElementSibling;
  }

  const statusBefore = shell.status ? shell.status.textContent : '';
  const hintBefore = shell.hint ? shell.hint.textContent : '';
  const drawerBefore = shell.drawer ? shell.drawer.textContent : '';
  const labelBefore = shell.recentLabel ? shell.recentLabel.textContent : '';

  const state = {
    mode: route.mode,
    cartId: route.cartId,
    cart: null,
    order: [],
    index: new Map(),
    sections: [],
    attempt: null,
    verdicts: {},
    refOpen: {},
    refConfirm: null,
    confirmOpen: false,
    confirmEl: null,
    ticker: 0,
    saveTimer: 0,
    lastSavedAt: 0,
    chain: Promise.resolve(),
    alive: true,
    finished: false,
  };

  /* ---- 提示条 ---- */

  // 计时器挂在节点自己身上：视图卸载后提示条还要把这句话说完（自动交卷那句）
  function toast(message, duration = 2600) {
    if (!shell.toast) return;
    shell.toast.textContent = message;
    shell.toast.hidden = false;
    window.clearTimeout(shell.toast.__timer);
    shell.toast.__timer = window.setTimeout(() => {
      shell.toast.hidden = true;
    }, duration);
  }

  /* ---- 索引：扁平题序 + 大题 ---- */

  function buildIndex(cart) {
    const order = [];
    const sections = [];
    const index = new Map();

    const rawSections = Array.isArray(cart.sections) ? cart.sections : [];
    rawSections.forEach((section) => {
      const qids = [];
      const questions = Array.isArray(section.questions) ? section.questions : [];
      questions.forEach((question) => {
        const qid = String(question.id);
        const entry = {
          qid,
          index: order.length,
          sectionId: section.id,
          sectionTitle: section.title,
          type: section.type,
          question,
          points: Number(questionPoints(question, section.type)) || 0,
        };
        order.push(entry);
        index.set(qid, entry);
        qids.push(qid);
      });
      sections.push({ id: section.id, title: section.title, type: section.type, qids });
    });

    state.order = order;
    state.index = index;
    state.sections = sections;
  }

  function currentEntry() {
    if (!state.attempt) return state.order[0] || null;
    return state.index.get(state.attempt.cursor) || state.order[0] || null;
  }

  /* ---- 作答记录 ---- */

  function createAttempt() {
    const startedAt = Date.now();
    const minutes = Number(state.cart.duration);
    const deadline = state.mode === 'exam' && Number.isFinite(minutes) && minutes > 0
      ? startedAt + minutes * 60000
      : null;

    return {
      id: `att-${randomToken(8)}`,
      cartId: state.cartId,
      mode: state.mode,
      startedAt,
      deadline,
      submittedAt: null,
      status: 'active',
      order: state.order.map((entry) => entry.qid),
      cursor: state.order.length > 0 ? state.order[0].qid : '',
      answers: {},
      flags: [],
      self: {},
      // 重练卡带（drill- 前缀）标一下：结果页据此跳过错题入库与统计
      ...(String(state.cartId).startsWith('drill-') ? { isDrill: true } : {}),
    };
  }

  /** 错题本「去原卷」留下的一次性跳转目标：只认本卷、只认存在的题 */
  function applyJump() {
    let target = null;
    try {
      const raw = sessionStorage.getItem(JUMP_KEY);
      if (raw) sessionStorage.removeItem(JUMP_KEY);
      if (raw) target = JSON.parse(raw);
    } catch (err) {
      return;
    }
    if (!target || typeof target !== 'object') return;
    if (String(target.cartId || '') !== state.cartId) return;

    const qid = String(target.qid || '');
    if (!state.index.has(qid) || state.attempt.cursor === qid) return;

    state.attempt.cursor = qid;
    save();
  }

  /** 恢复旧记录时对齐当前卡带：题序重建、答案只留还存在的题 */
  function reconcile(saved) {
    const order = state.order.map((entry) => entry.qid);
    const known = new Set(order);
    const answers = {};
    const rawAnswers = saved.answers && typeof saved.answers === 'object' ? saved.answers : {};

    for (const qid of Object.keys(rawAnswers)) {
      if (known.has(qid)) answers[qid] = rawAnswers[qid];
    }

    return {
      ...saved,
      cartId: state.cartId,
      mode: state.mode,
      order,
      cursor: known.has(saved.cursor) ? saved.cursor : (order[0] || ''),
      answers,
      flags: Array.isArray(saved.flags) ? saved.flags.filter((qid) => known.has(qid)) : [],
      self: saved.self && typeof saved.self === 'object' ? saved.self : {},
    };
  }

  async function findActive() {
    const all = await db.all('attempts');
    const mine = (Array.isArray(all) ? all : []).filter((record) => record
      && record.cartId === state.cartId
      && record.mode === state.mode
      && record.status === 'active');

    if (mine.length === 0) return null;
    mine.sort((a, b) => Number(b.startedAt || 0) - Number(a.startedAt || 0));
    return mine[0];
  }

  /* ---- 保存：debounce 400ms / visibilitychange 立即 / 交卷前强制 ---- */

  function snapshot() {
    try {
      return JSON.parse(JSON.stringify(state.attempt));
    } catch {
      return state.attempt;
    }
  }

  function save() {
    if (!state.attempt || state.attempt.status !== 'active') return state.chain;

    const copy = snapshot();
    state.chain = state.chain
      .then(() => db.put('attempts', copy))
      .then(() => {
        state.lastSavedAt = Date.now();
      })
      .catch((err) => {
        console.warn('[exam] 自动保存失败', err);
        toast('保存失败，检查本机存储');
      });

    return state.chain;
  }

  function markDirty() {
    if (!state.attempt || state.attempt.status !== 'active') return;
    window.clearTimeout(state.saveTimer);
    state.saveTimer = window.setTimeout(() => {
      state.saveTimer = 0;
      save();
    }, SAVE_DEBOUNCE);
  }

  function flushSave() {
    window.clearTimeout(state.saveTimer);
    state.saveTimer = 0;
    return save();
  }

  /* ---- 判定 ---- */

  function answerOf(entry) {
    return state.attempt ? state.attempt.answers[entry.qid] : undefined;
  }

  function isAnswered(entry) {
    const value = answerOf(entry);
    if (value == null) return false;
    switch (entry.type) {
      case 'single':
        return typeof value === 'string' && value.trim() !== '';
      case 'multi':
        return Array.isArray(value) && value.length > 0;
      case 'judge':
        return typeof value === 'boolean';
      case 'fill':
      case 'codefill':
        return typeof value === 'object'
          && Object.values(value).some((item) => typeof item === 'string' && item.trim() !== '');
      case 'short':
      case 'codewrite':
        return typeof value === 'string' && value.trim() !== '';
      default:
        return false;
    }
  }

  function countAnswered() {
    return state.order.reduce((total, entry) => total + (isAnswered(entry) ? 1 : 0), 0);
  }

  function answeredIn(section) {
    return section.qids.reduce((total, qid) => {
      const entry = state.index.get(qid);
      return total + (entry && isAnswered(entry) ? 1 : 0);
    }, 0);
  }

  function computeVerdict(entry) {
    return gradeObjective(entry.question, entry.type, answerOf(entry));
  }

  /** 客观题的"正确答案"文字，只在练习模式错题时兜底显示 */
  function expectedText(entry) {
    const question = entry.question;
    switch (entry.type) {
      case 'single':
        return `正确答案：${String(question.answer || '')}`;
      case 'multi':
        return `正确答案：${(Array.isArray(question.answer) ? question.answer : []).join('、')}`;
      case 'judge':
        return `正确答案：${question.answer === true ? '正确' : '错误'}`;
      case 'fill': {
        const blanks = Array.isArray(question.blanks) ? question.blanks : [];
        const parts = blanks.map((blank, index) => {
          const accept = blank && Array.isArray(blank.accept) ? blank.accept : [];
          return `第 ${index + 1} 空：${accept[0] != null ? accept[0] : '—'}`;
        });
        return parts.join('；');
      }
      case 'codefill': {
        const slots = Array.isArray(question.slots) ? question.slots : [];
        return slots
          .map((slot) => `${slot.mark}：${Array.isArray(slot.accept) && slot.accept[0] != null ? slot.accept[0] : '—'}`)
          .join('；');
      }
      default:
        return '';
    }
  }

  /**
   * 练习模式的选项着色（M2 遗留 3）：
   *   错选项整行 6% alert 底 + 左侧竖线转 alert；正确选项标 accent（答对时同理）。
   * 只在练习模式生效；考试模式一个格子都不上色。
   */
  function paintOptionMarks(entry) {
    const box = el.querySelector('.q-options');
    if (!box) return;

    for (const row of box.querySelectorAll('.opt')) row.classList.remove('is-right', 'is-wrong');
    if (state.mode !== 'practice') return;

    const verdict = state.verdicts[entry.qid];
    if (!verdict
      || !verdict.detail
      || !Array.isArray(verdict.detail.parts)
      || verdict.detail.parts.length === 0) return;

    const answer = answerOf(entry);
    const upper = (item) => String(item == null ? '' : item).trim().toUpperCase();
    const expectedList = entry.type === 'multi'
      ? (Array.isArray(entry.question.answer) ? entry.question.answer : [])
      : [entry.question.answer];
    const givenList = entry.type === 'multi'
      ? (Array.isArray(answer) ? answer : [])
      : [answer];
    const expected = new Set(expectedList.map(upper));
    const given = new Set(givenList.filter((item) => typeof item === 'string').map(upper));
    const ok = Boolean(verdict.detail.correct);

    for (const row of box.querySelectorAll('.opt')) {
      const letter = String(row.dataset.key || '').toUpperCase();
      if (expected.has(letter)) row.classList.add('is-right');
      else if (!ok && given.has(letter)) row.classList.add('is-wrong');
    }
  }

  /* ---- 交互：选项 / 填空 / 标记 ---- */

  function syncOptions(entry) {
    const box = el.querySelector('.q-options');
    if (!box) return;
    const current = answerOf(entry);
    for (const row of box.querySelectorAll('.opt')) {
      const letter = row.dataset.key;
      const on = entry.type === 'multi'
        ? Array.isArray(current) && current.includes(letter)
        : current === letter;
      row.setAttribute('aria-checked', String(on));
      row.classList.toggle('is-on', on);
    }
  }

  function syncJudge(entry) {
    const box = el.querySelector('.q-judge');
    if (!box) return;
    const current = answerOf(entry);
    for (const button of box.querySelectorAll('.judge-btn')) {
      const on = button.dataset.value === String(current);
      button.setAttribute('aria-checked', String(on));
      button.classList.toggle('is-on', on);
    }
  }

  function pickOption(entry, letter) {
    if (!state.attempt || state.attempt.status !== 'active') return;

    if (entry.type === 'multi') {
      const current = Array.isArray(answerOf(entry)) ? answerOf(entry).slice() : [];
      const at = current.indexOf(letter);
      if (at >= 0) current.splice(at, 1);
      else current.push(letter);
      current.sort();
      state.attempt.answers[entry.qid] = current;
      delete state.verdicts[entry.qid]; // 还在改，先撤掉旧判定
      markDirty();
      syncOptions(entry);
      refreshTail(entry, { skipVerdict: true });
    } else {
      state.attempt.answers[entry.qid] = letter;
      markDirty();
      syncOptions(entry);
      refreshTail(entry);
    }

    paintSheet();
    paintRail();
  }

  function pickJudge(entry, value) {
    if (!state.attempt || state.attempt.status !== 'active') return;
    state.attempt.answers[entry.qid] = value;
    markDirty();
    syncJudge(entry);
    refreshTail(entry);
    paintSheet();
    paintRail();
  }

  function toggleFlag(qid) {
    if (!state.attempt || state.attempt.status !== 'active') return;
    const flags = state.attempt.flags;
    const at = flags.indexOf(qid);
    if (at >= 0) flags.splice(at, 1);
    else flags.push(qid);
    markDirty();

    const head = el.querySelector('.q-head');
    if (head) {
      const button = head.querySelector('.q-flag');
      const on = flags.includes(qid);
      if (button) {
        button.classList.toggle('is-on', on);
        button.setAttribute('aria-pressed', String(on));
      }
    }
    paintSheet();
  }

  /** 填空：把所有输入框收成一个 { b0, b1 } */
  function commitFill(entry) {
    const box = el.querySelector('.q-stem');
    if (!box) return;
    const value = {};
    for (const input of box.querySelectorAll('.blank-input')) {
      value[`b${input.dataset.index}`] = input.value;
    }
    state.attempt.answers[entry.qid] = value;
    markDirty();
    if (state.mode === 'practice') refreshTail(entry);
    paintSheet();
    paintRail();
  }

  /** 程序填空：{ '①': '…' } */
  function commitSlots(entry) {
    const box = el.querySelector('.q-codefill');
    if (!box) return;
    const value = {};
    for (const input of box.querySelectorAll('.slot-input')) {
      value[input.dataset.mark] = input.value;
    }
    state.attempt.answers[entry.qid] = value;
    markDirty();
    if (state.mode === 'practice') refreshTail(entry);
    paintSheet();
    paintRail();
  }

  /**
   * 输入即落盘，**不判定**。判定仍然只发生在 blur / Enter。
   *
   * 填空 / 代码填空这两类是短串，直接 save() 不做 400ms debounce：
   * 实测（M3）debounce 窗口内刷新，pagehide 里补的那次写来不及提交，
   * 答案会丢；而这两类一次写入只有几 KB，逐键写代价可以忽略。
   * 简答 / 改写的长文本仍走 400ms debounce（buildTextarea 里的 markDirty）。
   *
   * 答题卡只在「有没有答」发生变化时重画，免得每敲一个字重建 48 个格子。
   */
  function draftFill(entry) {
    if (!state.attempt || state.attempt.status !== 'active') return;
    const box = el.querySelector('.q-stem');
    if (!box) return;
    const before = isAnswered(entry);
    const value = {};
    for (const input of box.querySelectorAll('.blank-input')) {
      value[`b${input.dataset.index}`] = input.value;
    }
    state.attempt.answers[entry.qid] = value;
    save();
    if (isAnswered(entry) !== before) {
      paintSheet();
      paintRail();
    }
  }

  function draftSlots(entry) {
    if (!state.attempt || state.attempt.status !== 'active') return;
    const box = el.querySelector('.q-codefill');
    if (!box) return;
    const before = isAnswered(entry);
    const value = {};
    for (const input of box.querySelectorAll('.slot-input')) {
      value[input.dataset.mark] = input.value;
    }
    state.attempt.answers[entry.qid] = value;
    save();
    if (isAnswered(entry) !== before) {
      paintSheet();
      paintRail();
    }
  }

  /* ---- 渲染：题干 ---- */

  function buildBlankInput(entry, index) {
    const wrap = node('span', 'blank');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'blank-input';
    input.dataset.index = String(index);
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', `第 ${index + 1} 空`);

    const answers = answerOf(entry);
    const saved = answers && typeof answers[`b${index}`] === 'string' ? answers[`b${index}`] : '';
    input.value = saved;

    const commit = () => commitFill(entry);
    input.addEventListener('input', () => draftFill(entry));
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      commit();
    });

    wrap.append(input);
    return wrap;
  }

  /** 把文本节点里的 {{}} 换成输入框，顺序就是文档顺序 */
  function replaceHoles(frag, makeInput) {
    const walker = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT);
    const hits = [];
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (text.nodeValue && text.nodeValue.includes('{{}}')) hits.push(text);
    }

    for (const text of hits) {
      const parts = text.nodeValue.split('{{}}');
      const holder = document.createDocumentFragment();
      parts.forEach((part, index) => {
        if (index > 0) holder.append(makeInput(index - 1));
        if (part) holder.append(document.createTextNode(part));
      });
      text.replaceWith(holder);
    }
  }

  function buildStem(entry) {
    const stem = node('div', 'q-stem');

    if (entry.type === 'fill') {
      const frag = renderMarkdown(entry.question.stem || '');
      replaceHoles(frag, (index) => buildBlankInput(entry, index));
      stem.append(frag);
    } else {
      stem.append(renderMarkdown(entry.question.stem || ''));
    }

    const note = entry.question.note;
    if (typeof note === 'string' && note.trim() !== '') {
      stem.append(node('p', 'q-note', note));
    }

    return stem;
  }

  /* ---- 渲染：作答区 ---- */

  function buildOptions(entry) {
    const wrap = node('div', 'q-options');
    wrap.setAttribute('role', entry.type === 'multi' ? 'group' : 'radiogroup');

    const options = Array.isArray(entry.question.options) ? entry.question.options : [];
    const current = answerOf(entry);

    options.forEach((text, i) => {
      const letter = LETTERS[i] || String(i + 1);
      const on = entry.type === 'multi'
        ? Array.isArray(current) && current.includes(letter)
        : current === letter;

      const row = node('button', on ? 'opt is-on' : 'opt');
      row.type = 'button';
      row.dataset.key = letter;
      row.setAttribute('role', entry.type === 'multi' ? 'checkbox' : 'radio');
      row.setAttribute('aria-checked', String(on));

      row.append(node('span', entry.type === 'multi' ? 'opt-dot opt-dot--box' : 'opt-dot'));
      row.append(node('span', 'opt-key', letter));

      const body = node('span', 'opt-text');
      body.append(renderMarkdown(String(text), { inline: true }));
      row.append(body);

      row.addEventListener('click', () => pickOption(entry, letter));
      wrap.append(row);
    });

    return wrap;
  }

  function buildJudge(entry) {
    const wrap = node('div', 'q-judge');
    wrap.setAttribute('role', 'radiogroup');

    const current = answerOf(entry);
    [{ value: true, label: '正确' }, { value: false, label: '错误' }].forEach((item) => {
      const on = typeof current === 'boolean' && current === item.value;
      const button = node('button', on ? 'judge-btn is-on' : 'judge-btn', item.label);
      button.type = 'button';
      button.dataset.value = String(item.value);
      button.setAttribute('role', 'radio');
      button.setAttribute('aria-checked', String(on));
      button.addEventListener('click', () => pickJudge(entry, item.value));
      wrap.append(button);
    });

    return wrap;
  }

  function buildSlotInput(entry, mark) {
    const wrap = node('span', 'slot');
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'slot-input';
    input.dataset.mark = mark;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.setAttribute('aria-label', `空位 ${mark}`);

    const answers = answerOf(entry);
    input.value = answers && typeof answers[mark] === 'string' ? answers[mark] : '';

    const commit = () => commitSlots(entry);
    input.addEventListener('input', () => draftSlots(entry));
    input.addEventListener('blur', commit);
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      commit();
    });

    wrap.append(input);
    return wrap;
  }

  function buildCodeFill(entry) {
    const wrap = node('div', 'q-codefill');
    const question = entry.question;
    const code = typeof question.code === 'string' ? question.code : '';
    const slots = Array.isArray(question.slots) ? question.slots : [];

    if (typeof question.givenTitle === 'string' && question.givenTitle.trim() !== '') {
      wrap.append(node('p', 'q-code-title', question.givenTitle));
    }

    const pre = node('pre', 'q-code');
    const codeEl = document.createElement('code');
    const inlineMarks = slots.filter((slot) => slot && slot.where !== 'after').map((slot) => String(slot.mark));

    let rest = code;
    while (rest.length > 0) {
      let best = -1;
      let mark = null;
      for (const candidate of inlineMarks) {
        if (!candidate) continue;
        const at = rest.indexOf(candidate);
        if (at >= 0 && (best < 0 || at < best)) {
          best = at;
          mark = candidate;
        }
      }
      if (best < 0) {
        codeEl.append(document.createTextNode(rest));
        break;
      }
      if (best > 0) codeEl.append(document.createTextNode(rest.slice(0, best)));
      codeEl.append(buildSlotInput(entry, mark));
      rest = rest.slice(best + mark.length);
    }

    pre.append(codeEl);
    wrap.append(pre);

    const after = slots.filter((slot) => slot && slot.where === 'after');
    if (after.length > 0) {
      const list = node('div', 'q-after-slots');
      after.forEach((slot) => {
        const row = node('div', 'q-after-item');
        row.append(node('p', 'q-after-prompt', `${slot.mark} ${slot.prompt || ''}`.trim()));
        row.append(buildSlotInput(entry, String(slot.mark)));
        list.append(row);
      });
      wrap.append(list);
    }

    return wrap;
  }

  function buildTextarea(entry, isCode) {
    const area = document.createElement('textarea');
    area.className = isCode ? 'q-textarea q-textarea--code' : 'q-textarea';
    area.rows = isCode ? 12 : 6;
    area.spellcheck = false;
    area.setAttribute('aria-label', isCode ? '程序改写' : '作答');

    const saved = answerOf(entry);
    area.value = typeof saved === 'string' ? saved : '';
    let answered = area.value.trim() !== '';

    area.addEventListener('input', () => {
      state.attempt.answers[entry.qid] = area.value;
      markDirty();
      const now = area.value.trim() !== '';
      if (now !== answered) {
        answered = now;
        paintSheet();
        paintRail();
      }
    });

    if (isCode) {
      // Tab 插 2 空格，不跳焦点
      area.addEventListener('keydown', (event) => {
        if (event.key !== 'Tab') return;
        event.preventDefault();
        const start = area.selectionStart;
        const end = area.selectionEnd;
        area.value = `${area.value.slice(0, start)}  ${area.value.slice(end)}`;
        area.selectionStart = start + 2;
        area.selectionEnd = start + 2;
        area.dispatchEvent(new Event('input'));
      });
    }

    return area;
  }

  function buildCodeWrite(entry) {
    const wrap = node('div', 'q-codewrite');
    const question = entry.question;

    const given = typeof question.given === 'string' ? question.given : '';
    if (given) {
      if (typeof question.givenTitle === 'string' && question.givenTitle.trim() !== '') {
        wrap.append(node('p', 'q-code-title', question.givenTitle));
      }
      const pre = node('pre', 'q-code');
      const codeEl = document.createElement('code');
      codeEl.append(document.createTextNode(given));
      pre.append(codeEl);
      wrap.append(pre);
    }

    const req = Array.isArray(question.req) ? question.req : [];
    if (req.length > 0) {
      const list = node('ol', 'q-req');
      req.forEach((item) => {
        const li = document.createElement('li');
        li.append(renderMarkdown(String(item), { inline: true }));
        list.append(li);
      });
      wrap.append(list);
    }

    wrap.append(buildTextarea(entry, true));
    return wrap;
  }

  function buildBody(entry) {
    const body = node('div', 'q-body');
    switch (entry.type) {
      case 'single':
      case 'multi':
        body.append(buildOptions(entry));
        break;
      case 'judge':
        body.append(buildJudge(entry));
        break;
      case 'fill':
        // 输入框已经长在题干里了
        break;
      case 'codefill':
        body.append(buildCodeFill(entry));
        break;
      case 'short':
        body.append(buildTextarea(entry, false));
        break;
      case 'codewrite':
        body.append(buildCodeWrite(entry));
        break;
      default:
        break;
    }
    return body;
  }

  /* ---- 渲染：判定 / 解析 / 参考答案 ---- */

  function buildExplain(entry) {
    const question = entry.question;
    const explain = typeof question.explain === 'string' ? question.explain.trim() : '';
    const fallback = expectedText(entry);
    if (!explain && !fallback) return null;

    const box = node('section', 'q-ref');
    box.append(node('p', 'q-ref-label', explain ? '解析' : '正确答案'));

    const body = node('div', 'q-ref-body');
    body.append(renderMarkdown(explain || fallback));
    box.append(body);
    return box;
  }

  function buildReference(entry) {
    const question = entry.question;
    const answer = typeof question.answer === 'string' ? question.answer : '';
    const rubric = Array.isArray(question.rubric) ? question.rubric : [];
    if (!answer && rubric.length === 0) return null;

    const practice = state.mode === 'practice';
    const open = practice || state.refOpen[entry.qid] === true;

    const box = node('section', 'q-ref');

    const head = node('div', 'q-ref-head');
    head.append(node('p', 'q-ref-label', '参考答案'));

    if (!practice) {
      if (open) {
        const hide = node('button', 'link q-ref-toggle', '收起');
        hide.type = 'button';
        hide.addEventListener('click', () => {
          state.refOpen[entry.qid] = false;
          refreshTail(entry);
        });
        head.append(hide);
      } else if (state.refConfirm !== entry.qid) {
        const show = node('button', 'link q-ref-toggle', '看参考答案');
        show.type = 'button';
        show.addEventListener('click', () => {
          state.refConfirm = entry.qid;
          refreshTail(entry);
        });
        head.append(show);
      }
    }

    box.append(head);

    // 考试模式点开要二次确认
    if (!practice && state.refConfirm === entry.qid) {
      const warn = node('div', 'q-ref-confirm');
      warn.append(node('p', 'q-ref-warn', '看答案会影响这次考试的自评。'));

      const actions = node('div', 'q-ref-actions');
      const confirm = node('button', 'btn btn--secondary btn--compact', '仍然查看');
      confirm.type = 'button';
      confirm.addEventListener('click', () => {
        state.refConfirm = null;
        state.refOpen[entry.qid] = true;
        refreshTail(entry);
      });
      const cancel = node('button', 'link', '取消');
      cancel.type = 'button';
      cancel.addEventListener('click', () => {
        state.refConfirm = null;
        refreshTail(entry);
      });
      actions.append(confirm, cancel);
      warn.append(actions);
      box.append(warn);
    }

    if (open) {
      const body = node('div', 'q-ref-body');
      body.append(renderMarkdown(answer || '（卡带没给参考答案）'));

      if (rubric.length > 0) {
        const list = node('ul', 'q-rubric');
        rubric.forEach((item) => {
          const li = node('li', 'q-rubric-item');
          const text = node('span', 'q-rubric-text');
          text.append(renderMarkdown(String(item && item.text != null ? item.text : ''), { inline: true }));
          li.append(text);
          li.append(node('span', 'q-rubric-points', `${formatPoints(item && item.points)} 分`));
          list.append(li);
        });
        body.append(list);
      }

      box.append(body);
    }

    return box;
  }

  function tailNodes(entry, options = {}) {
    const out = [];

    if (state.mode === 'practice'
      && OBJECTIVE.has(entry.type)
      && !options.skipVerdict
      && isAnswered(entry)) {
      const verdict = computeVerdict(entry);
      state.verdicts[entry.qid] = verdict;
      const ok = verdict.detail.correct;

      const line = node('div', ok ? 'q-verdict is-ok' : 'q-verdict is-bad');
      line.append(node('p', 'q-verdict-text', ok ? '正确' : '不正确'));
      line.append(node('span', 'q-verdict-score', `${formatPoints(verdict.earned)} / ${formatPoints(verdict.max)}`));
      out.push(line);

      if (!ok) {
        const explain = buildExplain(entry);
        if (explain) out.push(explain);
      }

      return out;
    }

    if (entry.type === 'short' || entry.type === 'codewrite') {
      const reference = buildReference(entry);
      if (reference) out.push(reference);
    }

    return out;
  }

  function refreshTail(entry, options) {
    const tail = el.querySelector('.q-tail');
    if (!tail) return;
    tail.replaceChildren(...tailNodes(entry, options || {}));
    paintOptionMarks(entry);
  }

  /* ---- 渲染：题头 / 导航 / 整题 ---- */

  function buildHead(entry) {
    const head = node('div', 'q-head');

    const line = node('p', 'q-line');
    line.append(node('span', 'q-index', String(entry.index + 1)));
    line.append(node('span', 'q-total', `/ ${state.order.length} · ${formatPoints(entry.points)} 分`));
    head.append(line);

    const flagged = state.attempt.flags.includes(entry.qid);
    const flag = node('button', flagged ? 'q-flag is-on' : 'q-flag', '标记');
    flag.type = 'button';
    flag.setAttribute('aria-pressed', String(flagged));
    flag.addEventListener('click', () => toggleFlag(entry.qid));
    head.append(flag);

    return head;
  }

  function buildNav(entry) {
    const nav = node('div', 'q-nav');

    const prev = node('button', 'btn btn--secondary', '上一题');
    prev.type = 'button';
    prev.disabled = entry.index === 0;
    prev.addEventListener('click', () => go(entry.index - 1));

    const last = entry.index === state.order.length - 1;
    const next = node('button', 'btn btn--secondary', last ? '交卷' : '下一题');
    next.type = 'button';
    next.addEventListener('click', () => {
      if (last) requestSubmit();
      else go(entry.index + 1);
    });

    nav.append(prev, next);
    return nav;
  }

  function buildQuestion(entry) {
    const box = node('div', 'exam-q');
    box.append(buildHead(entry));
    box.append(buildStem(entry));
    box.append(buildBody(entry));

    const tail = node('div', 'q-tail');
    tail.append(...tailNodes(entry));
    box.append(tail);

    box.append(buildNav(entry));
    return box;
  }

  function paintMain() {
    if (!state.alive) return;
    const entry = currentEntry();
    if (!entry) {
      el.replaceChildren(node('p', 'empty-label', '这张卡带没有题目。'));
      return;
    }
    el.replaceChildren(buildQuestion(entry));
    paintOptionMarks(entry);
    if (el.scrollTop) el.scrollTop = 0;
  }

  function go(index) {
    if (!state.attempt || index < 0 || index >= state.order.length) return;
    const entry = state.order[index];
    if (entry.qid === state.attempt.cursor) return;

    state.attempt.cursor = entry.qid;
    state.refConfirm = null;
    markDirty();
    paintMain();
    paintRail();
    paintSheet();
  }

  /* ---- 渲染：rail 大题导航 ---- */

  function paintRail() {
    if (!shell.railList) return;
    if (shell.rail) shell.rail.classList.remove('is-empty');
    if (shell.railHead) shell.railHead.textContent = `大题 · ${state.sections.length}`;

    const current = currentEntry();
    const currentSection = current ? current.sectionId : null;

    const rows = state.sections.map((section) => {
      const row = node('div', section.id === currentSection ? 'sec-row is-current' : 'sec-row');
      row.dataset.section = section.id;
      row.append(node('span', 'sec-name', section.title));
      row.append(node('span', 'sec-count', `${answeredIn(section)}/${section.qids.length}`));
      return row;
    });

    shell.railList.replaceChildren(...rows);
  }

  function onRailClick(event) {
    const target = event.target;
    const row = target && typeof target.closest === 'function' ? target.closest('.sec-row') : null;
    if (!row || !shell.railList || !shell.railList.contains(row)) return;

    const section = state.sections.find((item) => item.id === row.dataset.section);
    if (!section || section.qids.length === 0) return;

    const entry = state.index.get(section.qids[0]);
    if (entry) go(entry.index);
  }

  /* ---- 渲染：sheet ---- */

  function paintSheet() {
    const total = state.order.length;
    const answered = countAnswered();

    if (shell.answerCount) shell.answerCount.textContent = `${answered} / ${total}`;
    if (shell.drawer) shell.drawer.textContent = `答题卡 ${answered}/${total}`;

    if (shell.recentLabel) shell.recentLabel.textContent = '未答';
    if (shell.recent) {
      const left = total - answered;
      shell.recent.textContent = `${left} 题`;
      shell.recent.classList.toggle('is-empty', left === 0);
    }

    if (!shell.answerGrid) return;

    const cells = state.order.map((entry, i) => {
      const cell = node('button', 'answer-cell', String(i + 1));
      cell.type = 'button';
      cell.dataset.qid = entry.qid;
      cell.setAttribute('aria-label', `第 ${i + 1} 题`);

      if (isAnswered(entry)) cell.classList.add('is-answered');
      if (state.attempt && entry.qid === state.attempt.cursor) cell.classList.add('is-current');
      if (state.attempt && state.attempt.flags.includes(entry.qid)) cell.classList.add('is-flagged');

      const verdict = state.verdicts[entry.qid];
      if (state.mode === 'practice' && verdict) {
        cell.classList.add(verdict.detail.correct ? 'is-correct' : 'is-wrong');
      }

      cell.addEventListener('click', () => {
        go(entry.index);
        setDrawer(false);
      });
      return cell;
    });

    shell.answerGrid.replaceChildren(...cells);

    // 答完立刻刷新状态栏，不用等下一秒的 tick
    updateStatus();
  }

  /* ---- 计时 ---- */

  function updateClock() {
    if (!shell.clock || !state.attempt) return;

    if (state.mode === 'exam' && state.attempt.deadline) {
      const left = Math.max(0, Number(state.attempt.deadline) - Date.now());
      shell.clock.textContent = formatClock(left);
      shell.clock.classList.remove('is-practice');
      shell.clock.classList.toggle('is-alert', left <= ALERT_MS);

      if (left > 0 && left <= 60000) {
        shell.clock.classList.toggle('is-dim');
      } else {
        shell.clock.classList.remove('is-dim');
      }

      if (left <= 0) autoSubmit();
      return;
    }

    const elapsed = Math.max(0, Date.now() - Number(state.attempt.startedAt || Date.now()));
    shell.clock.textContent = formatClock(elapsed);
    shell.clock.classList.add('is-practice');
    shell.clock.classList.remove('is-alert', 'is-dim');
  }

  function updateStatus() {
    if (!shell.status || !state.attempt) return;
    const total = state.order.length;
    const answered = countAnswered();
    const modeLabel = state.mode === 'exam' ? '考试' : '练习';
    const seconds = state.lastSavedAt ? Math.floor((Date.now() - state.lastSavedAt) / 1000) : null;
    const saved = seconds == null ? '自动保存已开' : `已保存 · ${seconds} 秒前`;

    // 拆两段：手机上只留「已保存 · N 秒前」，别挤成两行
    shell.status.replaceChildren(
      node('span', 'st-mode', `${modeLabel} · 已答 ${answered}/${total} · `),
      node('span', 'st-save', saved)
    );
  }

  function tick() {
    if (!state.alive) return;
    updateClock();
    updateStatus();
  }

  function startTicker() {
    stopTicker();
    tick();
    state.ticker = window.setInterval(tick, 1000);
  }

  function stopTicker() {
    if (state.ticker) {
      window.clearInterval(state.ticker);
      state.ticker = 0;
    }
  }

  /* ---- 交卷 ---- */

  function paintSubmit() {
    const button = shell.submit;
    if (!button) return;

    if (state.confirmOpen) {
      button.hidden = true;
      if (!state.confirmEl) {
        state.confirmEl = node('div', 'exam-confirm');
        button.after(state.confirmEl);
      }

      const left = state.order.length - countAnswered();
      const text = left > 0 ? `还有 ${left} 题没答 · 确认交卷？` : '全部已答 · 确认交卷？';

      const confirm = node('button', 'btn btn--primary btn--block', '确认交卷');
      confirm.type = 'button';
      confirm.addEventListener('click', () => submit(false));

      const cancel = node('button', 'btn btn--secondary btn--block', '继续作答');
      cancel.type = 'button';
      cancel.addEventListener('click', () => {
        state.confirmOpen = false;
        paintSubmit();
      });

      state.confirmEl.replaceChildren(node('p', 'exam-confirm-text', text), confirm, cancel);
      return;
    }

    button.hidden = false;
    if (state.confirmEl) {
      state.confirmEl.remove();
      state.confirmEl = null;
    }
  }

  function requestSubmit() {
    if (!state.attempt || state.attempt.status !== 'active' || state.confirmOpen) return;
    state.confirmOpen = true;
    paintSubmit();
  }

  async function submit(auto) {
    if (!state.attempt || state.attempt.status !== 'active' || state.finished) return;
    state.finished = true;

    state.confirmOpen = false;
    paintSubmit();
    stopTicker();

    await flushSave();

    state.attempt.status = 'submitted';
    state.attempt.submittedAt = Date.now();

    try {
      await db.put('attempts', snapshot());
    } catch (err) {
      console.error('[exam] 交卷写入失败', err);
      toast('交卷写入失败，检查本机存储');
      state.finished = false;
      startTicker();
      return;
    }

    if (auto) toast('时间到，已自动交卷', 3200);
    location.hash = `#/result/${state.attempt.id}`;
  }

  function autoSubmit() {
    if (state.finished) return;
    submit(true);
  }

  /* ---- 键盘 ---- */

  function pickLetter(key) {
    if (/^[1-6]$/.test(key)) return LETTERS[Number(key) - 1];
    if (/^[a-f]$/i.test(key)) return key.toUpperCase();
    return null;
  }

  function onKeydown(event) {
    if (!state.alive || !state.attempt || state.attempt.status !== 'active') return;

    const target = event.target;
    const tag = target && target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (target && target.isContentEditable) return;

    const entry = currentEntry();
    if (!entry) return;

    if (event.ctrlKey && event.key === 'Enter') {
      event.preventDefault();
      requestSubmit();
      return;
    }

    if (event.key === 'Escape') {
      if (state.confirmOpen) {
        event.preventDefault();
        state.confirmOpen = false;
        paintSubmit();
      }
      return;
    }

    if (event.altKey || event.ctrlKey || event.metaKey) return;

    const key = event.key;

    if (key === 'ArrowDown' || key === 'j' || key === 'J') {
      event.preventDefault();
      go(entry.index + 1);
      return;
    }

    if (key === 'ArrowUp' || key === 'k' || key === 'K') {
      event.preventDefault();
      go(entry.index - 1);
      return;
    }

    if (key === 'f' || key === 'F') {
      event.preventDefault();
      toggleFlag(entry.qid);
      return;
    }

    if (key === 'Enter') {
      event.preventDefault();
      if (entry.index === state.order.length - 1) requestSubmit();
      else go(entry.index + 1);
      return;
    }

    const letter = pickLetter(key);
    if (!letter) return;

    const options = Array.isArray(entry.question.options) ? entry.question.options : [];
    if (options.length === 0) return;

    const at = LETTERS.indexOf(letter);
    if (at < 0 || at >= options.length) return;

    event.preventDefault();
    if (entry.type === 'single') pickOption(entry, letter);
    else if (entry.type === 'multi') pickOption(entry, letter);
  }

  /* ---- 手机抽屉 ---- */

  function setDrawer(open) {
    if (open) document.body.dataset.drawer = 'open';
    else delete document.body.dataset.drawer;
    if (shell.drawer) shell.drawer.setAttribute('aria-expanded', String(Boolean(open)));
  }

  function onDrawerClick() {
    setDrawer(document.body.dataset.drawer !== 'open');
  }

  /* ---- 可见性 / 卸载前落盘 ---- */

  function onVisibility() {
    if (document.visibilityState === 'hidden') flushSave();
  }

  function onPageHide() {
    flushSave();
  }

  /* ---- 启动 ---- */

  async function boot() {
    let record;
    try {
      record = await db.get('cartridges', state.cartId);
    } catch (err) {
      console.error('[exam] 读卡带失败', err);
      if (!state.alive) return;
      toast('读不到卡带，回卡槽。');
      location.hash = '#/shelf';
      return;
    }

    if (!state.alive) return;

    if (!record || !record.data) {
      toast('卡槽里没有这张卡带。');
      location.hash = '#/shelf';
      return;
    }

    state.cart = record.data;
    buildIndex(state.cart);

    let restored = null;
    try {
      restored = await findActive();
    } catch (err) {
      console.warn('[exam] 读作答记录失败，按新开处理', err);
    }
    if (!state.alive) return;

    if (restored) {
      state.attempt = reconcile(restored);
      state.lastSavedAt = Date.now();
    } else {
      state.attempt = createAttempt();
      await save();
      state.lastSavedAt = Date.now();
    }
    if (!state.alive) return;

    if (state.attempt.status !== 'active') {
      location.hash = `#/result/${state.attempt.id}`;
      return;
    }

    applyJump();

    document.body.classList.add('exam-mode');
    if (shell.answerGrid) shell.answerGrid.removeAttribute('aria-hidden');
    if (shell.hint) shell.hint.textContent = HINT;

    if (shell.submit) {
      shell.submit.className = 'btn btn--primary btn--block';
      shell.submit.disabled = false;
      shell.submit.removeAttribute('aria-disabled');
      shell.submit.removeAttribute('title');
      shell.submit.textContent = '交卷';
      shell.submit.addEventListener('click', requestSubmit);
    }

    paintRail();
    paintMain();
    paintSheet();
    paintSubmit();
    startTicker();

    if (restored) toast('已恢复上次进度');
  }

  /* ---- 接线 ---- */

  document.addEventListener('keydown', onKeydown);
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', onPageHide);
  if (shell.railList) shell.railList.addEventListener('click', onRailClick);
  if (shell.drawer) shell.drawer.addEventListener('click', onDrawerClick);

  el.replaceChildren(node('p', 'empty-label', '读取卡带…'));
  boot().catch((err) => {
    console.error('[exam] 启动失败', err);
    if (!state.alive) return;
    el.replaceChildren(node('p', 'empty-label', '答题页打不开，看控制台。'));
  });

  return function cleanup() {
    state.alive = false;
    stopTicker();
    window.clearTimeout(state.saveTimer);
    flushSave();

    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
    if (shell.railList) shell.railList.removeEventListener('click', onRailClick);
    if (shell.drawer) shell.drawer.removeEventListener('click', onDrawerClick);

    document.body.classList.remove('exam-mode');
    setDrawer(false);

    if (shell.answerGrid) {
      shell.answerGrid.replaceChildren();
      shell.answerGrid.setAttribute('aria-hidden', 'true');
    }
    if (shell.answerCount) shell.answerCount.textContent = '0 / 0';
    if (shell.clock) {
      shell.clock.textContent = '—';
      shell.clock.className = 'sheet-clock';
    }
    if (shell.recentLabel) shell.recentLabel.textContent = labelBefore || '最近一次';
    if (shell.recent) {
      shell.recent.textContent = '暂无记录';
      shell.recent.classList.add('is-empty');
    }
    if (shell.submit) {
      shell.submit.removeEventListener('click', requestSubmit);
      shell.submit.hidden = false;
      shell.submit.className = 'btn btn--secondary btn--block';
      shell.submit.disabled = true;
      shell.submit.setAttribute('aria-disabled', 'true');
      shell.submit.title = '待 M1 接通';
      shell.submit.textContent = '交卷';
    }
    if (state.confirmEl) {
      state.confirmEl.remove();
      state.confirmEl = null;
    }
    if (shell.drawer) shell.drawer.textContent = drawerBefore || '答题卡 0/0';
    if (shell.hint) shell.hint.textContent = hintBefore || '';
    if (shell.status) shell.status.textContent = statusBefore || '就绪';
  };
}

export default examView;
