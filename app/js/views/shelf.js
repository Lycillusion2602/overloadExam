// ============================================================================
// views/shelf.js —— 卡槽（v4.1 米白工作台 · M1 接真实卡带）
//   左 rail  = 卡带索引（两号字 + 序号，不画拟物）
//   中 main  = 当前选中卡带的卷头 / 读数条 / 操作行（0 卡带换成上机三步）
//   右 sheet = 答题卡 · 计时 · 交卷 · 最近一次（手机上变底部抽屉）
//
// M1 起这个视图还负责插卡：顶栏「插卡」、整页拖放、校验失败的错误面板、
// 同 id 覆盖前的内联确认条。卡带一律当外部数据：只用 textContent，不拼 HTML。
// 选中项存 sessionStorage['overload.selectedCartId']，刷新不丢，无有效值取第一张。
// 不进卷、不判分，那是 M2/M3。
// ============================================================================

import { db } from '../db.js';
import {
  CartInstallError,
  installCart,
  isCartTooLarge,
  listCarts,
  loadBuiltin,
  validateCart,
} from '../cart.js';
import { countQuestions } from '../cart-rules.mjs';

const SELECTED_KEY = 'overload.selectedCartId';
const HINT = '↑↓ 切换卡带 · 1-4 选项 · Enter 下一题 · F 标记';
const MAX_ERRORS_SHOWN = 5;

/** 造元素：文本一律 textContent，卡带里有什么都不怕 */
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

const pad2 = (value) => String(value).padStart(2, '0');

function cartTitle(record) {
  const data = record.data || {};
  const meta = record.meta || {};
  return data.title || meta.title || record.id || '未命名卡带';
}

function cartSubject(record) {
  const data = record.data || {};
  const meta = record.meta || {};
  return data.subject || meta.subject || '';
}

function cartDuration(record) {
  return firstNumber([record.data && record.data.duration, record.meta && record.meta.duration]);
}

function firstNumber(list) {
  for (const raw of list) {
    const value = Number(raw);
    if (raw != null && raw !== '' && Number.isFinite(value)) return value;
  }
  return null;
}

/* --------------------------------------------------------------------------
   选中项：sessionStorage 里只存一个 id
   -------------------------------------------------------------------------- */

function readSelection() {
  try {
    return sessionStorage.getItem(SELECTED_KEY);
  } catch {
    return null;
  }
}

function writeSelection(id) {
  try {
    if (id) sessionStorage.setItem(SELECTED_KEY, id);
    else sessionStorage.removeItem(SELECTED_KEY);
  } catch {
    /* 存不进去只是"刷新后回第一张"，不值得打扰用户 */
  }
}

function resolveSelection(list, storedId) {
  if (storedId && list.some((record) => record && record.id === storedId)) return storedId;
  return list.length > 0 ? list[0].id : null;
}

/* --------------------------------------------------------------------------
   作答记录（字段结构 M2 才定，这里只认常见的几个）
   -------------------------------------------------------------------------- */

function stampOf(record) {
  const raw = record && (record.finishedAt || record.at || record.updatedAt || record.startedAt);
  const value = typeof raw === 'number' ? raw : Date.parse(raw);
  return Number.isFinite(value) ? value : 0;
}

function attemptsOf(attempts, cartId) {
  if (!Array.isArray(attempts) || !cartId) return [];
  return attempts.filter((record) => record && record.cartId === cartId);
}

function latestAttempt(attempts, cartId) {
  const mine = attemptsOf(attempts, cartId);
  if (mine.length === 0) return null;
  const sorted = mine.slice().sort((a, b) => stampOf(a) - stampOf(b));
  return sorted[sorted.length - 1];
}

function scoreOf(record) {
  if (!record) return null;
  const raw = record.score != null ? record.score : record.result && record.result.score;
  const score = Number(raw);
  return Number.isFinite(score) ? score : null;
}

function wrongCount(wrongList, cartId) {
  if (!Array.isArray(wrongList) || !cartId) return 0;
  return wrongList.filter((record) => record && record.cartId === cartId).length;
}

/** 分钟 → mm:ss；没有时长返回 null */
function clockOf(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return null;
  const total = Math.round(minutes * 60);
  return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
}

