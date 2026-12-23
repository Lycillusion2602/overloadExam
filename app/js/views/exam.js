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
import { confirmAction } from '../dialog.js';
import { openAttempt, writeAttempt } from '../attempt-store.js';
import { questionPoints } from '../cart-rules.mjs';
import { gradeObjective } from '../grade.js';
import { renderMarkdown } from '../md.js';
import { buildExamHint, getShortcuts, matchAction } from '../shortcuts.js';
import { isShuffleOptionsEnabled, shuffleCartOptions } from '../shuffle.js';

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];
const OBJECTIVE = new Set(['single', 'multi', 'judge', 'fill', 'codefill']);
const ALERT_MS = 5 * 60 * 1000;
const HINT = '1-6 选项 · ↑↓ 上下题 · F 标记 · Enter 下一题 · Ctrl+Enter 交卷';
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
    sheetFilter: 'all',
    leavePrompt: false,
    confirmOpen: false,
    confirmEl: null,
    ticker: 0,
    saveTimer: 0,
    lastSavedAt: 0,
    persistedLocal: null,
    saveError: '',
    saveConflict: false,
    autoFailed: false,
    chain: Promise.resolve(),
    alive: true,
    finished: false,
  };
  let pauseButton = null;
  let redoButton = null;
  let sheetFilters = null;
  let leaveController = null;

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
      // 每次新开考试/练习按偏好随机打乱选择题选项顺序，保存在快照里以便暂停恢复与结果复盘一致
      ...(isShuffleOptionsEnabled() ? { cartSnapshot: shuffleCartOptions(state.cart) } : {}),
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

  /* ---- 保存：按题合并，写入完成后才显示已保存 ---- */

  function snapshot() {
    try {
      return JSON.parse(JSON.stringify(state.attempt));
    } catch {
      return state.attempt;
    }
  }

  function save(transition = null) {
    if (!state.attempt || state.attempt.status !== 'active') return state.chain;

    const copy = snapshot();
    state.chain = state.chain
      .then(() => writeAttempt(copy, state.persistedLocal, transition))
      .then((record) => {
        state.persistedLocal = copy;
        state.lastSavedAt = Date.now();
        state.saveError = '';
        state.saveConflict = false;
        if (transition) state.attempt = record;
        return true;
      })
      .catch((err) => {
        console.warn('[exam] 自动保存失败', err);
        state.saveError = err.code === 'ATTEMPT_CHANGED' ? err.message : '保存失败，请检查本机存储';
        state.saveConflict = err.code === 'ATTEMPT_CHANGED';
        updateStatus();
        toast(state.saveError);
        return false;
      });

    return state.chain;
  }

  function markDirty() {
    if (!state.attempt || state.attempt.status !== 'active') return;
    save();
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
      save(); // 选择题不吃 debounce：pagehide 的 flush 在卸载时提交不了，见 QA 2026-12-08 D1
      syncOptions(entry);
      refreshTail(entry, { skipVerdict: true });
    } else {
      state.attempt.answers[entry.qid] = letter;
      save(); // 同上：一次点击几十字节，逐次落盘换掉 400ms 窗口
      syncOptions(entry);
      refreshTail(entry);
    }

    paintSheet();
    paintRail();
  }

  function pickJudge(entry, value) {
    if (!state.attempt || state.attempt.status !== 'active') return;
    state.attempt.answers[entry.qid] = value;
    save(); // 同 pickOption：判断题也要立刻落盘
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
    save(); // 标记同样立刻落盘

    const head = el.querySelector('.q-head');
    if (head) {
      const button = head.querySelector('.q-flag');
      const on = flags.includes(qid);
      if (button) {
        button.classList.toggle('is-on', on);
        button.setAttribute('aria-pressed', String(on));
        button.textContent = on ? '已标记' : '标记本题';
      }
    }
    paintSheet();
  }

  /** 填空：把所有输入框收成一个 { b0, b1 } */
  function commitFill(entry, check = false) {
    const box = el.querySelector('.q-stem');
    if (!box) return;
    const value = {};
    for (const input of box.querySelectorAll('.blank-input')) {
      value[`b${input.dataset.index}`] = input.value;
    }
    state.attempt.answers[entry.qid] = value;
    markDirty();
    if (state.mode === 'practice') {
      if (check) refreshTail(entry, { check: true });
      else refreshTail(entry, { skipVerdict: !state.verdicts[entry.qid] });
    }
    paintSheet();
    paintRail();
  }

  /** 程序填空：{ '①': '…' } */
  function commitSlots(entry, check = false) {
    const box = el.querySelector('.q-codefill');
    if (!box) return;
    const value = {};
    for (const input of box.querySelectorAll('.slot-input')) {
      value[input.dataset.mark] = input.value;
    }
    state.attempt.answers[entry.qid] = value;
    markDirty();
    if (state.mode === 'practice') {
      if (check) refreshTail(entry, { check: true });
      else refreshTail(entry, { skipVerdict: !state.verdicts[entry.qid] });
    }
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
    const hadVerdict = Boolean(state.verdicts[entry.qid]);
    const value = {};
    for (const input of box.querySelectorAll('.blank-input')) {
      value[`b${input.dataset.index}`] = input.value;
    }
    state.attempt.answers[entry.qid] = value;
    if (hadVerdict) delete state.verdicts[entry.qid];
    save();
    if (state.mode === 'practice' && (isAnswered(entry) !== before || hadVerdict)) {
      refreshTail(entry, { skipVerdict: true });
    }
    if (isAnswered(entry) !== before || hadVerdict) {
      paintSheet();
      paintRail();
    }
  }

  function draftSlots(entry) {
    if (!state.attempt || state.attempt.status !== 'active') return;
    const box = el.querySelector('.q-codefill');
    if (!box) return;
    const before = isAnswered(entry);
    const hadVerdict = Boolean(state.verdicts[entry.qid]);
    const value = {};
    for (const input of box.querySelectorAll('.slot-input')) {
      value[input.dataset.mark] = input.value;
    }
    state.attempt.answers[entry.qid] = value;
    if (hadVerdict) delete state.verdicts[entry.qid];
    save();
    if (state.mode === 'practice' && (isAnswered(entry) !== before || hadVerdict)) {
      refreshTail(entry, { skipVerdict: true });
    }
    if (isAnswered(entry) !== before || hadVerdict) {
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

    input.addEventListener('input', () => draftFill(entry));
    input.addEventListener('blur', () => commitFill(entry, false));
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const all = [...el.querySelectorAll('.blank-input')];
      const pos = all.indexOf(input);
      if (pos >= 0 && pos < all.length - 1) {
        all[pos + 1].focus();
      } else {
        commitFill(entry, true);
      }
    });

    wrap.append(input);
    return wrap;
  }

  /** 把文本节点里的 {{}} 换成输入框，跨节点连续编号 */
  function replaceHoles(frag, makeInput) {
    const walker = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT);
    const hits = [];
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (text.nodeValue && text.nodeValue.includes('{{}}')) hits.push(text);
    }

    let blankIndex = 0;
    for (const text of hits) {
      const parts = text.nodeValue.split('{{}}');
      const holder = document.createDocumentFragment();
      parts.forEach((part, index) => {
        if (index > 0) {
          holder.append(makeInput(blankIndex));
          blankIndex += 1;
        }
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

    input.addEventListener('input', () => draftSlots(entry));
    input.addEventListener('blur', () => commitSlots(entry, false));
    input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      const all = [...el.querySelectorAll('.slot-input')];
      const pos = all.indexOf(input);
      if (pos >= 0 && pos < all.length - 1) {
        all[pos + 1].focus();
      } else {
        commitSlots(entry, true);
      }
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
    const verdict = state.verdicts[entry.qid];
    const isFillLike = entry.type === 'fill' || entry.type === 'codefill';

    if (!explain && !fallback && !isFillLike) return null;

    const box = node('section', 'q-ref');
    box.append(node('p', 'q-ref-label', explain ? '解析' : '正确答案'));

    const body = node('div', 'q-ref-body');

    if (isFillLike && verdict && verdict.detail && Array.isArray(verdict.detail.parts) && verdict.detail.parts.length > 0) {
      const list = node('ul', 'q-fill-breakdown');
      const slots = Array.isArray(question.slots) ? question.slots : [];
      verdict.detail.parts.forEach((part, idx) => {
        const li = node('li', part.ok ? 'q-fill-row is-ok' : 'q-fill-row is-bad');
        const label = entry.type === 'codefill' ? String(part.key || `空 ${idx + 1}`) : `第 ${idx + 1} 空`;
        const ans = Array.isArray(part.expected) && part.expected.length > 0 ? part.expected[0] : '—';
        const slotExplain = entry.type === 'codefill' && slots[idx] && typeof slots[idx].explain === 'string'
          ? slots[idx].explain.trim() : '';
        li.append(
          node('span', 'q-fill-mark', part.ok ? '✓' : '✗'),
          node('span', 'q-fill-label', label),
          node('span', 'q-fill-ans', `标准答案：${ans}${slotExplain ? `（${slotExplain}）` : ''}`)
        );
        list.append(li);
      });
      body.append(list);
      if (explain) body.append(renderMarkdown(explain));
    } else {
      body.append(renderMarkdown(explain || fallback));
    }

    box.append(body);
    return box;
  }

  function buildReference(entry) {
    const question = entry.question;
    const answer = typeof question.answer === 'string' ? question.answer : '';
    const rubric = Array.isArray(question.rubric) ? question.rubric : [];
    if (!answer && rubric.length === 0) return null;

    const practice = state.mode === 'practice';
    const open = state.refOpen[entry.qid] === true;

    const box = node('section', 'q-ref');

    const head = node('div', 'q-ref-head');
    head.append(node('p', 'q-ref-label', '参考答案与评分点'));

    if (open) {
      const hide = node('button', 'link q-ref-toggle', '收起');
      hide.type = 'button';
      hide.addEventListener('click', () => {
        state.refOpen[entry.qid] = false;
        refreshTail(entry);
      });
      head.append(hide);
    } else if (practice) {
      const show = node('button', 'btn btn--secondary btn--compact q-ref-toggle', '查看参考答案与评分点');
      show.type = 'button';
      show.addEventListener('click', () => {
        state.refOpen[entry.qid] = true;
        refreshTail(entry);
      });
      head.append(show);
    } else if (state.refConfirm !== entry.qid) {
      const show = node('button', 'link q-ref-toggle', '看参考答案');
      show.type = 'button';
      show.addEventListener('click', () => {
        state.refConfirm = entry.qid;
        refreshTail(entry);
      });
      head.append(show);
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
      && (entry.type === 'multi' || entry.type === 'fill' || entry.type === 'codefill')
      && isAnswered(entry)
      && !state.verdicts[entry.qid]
      && !options.check) {
      const check = node('button', 'btn btn--secondary', '判定本题');
      check.type = 'button';
      check.addEventListener('click', () => {
        refreshTail(entry, { check: true });
        paintSheet();
      });
      out.push(check);
      return out;
    }

    if (state.mode === 'practice'
      && OBJECTIVE.has(entry.type)
      && !options.skipVerdict
      && isAnswered(entry)) {
      const verdict = computeVerdict(entry);
      state.verdicts[entry.qid] = verdict;
      const ok = verdict.detail.correct;

      const line = node('div', ok ? 'q-verdict is-ok' : 'q-verdict is-bad');
      line.append(node('p', 'q-verdict-text', ok ? '回答正确' : '回答不正确'));
      line.append(node('span', 'q-verdict-score', `${formatPoints(verdict.earned)} / ${formatPoints(verdict.max)}`));
      out.push(line);

      const explain = buildExplain(entry);
      if (explain) out.push(explain);

      return out;
    }

    if (entry.type === 'short' || entry.type === 'codewrite') {
      const reference = buildReference(entry);
      if (reference) out.push(reference);
    }

    return out;
  }

  function paintBlankMarks(entry) {
    if (entry.type !== 'fill' && entry.type !== 'codefill') return;
    const verdict = state.mode === 'practice' ? state.verdicts[entry.qid] : null;
    const parts = verdict && verdict.detail && Array.isArray(verdict.detail.parts) ? verdict.detail.parts : null;
    const map = new Map(parts ? parts.map((p) => [String(p.key), Boolean(p.ok)]) : []);
    const selector = entry.type === 'fill' ? '.blank' : '.slot';
    for (const wrap of el.querySelectorAll(selector)) {
      const input = wrap.querySelector('input');
      const key = entry.type === 'fill' ? `b${input && input.dataset.index}` : String(input && input.dataset.mark);
      wrap.classList.remove('is-ok', 'is-bad');
      if (parts && map.has(key)) {
        wrap.classList.add(map.get(key) ? 'is-ok' : 'is-bad');
      }
    }
  }

  function refreshTail(entry, options) {
    const tail = el.querySelector('.q-tail');
    if (!tail) return;
    tail.replaceChildren(...tailNodes(entry, options || {}));
    paintOptionMarks(entry);
    paintBlankMarks(entry);
  }

  /* ---- 渲染：题头 / 导航 / 整题 ---- */

  function buildHead(entry) {
    const head = node('div', 'q-head');
    head.tabIndex = -1;
    head.setAttribute('aria-label', '第 ' + (entry.index + 1) + ' 题，共 ' + state.order.length + ' 题');
    const line = node('p', 'q-line');
    line.append(node('span', 'q-index', '第 ' + (entry.index + 1) + ' 题'));
    line.append(node('span', 'q-total', formatPoints(entry.points) + ' 分'));
    head.append(line);
    const flagged = state.attempt.flags.includes(entry.qid);
    const flag = node('button', flagged ? 'q-flag is-on' : 'q-flag', flagged ? '已标记' : '标记本题');
    flag.type = 'button';
    flag.setAttribute('aria-pressed', String(flagged));
    flag.addEventListener('click', () => toggleFlag(entry.qid));
    head.append(flag);
    return head;
  }

  function nextUnanswered(index) {
    for (let offset = 1; offset < state.order.length; offset += 1) {
      const entry = state.order[(index + offset) % state.order.length];
      if (!isAnswered(entry)) return entry.index;
    }
    return null;
  }

  function buildProgress() {
    const context = node('header', 'exam-context');
    const title = node('div', 'exam-context-title');
    title.append(node('p', 'eyebrow', state.mode === 'exam' ? '考试作答' : '自由练习'));
    title.append(node('p', 'exam-cart-title', state.cart?.title || '当前卡带'));
    const quick = node('button', 'btn btn--secondary btn--compact exam-pause-quick', '暂离');
    quick.type = 'button';
    quick.addEventListener('click', () => pause());
    const top = node('div', 'exam-context-top');
    top.append(title, quick);
    const row = node('div', 'exam-progress-label');
    row.append(node('span', null, '作答进度'));
    const value = node('span', 'exam-progress-value', countAnswered() + ' / ' + state.order.length);
    row.append(value);
    const bar = document.createElement('progress');
    bar.className = 'exam-progress';
    bar.max = Math.max(1, state.order.length);
    bar.value = countAnswered();
    bar.setAttribute('aria-label', '已作答题数');
    const notice = node('div', 'exam-save-notice');
    notice.hidden = true;
    notice.setAttribute('role', 'alert');
    notice.append(node('span', null, ''));
    const retry = node('button', 'link', '重试保存');
    retry.type = 'button';
    retry.addEventListener('click', retrySave);
    notice.append(retry);
    context.append(top, row, bar, notice);
    return context;
  }

  function buildNav(entry) {
    const nav = node('div', 'q-nav');
    const prev = node('button', 'btn btn--secondary', '上一题');
    prev.type = 'button';
    prev.disabled = entry.index === 0;
    prev.addEventListener('click', () => go(entry.index - 1));
    const skip = node('button', 'link q-skip', '下一未答');
    skip.type = 'button';
    skip.disabled = nextUnanswered(entry.index) == null;
    skip.addEventListener('click', () => {
      const next = nextUnanswered(entry.index);
      if (next != null) go(next);
    });
    const last = entry.index === state.order.length - 1;
    const next = node('button', 'btn btn--primary', last ? '检查并交卷' : '下一题');
    next.type = 'button';
    next.addEventListener('click', () => {
      if (last) requestSubmit();
      else go(entry.index + 1);
    });
    nav.append(prev, skip, next);
    return nav;
  }

  function buildQuestion(entry) {
    const box = node('div', 'exam-q');
    box.append(buildProgress(), buildHead(entry), buildStem(entry), buildBody(entry));
    const tail = node('div', 'q-tail');
    tail.append(...tailNodes(entry));
    box.append(tail, buildNav(entry));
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
    el.querySelector('.q-head')?.focus({ preventScroll: true });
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
      const row = node('button', section.id === currentSection ? 'sec-row is-current' : 'sec-row');
      row.type = 'button';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(section.id === currentSection));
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

  function mountSheetFilters() {
    if (!shell.answerGrid || sheetFilters) return;
    sheetFilters = node('div', 'sheet-filters');
    sheetFilters.setAttribute('role', 'group');
    sheetFilters.setAttribute('aria-label', '筛选题号');
    for (const [key, label] of [['all', '全部'], ['unanswered', '未答'], ['flagged', '标记']]) {
      const button = node('button', 'sheet-filter', label);
      button.type = 'button';
      button.dataset.filter = key;
      button.addEventListener('click', () => {
        state.sheetFilter = key;
        paintSheet();
      });
      sheetFilters.append(button);
    }
    shell.answerGrid.before(sheetFilters);
  }

  function paintSheet() {
    const total = state.order.length;
    const answered = countAnswered();
    if (shell.answerCount) shell.answerCount.textContent = answered + ' / ' + total;
    if (shell.drawer) shell.drawer.textContent = '答题卡 ' + answered + '/' + total;
    if (shell.recentLabel) shell.recentLabel.textContent = '未答';
    if (shell.recent) {
      shell.recent.textContent = (total - answered) + ' 题';
      shell.recent.classList.toggle('is-empty', total === answered);
    }
    const progress = el.querySelector('.exam-progress');
    const value = el.querySelector('.exam-progress-value');
    if (progress) progress.value = answered;
    if (value) value.textContent = answered + ' / ' + total;
    const skip = el.querySelector('.q-skip');
    const current = currentEntry();
    if (skip && current) skip.disabled = nextUnanswered(current.index) == null;
    if (sheetFilters) {
      for (const button of sheetFilters.querySelectorAll('button')) {
        button.setAttribute('aria-pressed', String(button.dataset.filter === state.sheetFilter));
      }
    }
    if (!shell.answerGrid) return;
    const cells = [];
    for (const entry of state.order) {
      const flagged = state.attempt?.flags.includes(entry.qid);
      if (state.sheetFilter === 'unanswered' && isAnswered(entry)) continue;
      if (state.sheetFilter === 'flagged' && !flagged) continue;
      const cell = node('button', 'answer-cell', String(entry.index + 1));
      cell.type = 'button';
      cell.dataset.qid = entry.qid;
      const labels = ['第 ' + (entry.index + 1) + ' 题'];
      if (isAnswered(entry)) { cell.classList.add('is-answered'); labels.push('已答'); }
      if (entry.qid === state.attempt?.cursor) { cell.classList.add('is-current'); labels.push('当前'); }
      if (flagged) { cell.classList.add('is-flagged'); labels.push('已标记'); }
      cell.setAttribute('aria-label', labels.join('，'));
      const verdict = state.verdicts[entry.qid];
      if (state.mode === 'practice' && verdict) cell.classList.add(verdict.detail.correct ? 'is-correct' : 'is-wrong');
      cell.addEventListener('click', () => { go(entry.index); setDrawer(false); });
      cells.push(cell);
    }
    if (!cells.length) cells.push(node('p', 'sheet-filter-empty', state.sheetFilter === 'flagged' ? '还没有标记题目' : '没有未答题目'));
    shell.answerGrid.replaceChildren(...cells);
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

    const elapsed = Math.max(0, Date.now() - Number(state.attempt.startedAt || Date.now())
      - (Number(state.attempt.pausedMs) || 0));
    shell.clock.textContent = formatClock(elapsed);
    shell.clock.classList.add('is-practice');
    shell.clock.classList.remove('is-alert', 'is-dim');
  }

  async function retrySave() {
    if (state.saveConflict) {
      location.reload();
      return;
    }
    const saved = await save();
    if (saved && state.autoFailed) {
      state.autoFailed = false;
      autoSubmit();
    }
  }

  function updateStatus() {
    if (!state.attempt) return;
    const notice = el.querySelector('.exam-save-notice');
    if (notice) {
      notice.hidden = !state.saveError;
      const message = notice.querySelector('span');
      const retry = notice.querySelector('button');
      if (message && message.textContent !== state.saveError) message.textContent = state.saveError;
      if (retry) retry.textContent = state.saveConflict ? '重新打开' : '重试保存';
    }
    if (!shell.status) return;
    const total = state.order.length;
    const answered = countAnswered();
    const modeLabel = state.mode === 'exam' ? '考试' : '练习';
    const seconds = state.lastSavedAt ? Math.floor((Date.now() - state.lastSavedAt) / 1000) : null;
    const saved = state.saveError || (seconds == null ? '自动保存已开' : '已保存 · ' + seconds + ' 秒前');
    shell.status.replaceChildren(
      node('span', 'st-mode', modeLabel + ' · 已答 ' + answered + '/' + total + ' · '),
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
    if (pauseButton) pauseButton.hidden = state.confirmOpen;
    if (redoButton) redoButton.hidden = state.confirmOpen;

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
    leaveController?.abort();
    el.inert = true;
    if (pauseButton) pauseButton.disabled = true;
    if (redoButton) redoButton.disabled = true;
    if (shell.submit) shell.submit.disabled = true;

    state.confirmOpen = false;
    paintSubmit();
    stopTicker();

    window.clearTimeout(state.saveTimer);
    const saved = await save({ status: 'submitted', submittedAt: Date.now() });
    if (!saved) {
      state.autoFailed = auto;
      state.finished = false;
      el.inert = false;
      if (pauseButton) pauseButton.disabled = false;
      if (shell.submit) shell.submit.disabled = false;
      if (state.alive) startTicker();
      return;
    }

    if (!state.alive) return;
    if (auto) toast('时间到，已自动交卷', 3200);
    location.hash = `#/result/${state.attempt.id}`;
  }

  async function pause(target = '#/shelf') {
    if (!state.attempt || state.attempt.status !== 'active' || state.finished) return false;
    const now = Date.now();
    if (state.mode === 'exam' && state.attempt.deadline && state.attempt.deadline <= now) {
      submit(true);
      return false;
    }
    state.finished = true;
    el.inert = true;
    if (pauseButton) pauseButton.disabled = true;
    if (redoButton) redoButton.disabled = true;
    if (shell.submit) shell.submit.disabled = true;
    stopTicker();
    const saved = await save({ status: 'paused', pausedAt: now });
    if (!saved) {
      state.finished = false;
      el.inert = false;
      if (pauseButton) pauseButton.disabled = false;
      if (shell.submit) shell.submit.disabled = false;
      if (state.alive) startTicker();
      return false;
    }
    if (state.alive) {
      toast('进度已保存，稍后可从卡槽继续');
      location.hash = target;
    }
    return true;
  }

  function onLeaveExam(event) {
    if (!state.alive || !state.attempt || state.finished || state.attempt.status !== 'active') return;
    event.preventDefault();
    if (state.leavePrompt) return;
    state.leavePrompt = true;
    leaveController = new AbortController();
    confirmAction({
      signal: leaveController.signal,
      title: '暂离本次作答？',
      message: '保存当前进度后可以从卡槽继续。暂离期间考试计时会暂停。',
      confirmText: '保存并离开',
      cancelText: '继续作答',
    }).then(async (accepted) => {
      state.leavePrompt = false;
      leaveController = null;
      if (!accepted || !state.alive) {
        window.dispatchEvent(new Event('overload:navigation-cancelled'));
        return;
      }
      const saved = await pause(event.detail.target);
      if (!saved) window.dispatchEvent(new Event('overload:navigation-cancelled'));
    });
  }

  async function redo() {
    if (!state.attempt || state.attempt.status !== 'active' || state.finished) return;
    const label = state.mode === 'practice' ? '练习' : '考试';
    const ok = await confirmAction({
      title: `重做本卷`,
      message: `确定清空当前${label}进度并重新开始吗？本轮已作答内容不会保留，选择题选项顺序会重新随机。`,
      confirmLabel: '确认重做',
    });
    if (!ok || !state.alive || state.finished) return;

    window.clearTimeout(state.saveTimer);
    state.saveTimer = 0;
    stopTicker();

    const oldId = state.attempt.id;
    let freshCart;
    try {
      const record = await db.get('cartridges', state.cartId);
      if (!record || !record.data) {
        toast('找不到原卡带，无法重做');
        startTicker();
        return;
      }
      freshCart = record.data;
      if (oldId) await db.delete('attempts', oldId);
    } catch (err) {
      console.error('[exam] 重做清理旧作答失败', err);
      toast('重做失败，请检查本机存储');
      startTicker();
      return;
    }

    if (!state.alive) return;

    state.cart = freshCart;
    buildIndex(state.cart);
    const candidate = createAttempt();
    try {
      await db.put('attempts', candidate);
    } catch (err) {
      console.error('[exam] 重做写入新作答失败', err);
      toast('创建新作答失败，请检查本机存储');
      return;
    }
    if (!state.alive) return;

    state.attempt = reconcile(candidate);
    if (candidate.cartSnapshot) {
      state.cart = candidate.cartSnapshot;
      buildIndex(state.cart);
      state.attempt = reconcile(candidate);
    }
    state.verdicts = {};
    state.refOpen = {};
    state.refConfirm = null;
    state.confirmOpen = false;
    state.sheetFilter = 'all';
    state.saveError = '';
    state.saveConflict = false;
    state.persistedLocal = snapshot();
    state.lastSavedAt = Date.now();

    paintRail();
    paintMain();
    paintSheet();
    paintSubmit();
    startTicker();
    toast('已清空旧进度，重新开始本卷');
  }

  function autoSubmit() {
    if (state.finished || state.autoFailed) return;
    submit(true);
  }

  /* ---- 键盘 ---- */

  function pickLetter(key) {
    if (/^[1-6]$/.test(key)) return LETTERS[Number(key) - 1];
    if (/^[a-f]$/i.test(key)) return key.toUpperCase();
    return null;
  }

  function onKeydown(event) {
    if (!state.alive || state.finished || !state.attempt || state.attempt.status !== 'active') return;

    const target = event.target;
    const tag = target && target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (target && target.isContentEditable) return;
    if (target?.closest('dialog')) return;
    if (target?.closest('button, a') && (event.key === 'Enter' || event.key === ' ')) return;

    const entry = currentEntry();
    if (!entry) return;

    const shortcuts = getShortcuts();
    const action = matchAction(event, shortcuts);

    if (action === 'submit') {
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

    if (action === 'prev') {
      event.preventDefault();
      go(entry.index - 1);
      return;
    }

    if (action === 'next') {
      event.preventDefault();
      go(entry.index + 1);
      return;
    }

    if (action === 'flag') {
      event.preventDefault();
      toggleFlag(entry.qid);
      return;
    }

    if (action === 'confirmNext') {
      event.preventDefault();
      if (entry.index === state.order.length - 1) requestSubmit();
      else go(entry.index + 1);
      return;
    }

    if (action && action.startsWith('opt')) {
      const idx = Number(action.slice(3)) - 1;
      if (entry.type === 'judge' && (idx === 0 || idx === 1)) {
        event.preventDefault();
        pickJudge(entry, idx === 0);
        return;
      }
      const options = Array.isArray(entry.question.options) ? entry.question.options : [];
      if (idx >= 0 && idx < options.length) {
        const letter = LETTERS[idx];
        event.preventDefault();
        if (entry.type === 'single' || entry.type === 'multi') pickOption(entry, letter);
        return;
      }
    }

    if (event.altKey || event.ctrlKey || event.metaKey) return;

    const key = event.key;

    if (key === 'j' || key === 'J') {
      event.preventDefault();
      go(entry.index + 1);
      return;
    }

    if (key === 'k' || key === 'K') {
      event.preventDefault();
      go(entry.index - 1);
      return;
    }

    const letter = pickLetter(key);
    if (!letter) return;

    const options = Array.isArray(entry.question.options) ? entry.question.options : [];
    if (options.length === 0) return;

    const at = LETTERS.indexOf(letter);
    if (at < 0 || at >= options.length) return;

    event.preventDefault();
    if (entry.type === 'single' || entry.type === 'multi') pickOption(entry, letter);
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
    if (document.visibilityState === 'hidden' && !state.finished) flushSave();
  }

  function onPageHide() {
    if (!state.finished) flushSave();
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

    if (state.order.length === 0) {
      el.replaceChildren(node('p', 'empty-label', '这张卡带没有题目，请返回卡槽。'));
      return;
    }
    let opened;
    try {
      opened = await openAttempt(createAttempt());
    } catch (err) {
      console.error('[exam] 打开作答失败', err);
      el.replaceChildren(node('p', 'empty-label', '无法打开作答记录，请检查本机存储后刷新。'));
      return;
    }
    if (!state.alive) return;

    state.attempt = reconcile(opened.record);
    if (opened.record.cartSnapshot) {
      state.cart = opened.record.cartSnapshot;
      buildIndex(state.cart);
      state.attempt = reconcile(opened.record);
    }
    state.persistedLocal = snapshot();
    state.lastSavedAt = Date.now();
    if (!state.alive) return;

    if (state.attempt.status !== 'active') {
      location.hash = `#/result/${state.attempt.id}`;
      return;
    }

    applyJump();

    document.body.classList.add('exam-mode');
    if (shell.answerGrid) shell.answerGrid.removeAttribute('aria-hidden');
    mountSheetFilters();
    if (shell.hint) shell.hint.textContent = buildExamHint();

    if (shell.submit) {
      shell.submit.className = 'btn btn--primary btn--block';
      shell.submit.disabled = false;
      shell.submit.removeAttribute('aria-disabled');
      shell.submit.removeAttribute('title');
      shell.submit.textContent = '交卷';
      shell.submit.addEventListener('click', requestSubmit);
      pauseButton = node('button', 'btn btn--secondary btn--block', '暂离并保存');
      pauseButton.type = 'button';
      pauseButton.addEventListener('click', () => pause());
      redoButton = node('button', 'btn btn--secondary btn--block', '重做本卷');
      redoButton.type = 'button';
      redoButton.addEventListener('click', () => redo());
      shell.submit.after(pauseButton, redoButton);
    }

      paintRail();
    paintMain();
    paintSheet();
    paintSubmit();
    startTicker();

    if (opened.restored) toast('已恢复上次进度');
  }

  /* ---- 接线 ---- */

  window.addEventListener('overload:leave-exam', onLeaveExam);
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
    leaveController?.abort();
    stopTicker();
    window.clearTimeout(state.saveTimer);
    if (!state.finished) flushSave();

    window.removeEventListener('overload:leave-exam', onLeaveExam);
    document.removeEventListener('keydown', onKeydown);
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', onPageHide);
    if (shell.railList) shell.railList.removeEventListener('click', onRailClick);
    if (shell.drawer) shell.drawer.removeEventListener('click', onDrawerClick);

    if (sheetFilters) { sheetFilters.remove(); sheetFilters = null; }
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
    if (pauseButton) {
      pauseButton.remove();
      pauseButton = null;
    }
    if (redoButton) {
      redoButton.remove();
      redoButton = null;
    }
    el.inert = false;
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