function shortDate(record) {
  const stamp = stampOf(record);
  if (!stamp) return '';
  const date = new Date(stamp);
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/* --------------------------------------------------------------------------
   rail：卡带索引条目（§5.1）
   -------------------------------------------------------------------------- */

function buildRow(record, index, selectedId) {
  const selected = record.id === selectedId;
  const row = node('div', 'rail-row');

  row.id = `cart-opt-${index}`;
  row.dataset.cartId = record.id;
  row.setAttribute('role', 'option');
  row.setAttribute('aria-selected', String(selected));

  const title = cartTitle(record);
  row.title = title;

  row.append(node('span', 'rail-num', pad2(index + 1)));

  const body = node('span', 'rail-body');
  body.append(node('span', 'rail-name', title));

  const questions = countQuestions(record.data);
  const duration = cartDuration(record);
  const metaLine = [
    cartSubject(record),
    `${questions} 题`,
    Number.isFinite(duration) ? `${duration} 分钟` : '',
  ].filter(Boolean).join(' · ');
  body.append(node('span', 'rail-meta', metaLine));

  row.append(body, node('span', 'rail-dot'));
  return row;
}

/* --------------------------------------------------------------------------
   导入反馈：错误面板 + 覆盖确认条（都不用原生 confirm / alert）
   -------------------------------------------------------------------------- */

function buildErrorPanel(info, onClose) {
  const box = node('section', 'fail notice');
  box.setAttribute('role', 'alert');

  box.append(node('p', 'fail-label', `插卡失败 · ${info.fileName}`));

  const list = node('ul', 'fail-list');
  const shown = info.errors.slice(0, MAX_ERRORS_SHOWN);
  for (const error of shown) {
    const where = error.qid || error.path || '-';
    list.append(node('li', 'fail-item', `${where} · ${error.message}`));
  }
  box.append(list);

  const hidden = info.errors.length - shown.length;
  if (hidden > 0) {
    box.append(node('p', 'fail-more', `还有 ${hidden} 条未显示（共 ${info.errors.length} 条）`));
  }

  const close = node('button', 'link fail-close', '关闭');
  close.type = 'button';
  close.addEventListener('click', onClose);
  box.append(close);

  return box;
}

function buildConfirmBar(pending, onReplace, onCancel) {
  const bar = node('div', 'confirm notice');

  bar.append(node('p', 'confirm-text', `「${pending.cart.title}」已在卡槽，覆盖它？`));

  const replace = node('button', 'btn btn--secondary btn--compact', '覆盖');
  replace.type = 'button';
  replace.addEventListener('click', onReplace);

  const cancel = node('button', 'link', '取消');
  cancel.type = 'button';
  cancel.addEventListener('click', onCancel);

  bar.append(replace, cancel);
  return bar;
}

/* --------------------------------------------------------------------------
   main：卷头 + 读数条 + 操作行
   -------------------------------------------------------------------------- */

function reading(label, value, isZero) {
  const cell = node('div', 'reading');
  const num = node('p', isZero ? 'reading-num is-zero' : 'reading-num', value);
  cell.append(num, node('p', 'reading-label', label));
  return cell;
}

function buildHead(record) {
  const head = node('div', 'cart-head');
  head.append(node('h1', 'cart-title', cartTitle(record)));

  const questions = countQuestions(record.data);
  const duration = cartDuration(record);
  const metaLine = [
    cartSubject(record),
    `${questions} 题`,
    Number.isFinite(duration) ? `${duration} 分钟` : '',
  ].filter(Boolean).join(' · ');
  head.append(node('p', 'cart-meta', metaLine));

  const note = record.data && record.data.note;
  if (typeof note === 'string' && note.trim() !== '') {
    head.append(node('p', 'cart-note', note));
  }

  return head;
}

function buildReadings(record, state) {
  const questions = countQuestions(record.data);
  const duration = cartDuration(record);
  const total = firstNumber([record.data && record.data.totalScore, record.meta && record.meta.totalScore]);
  const last = scoreOf(latestAttempt(state.attempts, record.id));

  const band = node('section', 'readings');
  band.setAttribute('aria-label', '读数');

  band.append(reading('题目', String(questions), questions === 0));
  band.append(reading('分钟', Number.isFinite(duration) ? String(duration) : '—', !Number.isFinite(duration)));
  band.append(reading('满分', Number.isFinite(total) ? String(total) : '—', !Number.isFinite(total)));
  band.append(reading('上次', last != null ? String(last) : '—', last == null));
  return band;
}

/** 只有「错题重练」还是禁用态：M4 才接通 */
function actionButton(className, label, reason) {
  const button = node('button', className, label);
  button.type = 'button';
  button.disabled = true;
  button.setAttribute('aria-disabled', 'true');
  button.title = reason;
  return button;
}

function buildActions(record, onExam, onPractice) {
  const row = node('div', 'actions');

  const exam = node('button', 'btn btn--primary', '开始考试');
  exam.type = 'button';
  exam.addEventListener('click', onExam);

  const practice = node('button', 'btn btn--secondary', '练习');
  practice.type = 'button';
  practice.addEventListener('click', onPractice);

  row.append(exam, practice);

  // 第三个只能是文字链，不许出现第二个实底按钮
  row.append(actionButton('link', '错题重练', '待 M4 接通'));

  return row;
}

/* 0 卡带：上机三步 */

function code(text) {
  return node('code', null, text);
}

function step(num, title, parts) {
  const row = node('div', 'step');
  row.append(node('p', 'step-num', num));
  row.append(node('p', 'step-title', title));

  const desc = node('p', 'step-desc');
  for (const part of parts) {
    desc.append(typeof part === 'string' ? document.createTextNode(part) : part);
  }
  row.append(desc);
  return row;
}

function buildSteps() {
  const box = node('section', 'steps');
  box.setAttribute('aria-label', '上机三步');

  box.append(step('01', '生成卡带', [
    '把 ',
    code('docs/prompts/生成卡带提示词.md'),
    ' 丢给 AI，得到 ',
    code('.cart.json'),
  ]));

  box.append(step('02', '插卡', [
    '点右上角「插卡」，或放进 ',
    code('cartridges/'),
    ' 后跑 ',
    code('node tools/scan.mjs'),
  ]));

  box.append(step('03', '开始', [
    '选中卡带 → 考试（倒计时）或练习（边做边判）',
  ]));

  return box;
}

function buildFailure(err) {
  const box = node('section', 'fail');
  box.append(node('p', 'fail-label', '存储读取失败'));
  const detail = err && err.name
    ? `${err.name}：${err.message}`
    : '读不到本机卡带库，请检查浏览器是否禁用了 IndexedDB。';
  box.append(node('p', 'pending-text', detail));
  return box;
}

/* --------------------------------------------------------------------------
   视图
   -------------------------------------------------------------------------- */

export function shelfView(el) {
  let alive = true;

  const rail = document.getElementById('rail');
  const railHead = document.getElementById('rail-head');
  const railList = document.getElementById('rail-list');
  const answerGrid = document.getElementById('answer-grid');
  const answerCount = document.getElementById('answer-count');
  const sheetClock = document.getElementById('sheet-clock');
  const sheetRecent = document.getElementById('sheet-recent');
  const drawerButton = document.getElementById('drawer-btn');
  const hintEl = document.getElementById('hint');
  const veil = document.getElementById('drop-veil');
  const toastEl = document.getElementById('toast');

  const state = {
    list: [],
    selectedId: null,
    attempts: [],
    wrong: [],
    error: null,   // { fileName, errors[] }
    confirm: null, // { fileName, cart }
  };

  const inner = node('div', 'main-inner');
  el.replaceChildren(inner);
  inner.replaceChildren(node('p', 'empty-label', '读取卡带…'));

  const activeIndex = () => {
    const at = state.list.findIndex((record) => record && record.id === state.selectedId);
    return at < 0 ? 0 : at;
  };

  /* ---- 提示条 ---- */

  let toastTimer = 0;
  function toast(message, duration = 2600) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, duration);
  }

  /* ---- rail ---- */

  function paintRail() {
    if (!rail || !railList) return;

    const empty = state.list.length === 0;
    rail.classList.toggle('is-empty', empty);
    if (railHead) railHead.textContent = `卡带 · ${state.list.length}`;

    if (empty) {
      railList.replaceChildren();
      railList.removeAttribute('aria-activedescendant');
      return;
    }

    railList.replaceChildren(
      ...state.list.map((record, index) => buildRow(record, index, state.selectedId))
    );
    railList.setAttribute('aria-activedescendant', `cart-opt-${activeIndex()}`);
  }

  /** 只同步选中态，不重建 DOM */
  function syncSelection() {
    if (!railList) return;
    const at = activeIndex();
    for (const [index, row] of [...railList.querySelectorAll('.rail-row')].entries()) {
      row.setAttribute('aria-selected', String(index === at));
    }
    if (state.list.length > 0) {
      railList.setAttribute('aria-activedescendant', `cart-opt-${at}`);
    }
  }

  /* ---- main ---- */

  function paintMain() {
    const blocks = [];

    if (state.error) {
      blocks.push(buildErrorPanel(state.error, () => {
        state.error = null;
        paintMain();
      }));
    }

    if (state.confirm) {
      const pending = state.confirm;
      blocks.push(buildConfirmBar(
        pending,
        () => commit(pending.cart, pending.fileName),
        () => {
          state.confirm = null;
          paintMain();
        }
      ));
    }

    if (state.list.length === 0) {
      inner.classList.add('is-empty');
      blocks.push(node('p', 'empty-label', '上机三步'), buildSteps());
    } else {
      inner.classList.remove('is-empty');
      const record = state.list[activeIndex()];
      blocks.push(
        buildHead(record),
        buildReadings(record, state),
        buildActions(
          record,
          () => goExam(record, 'exam'),
          () => goExam(record, 'practice')
        )
      );
    }

    inner.replaceChildren(...blocks);
  }

  /* ---- sheet ---- */

  function paintSheet() {
    const record = state.list[activeIndex()] || null;
    const questions = record ? countQuestions(record.data) : 0;

    if (answerCount) answerCount.textContent = `0 / ${questions}`;
    if (drawerButton) drawerButton.textContent = `答题卡 0/${questions}`;

    if (answerGrid) {
      const cells = [];
      for (let i = 1; i <= questions; i += 1) {
        cells.push(node('span', 'answer-cell', String(i)));
      }
      answerGrid.replaceChildren(...cells);
    }

    const clock = clockOf(record ? cartDuration(record) : null);
    if (sheetClock) sheetClock.textContent = clock || '—';

    const last = record ? latestAttempt(state.attempts, record.id) : null;
    if (sheetRecent) {
      const score = scoreOf(last);
      const when = shortDate(last);
      if (last && score != null) {
        sheetRecent.classList.remove('is-empty');
        sheetRecent.textContent = when ? `${score} 分 · ${when}` : `${score} 分`;
      } else if (record) {
        const wrongs = wrongCount(state.wrong, record.id);
        sheetRecent.classList.toggle('is-empty', wrongs === 0);
        sheetRecent.textContent = wrongs > 0 ? `错题 ${wrongs} 道待重练` : '暂无记录';
      } else {
        sheetRecent.classList.add('is-empty');
        sheetRecent.textContent = '暂无记录';
      }
    }
  }

  /* ---- 选中 ---- */

  function select(id) {
    if (!id || !state.list.some((record) => record && record.id === id)) return;
    state.selectedId = id;
    writeSelection(id);
    syncSelection();
    paintMain();
    paintSheet();
  }

  /** 开始考试 / 练习：进答题页。0 卡带时不许跳，先提示插卡 */
  function goExam(record, mode) {
    if (!record || !record.id) {
      toast('先插一张卡带再开始。');
      return;
    }
    writeSelection(record.id);
    location.hash = mode === 'practice'
      ? `#/exam/${record.id}?mode=practice`
      : `#/exam/${record.id}`;
  }

  function onKeydown(event) {
    if (!alive || state.list.length === 0) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;

    const tag = event.target && event.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.target && event.target.isContentEditable) return;

    const at = activeIndex();
    let next = at;

    if (event.key === 'ArrowDown') next = Math.min(state.list.length - 1, at + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, at - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = state.list.length - 1;
    else if (event.key === 'Escape') {
      if (state.confirm || state.error) {
        state.confirm = null;
        state.error = null;
        paintMain();
        return;
      }
      setDrawer(false);
      return;
    } else return;

    event.preventDefault();
    if (next === at) return;

    select(state.list[next].id);

    const row = document.getElementById(`cart-opt-${next}`);
    if (row && typeof row.scrollIntoView === 'function') {
      row.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }

  function onRailClick(event) {
    const target = event.target;
    const row = target && typeof target.closest === 'function'
      ? target.closest('.rail-row')
      : null;
    if (!row || !railList || !railList.contains(row)) return;

    const id = row.dataset.cartId;
    if (!id || id === state.selectedId) return;
    select(id);
  }

  /** 视图卸载后 rail 还在：点条目就记下选择并回卡槽，不留死行 */
  function onOrphanRailClick(event) {
    const target = event.target;
    const row = target && typeof target.closest === 'function'
      ? target.closest('.rail-row')
      : null;
    if (!row) return;
    const id = row.dataset.cartId;
    if (!id) return;
    writeSelection(id);
    if (location.hash !== '#/shelf') location.hash = '#/shelf';
  }

  /* ---- 插卡：读文件 → 校验 → 入库 ---- */

  function showError(fileName, errors) {
    state.confirm = null;
    state.error = { fileName, errors: Array.isArray(errors) && errors.length > 0 ? errors : [{ path: '-', message: '未知错误' }] };
    paintMain();
  }

  async function ingest(file) {
    if (!alive || !file) return;

    const fileName = String(file.name || '未命名文件');

    if (isCartTooLarge(file.size)) {
      toast('卡带过大 · 上限 5MB，没有插进去。');
      return;
    }

    let text;
    try {
      text = await file.text();
    } catch (err) {
      showError(fileName, [{ path: 'file', message: `读不到文件内容：${err && err.message ? err.message : err}` }]);
      return;
    }
    if (!alive) return;

    let raw;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      showError(fileName, [{ path: 'file', message: `不是合法 JSON：${err.message}` }]);
      return;
    }

    // 校验不过绝不入库：错误面板就摆在这儿
    const checked = validateCart(raw);
    if (!checked.ok) {
      showError(fileName, checked.errors);
      return;
    }

    const cart = checked.cart;

    let existing = null;
    try {
      existing = await db.get('cartridges', cart.id);
    } catch (err) {
      console.warn('[shelf] 查重失败，按新卡带处理', err);
    }
    if (!alive) return;

    if (existing) {
      state.error = null;
      state.confirm = { fileName, cart };
      paintMain();
      return;
    }

    await commit(cart, fileName);
  }

  async function commit(cart, fileName) {
    try {
      await installCart(cart, `file:${fileName}`);
    } catch (err) {
      const errors = err instanceof CartInstallError
        ? err.errors
        : [{ path: 'cart', message: err && err.message ? err.message : String(err) }];
      showError(fileName, errors);
      return;
    }
    if (!alive) return;

    state.error = null;
    state.confirm = null;

    try {
      await refresh(cart.id);
    } catch (err) {
      console.error('[shelf] 插卡后重读失败', err);
      showError(fileName, [{ path: 'cart', message: '写进去了，但重读卡槽失败，刷新一下试试' }]);
      return;
    }
    if (!alive) return;

    toast(`已插卡 · ${cart.title} · ${countQuestions(cart)} 题`);
  }

  /* ---- 拖放：整页接文件 ---- */

  let dragDepth = 0;

  const hasFiles = (event) => {
    const dt = event.dataTransfer;
    if (!dt) return false;
    const types = dt.types;
    if (!types) return false;
    for (const type of types) {
      if (type === 'Files') return true;
    }
    return false;
  };

  function showVeil(shown) {
    if (!veil) return;
    veil.hidden = !shown;
  }

  function onDragEnter(event) {
    if (!alive || !hasFiles(event)) return;
    event.preventDefault();
    dragDepth += 1;
    showVeil(true);
  }

  function onDragOver(event) {
    if (!alive || !hasFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  }

  function onDragLeave(event) {
    if (!alive || !hasFiles(event)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) showVeil(false);
  }

  function onDrop(event) {
    if (!alive || !hasFiles(event)) return;
    event.preventDefault();
    dragDepth = 0;
    showVeil(false);

    const list = event.dataTransfer && event.dataTransfer.files;
    if (!list || list.length === 0) return;
    if (list.length > 1) toast('一次只插一张卡带，先用了第一个文件。');
    ingest(list[0]);
  }

  /* ---- 顶栏「插卡」：接管 main.js 的占位链路 ---- */

  function wireImportControls() {
    const button = document.getElementById('import-btn');
    const input = document.getElementById('import-input');
    if (!button || !input) return () => {};

    // main.js（M0）给这两个节点挂了占位监听：选完文件只弹「导入器还未接通」。
    // 本轮不许改 main.js，所以换节点——旧节点带着旧监听一起退场，新节点归这里管。
    const freshButton = button.cloneNode(true);
    const freshInput = input.cloneNode(true);
    button.replaceWith(freshButton);
    input.replaceWith(freshInput);
    freshInput.value = '';

    const onPick = () => freshInput.click();
    const onChange = () => {
      const file = freshInput.files && freshInput.files[0];
      freshInput.value = '';
      if (file) ingest(file);
    };

    freshButton.addEventListener('click', onPick);
    freshInput.addEventListener('change', onChange);

    return () => {
      freshButton.removeEventListener('click', onPick);
      freshInput.removeEventListener('change', onChange);
    };
  }

  /* ---- 手机抽屉 ---- */

  function setDrawer(open) {
    if (open) document.body.dataset.drawer = 'open';
    else delete document.body.dataset.drawer;
    if (drawerButton) drawerButton.setAttribute('aria-expanded', String(Boolean(open)));
  }

  function onDrawerClick() {
    setDrawer(document.body.dataset.drawer !== 'open');
  }

  /* ---- 读库 ---- */

  async function refresh(selectId) {
    const list = await listCarts();
    const [wrongList, attemptList] = await Promise.all([
      db.all('wrong').catch(() => []),
      db.all('attempts').catch(() => []),
    ]);
    if (!alive) return;

    state.list = (Array.isArray(list) ? list : [])
      // 重练用的临时卡带（id 以 drill- 开头）只活在答题页，不占卡槽
      .filter((record) => record && !String(record.id || '').startsWith('drill-'));
    state.wrong = Array.isArray(wrongList) ? wrongList : [];
    state.attempts = Array.isArray(attemptList) ? attemptList : [];

    const stored = selectId || readSelection();
    state.selectedId = resolveSelection(state.list, stored);
    if (state.selectedId) writeSelection(state.selectedId);
    else writeSelection(null);

    paintRail();
    paintMain();
    paintSheet();
  }

  document.addEventListener('keydown', onKeydown);
  if (railList) {
    railList.removeEventListener('click', onOrphanRailClick);
    railList.addEventListener('click', onRailClick);
  }
  if (drawerButton) drawerButton.addEventListener('click', onDrawerClick);

  window.addEventListener('dragenter', onDragEnter);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);

  const unwireImport = wireImportControls();

  if (hintEl) hintEl.textContent = HINT;

  // 内置卡带先入库，再读目录：index.json 不存在时 loadBuiltin 自己静默返回
  loadBuiltin()
    .catch((err) => {
      console.warn('[shelf] 内置卡带装载失败', err);
    })
    .then(() => {
      if (!alive) return null;
      return refresh();
    })
    .catch((err) => {
      if (!alive) return;
      console.error('[shelf] 读取卡带失败', err);
      state.list = [];
      if (rail) rail.classList.add('is-empty');
      if (railList) railList.replaceChildren();
      if (railHead) railHead.textContent = '卡带 · 0';
      inner.classList.add('is-empty');
      inner.replaceChildren(node('p', 'empty-label', '存储读取失败'), buildFailure(err));
      paintSheet();
    });

  return () => {
    alive = false;
    document.removeEventListener('keydown', onKeydown);
    if (railList) {
      railList.removeEventListener('click', onRailClick);
      railList.addEventListener('click', onOrphanRailClick);
    }
    if (drawerButton) drawerButton.removeEventListener('click', onDrawerClick);
    window.removeEventListener('dragenter', onDragEnter);
    window.removeEventListener('dragover', onDragOver);
    window.removeEventListener('dragleave', onDragLeave);
    window.removeEventListener('drop', onDrop);
    unwireImport();
    showVeil(false);
    window.clearTimeout(toastTimer);
    if (toastEl) toastEl.hidden = true;
    setDrawer(false);
  };
}

export default shelfView;
