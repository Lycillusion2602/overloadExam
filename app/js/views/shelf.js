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
import { confirmAction } from '../dialog.js';
import {
  CartInstallError,
  installCart,
  isCartTooLarge,
  listCarts,
  loadBuiltin,
  removeCart,
  validateCart,
} from '../cart.js';
import { countQuestions } from '../cart-rules.mjs';
import { gradeAttempt } from '../grade.js';
import {
  createFolder,
  deleteFolder,
  folderPath,
  listFolderOptions,
  loadFolderState,
  moveCartToFolder,
  renameFolder,
  subtreeIds,
  syncFoldersWithCarts,
  toggleFolderCollapsed,
} from '../folders.js';
import { buildRandomMixCart, groupCartsBySubject } from '../random-mix.js';

const SELECTED_KEY = 'overload.selectedCartId';
const DRAG_CART_MIME = 'application/x-overload-cart';
const HINT = '选择卡带 · ↑↓ 切换 · 可拖拽卡带进文件夹或拖入 JSON 文件';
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
  const raw = record && (record.submittedAt || record.finishedAt || record.at || record.updatedAt || record.startedAt);
  const value = typeof raw === 'number' ? raw : Date.parse(raw);
  return Number.isFinite(value) ? value : 0;
}

function attemptsOf(attempts, cartId) {
  if (!Array.isArray(attempts) || !cartId) return [];
  return attempts.filter((record) => record && record.cartId === cartId);
}

function latestAttempt(attempts, cartId) {
  const mine = attemptsOf(attempts, cartId).filter((record) => record.status === 'submitted');
  if (mine.length === 0) return null;
  const sorted = mine.slice().sort((a, b) => stampOf(a) - stampOf(b));
  return sorted[sorted.length - 1];
}

function scoreOf(record, cart) {
  if (!record || !cart) return null;
  const grade = gradeAttempt(record.cartSnapshot || cart, record);
  return grade.subjective.pending ? null : grade.earned;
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
  row.title = `${title}（可拖拽至左侧文件夹归类）`;
  row.draggable = true;
  row.addEventListener('dragstart', (event) => {
    if (!event.dataTransfer) return;
    event.dataTransfer.setData(DRAG_CART_MIME, record.id);
    event.dataTransfer.effectAllowed = 'move';
    row.classList.add('is-dragging');
  });
  row.addEventListener('dragend', () => {
    row.classList.remove('is-dragging');
  });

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

function buildWorkspaceIntro(onOpenRandomMix, hasCarts) {
  const header = node('header', 'workspace-intro');
  const copy = node('div', 'workspace-intro-copy');
  copy.append(node('h1', 'workspace-title', '学习工作台'));
  copy.append(node('p', 'workspace-description', '选择卡带进入考试或练习，或按科目从多张卡带中随机抽题。'));
  header.append(copy);

  if (hasCarts && typeof onOpenRandomMix === 'function') {
    const btn = node('button', 'btn btn--secondary btn--compact workspace-mix-btn');
    btn.type = 'button';
    btn.innerHTML = `<svg class="nav-ico" viewBox="0 0 18 18" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2.5 5.5h3.2l6.6 7h3.2M13 4l2.5 1.5L13 7M13 11l2.5 1.5L13 14M2.5 12.5h3.2l2.1-2.2M10.2 7.7l2.1-2.2h3.2"/></svg><span>科目随机抽题</span>`;
    btn.addEventListener('click', onOpenRandomMix);
    header.append(btn);
  }
  return header;
}

function cardIllustration() {
  const ns = 'http://www.w3.org/2000/svg';
  function shape(tag, attributes) {
    const element = document.createElementNS(ns, tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
  }
  const art = shape('svg', {
    class: 'cart-art', viewBox: '0 0 116 84', 'aria-hidden': 'true', focusable: 'false',
  });
  art.append(
    // 卡带外壳
    shape('rect', { x: '4', y: '6', width: '108', height: '72', rx: '8', fill: 'var(--surface-2)', stroke: 'currentColor', 'stroke-width': '2.2' }),
    // 顶部标签贴纸
    shape('rect', { x: '13', y: '14', width: '90', height: '42', rx: '4', fill: 'var(--surface)', stroke: 'currentColor', 'stroke-width': '1.8' }),
    // 标签橙色色带
    shape('rect', { x: '14', y: '15', width: '88', height: '10', rx: '2', fill: 'var(--accent)' }),
    // 磁带观察窗
    shape('rect', { x: '27', y: '31', width: '62', height: '19', rx: '9.5', fill: 'var(--bg)', stroke: 'currentColor', 'stroke-width': '1.8' }),
    // 左右卷带孔
    shape('circle', { cx: '41', cy: '40.5', r: '5.5', fill: 'var(--surface)', stroke: 'currentColor', 'stroke-width': '1.8' }),
    shape('circle', { cx: '75', cy: '40.5', r: '5.5', fill: 'var(--surface)', stroke: 'currentColor', 'stroke-width': '1.8' }),
    // 中间磁带桥
    shape('line', { x1: '47', y1: '40.5', x2: '69', y2: '40.5', stroke: 'currentColor', 'stroke-width': '2', 'stroke-dasharray': '3 2' }),
    // 底部梯形卡口
    shape('path', { d: 'M24 78 L30 63 H86 L92 78 Z', fill: 'var(--bg)', stroke: 'currentColor', 'stroke-width': '1.8' }),
    // 四个螺丝孔
    shape('circle', { cx: '11', cy: '12', r: '1.5', fill: 'currentColor' }),
    shape('circle', { cx: '105', cy: '12', r: '1.5', fill: 'currentColor' }),
    shape('circle', { cx: '11', cy: '72', r: '1.5', fill: 'currentColor' }),
    shape('circle', { cx: '105', cy: '72', r: '1.5', fill: 'currentColor' }),
  );
  return art;
}

function buildHead(record, folderState, onMoveFolder) {
  const head = node('section', 'cart-head');
  const content = node('div', 'cart-head-main');
  const assignedId = folderState.assignments[record.id] || null;
  const crumbs = folderPath(folderState, assignedId).map((f) => f.name);
  const kickerText = crumbs.length ? `卡带 · ${crumbs.join(' / ')}` : '当前卡带 · 未归类';
  content.append(node('p', 'cart-kicker', kickerText));
  content.append(node('h2', 'cart-title', cartTitle(record)));
  const duration = cartDuration(record);
  const meta = [cartSubject(record) || '未分类', countQuestions(record.data) + ' 题',
    Number.isFinite(duration) ? duration + ' 分钟' : '不限时'].join('  ·  ');
  content.append(node('p', 'cart-meta', meta));
  const note = record.data && record.data.note;
  if (typeof note === 'string' && note.trim() !== '') content.append(node('p', 'cart-note', note));

  const moveRow = node('div', 'cart-folder-bar');
  moveRow.title = '把当前卡带归类到指定文件夹，方便在左侧按科目或章节整理';
  const moveLabel = node('label', 'cart-folder-label', '归属文件夹');
  const selectEl = document.createElement('select');
  selectEl.className = 'cart-folder-select';
  selectEl.setAttribute('aria-label', '移动到文件夹');

  const rootOpt = document.createElement('option');
  rootOpt.value = '';
  rootOpt.textContent = '根目录（未归类）';
  selectEl.append(rootOpt);

  for (const opt of listFolderOptions(folderState)) {
    const o = document.createElement('option');
    o.value = opt.id;
    const prefix = opt.depth > 0 ? `${'　'.repeat(opt.depth)}└─ ` : '';
    o.textContent = `${prefix}${opt.name}`;
    selectEl.append(o);
  }
  selectEl.value = assignedId || '';
  selectEl.addEventListener('change', () => onMoveFolder(record.id, selectEl.value || null));
  moveRow.append(moveLabel, selectEl);
  content.append(moveRow);

  head.append(content, cardIllustration());
  return head;
}

function buildReadings(record, state) {
  const questions = countQuestions(record.data);
  const duration = cartDuration(record);
  const total = firstNumber([record.data && record.data.totalScore, record.meta && record.meta.totalScore]);
  const last = scoreOf(latestAttempt(state.attempts, record.id), record.data);
  const band = node('section', 'readings');
  band.setAttribute('aria-label', '卡带数据');
  band.append(reading('题目', String(questions), questions === 0));
  band.append(reading('分钟', Number.isFinite(duration) ? String(duration) : '—', !Number.isFinite(duration)));
  band.append(reading('满分', Number.isFinite(total) ? String(total) : '—', !Number.isFinite(total)));
  band.append(reading('上次得分', last != null ? String(last) : '—', last == null));
  return band;
}

function buildActions(record, onExam, onPractice, onStudy, onRedo, onRemove, activeModes) {
  const panel = node('section', 'shelf-actions');
  panel.append(node('h2', 'shelf-section-title', '选择作答方式'));
  const modes = node('div', 'mode-cards');
  function modeCard(label, description, buttonText, handler, primary, redoHandler) {
    const card = node('div', 'mode-card');
    const copy = node('div', 'mode-copy');
    copy.append(node('h3', 'mode-title', label));
    copy.append(node('p', 'mode-description', description));
    card.append(copy);
    const btnGroup = node('div', 'mode-card-btns');
    const button = node('button', primary ? 'btn btn--primary' : 'btn btn--secondary', buttonText);
    button.type = 'button';
    button.addEventListener('click', handler);
    btnGroup.append(button);
    if (redoHandler) {
      const redoBtn = node('button', 'btn btn--secondary mode-redo-btn', '重做');
      redoBtn.type = 'button';
      redoBtn.title = `清空未完成的${label}进度，重新开始`;
      redoBtn.addEventListener('click', redoHandler);
      btnGroup.append(redoBtn);
    }
    card.append(btnGroup);
    return card;
  }
  if (!String(record.id).startsWith('drill-')) {
    const hasExam = activeModes.has('exam');
    modes.append(modeCard(
      '考试',
      '按卷面时限作答，交卷后查看成绩与错题复盘。',
      hasExam ? '继续考试' : '开始考试',
      onExam,
      true,
      hasExam ? () => onRedo('exam') : null
    ));
  }
  const hasPractice = activeModes.has('practice');
  modes.append(modeCard(
    '练习',
    '逐题作答，无论对错均即时查看解析。',
    hasPractice ? '继续练习' : '开始练习',
    onPractice,
    false,
    hasPractice ? () => onRedo('practice') : null
  ));
  modes.append(modeCard(
    '背题速览',
    '直出题干、标准答案与解析，支持一键遮罩自测。',
    '进入速览',
    onStudy,
    false,
    null
  ));
  panel.append(modes);
  const remove = node('button', 'link cart-remove', '移除卡带');
  remove.type = 'button';
  remove.addEventListener('click', onRemove);
  panel.append(remove);
  return panel;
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
  document.body.classList.add('shelf-mode');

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
  const sheet = document.getElementById('sheet');
  const drawerTextBefore = drawerButton?.textContent;
  if (drawerButton) drawerButton.textContent = '卡带概览';
  const overview = node('section', 'shelf-overview');
  if (sheet) sheet.append(overview);
  const railTools = node('div', 'rail-tools');
  const search = node('input', 'rail-search');
  search.type = 'search';
  search.placeholder = '搜索卡带或科目';
  search.setAttribute('aria-label', '搜索卡带名称或科目');
  const newFolderBtn = node('button', 'rail-new-folder', '+ 文件夹');
  newFolderBtn.type = 'button';
  newFolderBtn.title = '新建顶层文件夹';
  const folderEditor = node('form', 'rail-folder-editor');
  folderEditor.hidden = true;
  const folderInput = document.createElement('input');
  folderInput.type = 'text';
  folderInput.className = 'rail-folder-input';
  folderInput.placeholder = '输入文件夹名称…';
  const folderOk = node('button', 'rail-folder-ok', '确定');
  folderOk.type = 'submit';
  const folderCancel = node('button', 'rail-folder-cancel', '取消');
  folderCancel.type = 'button';
  folderEditor.append(folderInput, folderOk, folderCancel);
  railTools.append(search, newFolderBtn, folderEditor);
  if (railList) railList.before(railTools);

  const state = {
    list: [],
    selectedId: null,
    attempts: [],
    wrong: [],
    error: null,   // { fileName, errors[] }
    confirm: null, // { fileName, cart }
    removing: null,
    query: '',
    folders: loadFolderState(),
    folderAction: null, // { kind: 'create' | 'rename', parentId?: string|null, folderId?: string }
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

  /* ---- 文件夹操作 ---- */

  function openFolderEditor(action, initialValue = '') {
    state.folderAction = action;
    folderEditor.hidden = false;
    folderInput.value = initialValue;
    folderInput.placeholder = action.kind === 'rename'
      ? '输入新文件夹名…'
      : (action.parentId ? '输入子文件夹名称…' : '输入顶层文件夹名称…');
    folderInput.focus();
    folderInput.select();
  }

  function closeFolderEditor() {
    state.folderAction = null;
    folderEditor.hidden = true;
    folderInput.value = '';
  }

  newFolderBtn.addEventListener('click', () => openFolderEditor({ kind: 'create', parentId: null }));
  folderCancel.addEventListener('click', closeFolderEditor);
  folderInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeFolderEditor();
    }
  });
  folderEditor.addEventListener('submit', (event) => {
    event.preventDefault();
    const name = folderInput.value.trim();
    if (!name || !state.folderAction) return;
    if (state.folderAction.kind === 'create') {
      createFolder(state.folders, name, state.folderAction.parentId || null);
      toast(`已创建文件夹「${name}」`);
    } else if (state.folderAction.kind === 'rename') {
      renameFolder(state.folders, state.folderAction.folderId, name);
      toast(`已重命名为「${name}」`);
    }
    closeFolderEditor();
    paintRail();
    paintMain();
  });

  function folderSvg(open) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 18 18');
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.7');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', open
      ? 'M2.5 5.5a1.5 1.5 0 0 1 1.5-1.5h3.2l1.6 1.8H14a1.5 1.5 0 0 1 1.5 1.5v1.2H4.2L2.5 14V5.5Zm0 8.5 1.7-5.5h11.3l-1.5 5.5H2.5Z'
      : 'M2.5 5.5A1.5 1.5 0 0 1 4 4h3.2l1.6 1.8H14a1.5 1.5 0 0 1 1.5 1.5v6.2A1.5 1.5 0 0 1 14 15H4a1.5 1.5 0 0 1-1.5-1.5v-8Z');
    svg.append(path);
    return svg;
  }

  /* ---- rail ---- */

  function paintRail() {
    if (!rail || !railList) return;

    const empty = state.list.length === 0;
    railTools.hidden = empty;
    rail.classList.toggle('is-empty', empty);
    if (railHead) railHead.textContent = `卡带目录 · ${state.list.length}`;

    if (empty) {
      railList.replaceChildren();
      railList.removeAttribute('aria-activedescendant');
      return;
    }

    const query = state.query.toLocaleLowerCase();
    const indexed = state.list.map((record, index) => ({ record, index }));

    // 搜索时直接平铺匹配结果
    if (query) {
      const rows = indexed.filter(({ record }) =>
        `${cartTitle(record)} ${cartSubject(record)}`.toLocaleLowerCase().includes(query));
      railList.replaceChildren(...rows.map(({ record, index }) => buildRow(record, index, state.selectedId)));
      if (!rows.length) railList.append(node('p', 'rail-no-match', '没有匹配的卡带'));
      if (rows.some(({ record }) => record.id === state.selectedId)) {
        railList.setAttribute('aria-activedescendant', `cart-opt-${activeIndex()}`);
      } else railList.removeAttribute('aria-activedescendant');
      return;
    }

    const frag = document.createDocumentFragment();
    const assigned = state.folders.assignments || {};

    function countInFolder(folderId) {
      const ids = subtreeIds(state.folders, folderId);
      let n = 0;
      for (const { record } of indexed) {
        if (ids.has(assigned[record.id])) n += 1;
      }
      return n;
    }

    function renderBranch(parentId, depth) {
      const childFolders = state.folders.folders.filter((f) => (f.parentId || null) === parentId);
      const container = depth === 0 ? frag : node('div', 'folder-children');

      for (const folder of childFolders) {
        const group = node('div', 'folder-node');
        const head = node('div', 'folder-head');
        const toggleBtn = node('button', 'folder-toggle');
        toggleBtn.type = 'button';
        toggleBtn.setAttribute('aria-expanded', String(!folder.collapsed));
        toggleBtn.append(
          node('span', 'folder-caret', folder.collapsed ? '▸' : '▾'),
          folderSvg(!folder.collapsed),
          node('span', 'folder-name', folder.name),
          node('span', 'folder-count', String(countInFolder(folder.id)))
        );
        toggleBtn.addEventListener('click', () => {
          toggleFolderCollapsed(state.folders, folder.id);
          paintRail();
        });

        const ops = node('span', 'folder-ops');
        const addSub = node('button', 'folder-op', '+');
        addSub.type = 'button';
        addSub.title = '在此新建子文件夹';
        addSub.addEventListener('click', (e) => {
          e.stopPropagation();
          openFolderEditor({ kind: 'create', parentId: folder.id });
        });

        const ren = node('button', 'folder-op', '✎');
        ren.type = 'button';
        ren.title = '重命名文件夹';
        ren.addEventListener('click', (e) => {
          e.stopPropagation();
          openFolderEditor({ kind: 'rename', folderId: folder.id }, folder.name);
        });

        const del = node('button', 'folder-op is-del', '×');
        del.type = 'button';
        del.title = '删除文件夹（卡带会安全上移）';
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          deleteFolder(state.folders, folder.id);
          toast(`已删除文件夹「${folder.name}」，卡带已移至上级`);
          paintRail();
          paintMain();
        });

        ops.append(addSub, ren, del);
        head.append(toggleBtn, ops);

        // 支持把左侧卡带直接拖拽进该文件夹
        head.addEventListener('dragover', (event) => {
          if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes(DRAG_CART_MIME)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'move';
          head.classList.add('is-drop-target');
        });
        head.addEventListener('dragleave', () => head.classList.remove('is-drop-target'));
        head.addEventListener('drop', (event) => {
          head.classList.remove('is-drop-target');
          const cartId = event.dataTransfer && event.dataTransfer.getData(DRAG_CART_MIME);
          if (!cartId) return;
          event.preventDefault();
          moveCartToFolder(state.folders, cartId, folder.id);
          toast(`已移入「${folder.name}」`);
          paintRail();
          paintMain();
        });

        group.append(head);

        if (!folder.collapsed) {
          const childrenBox = renderBranch(folder.id, depth + 1);
          const directCarts = indexed.filter(({ record }) => assigned[record.id] === folder.id);
          for (const { record, index } of directCarts) {
            childrenBox.append(buildRow(record, index, state.selectedId));
          }
          if (childrenBox.childNodes.length === 0) {
            childrenBox.append(node('p', 'folder-empty', '空文件夹'));
          }
          group.append(childrenBox);
        }

        container.append(group);
      }
      return container;
    }

    renderBranch(null, 0);

    const unassigned = indexed.filter(({ record }) => !assigned[record.id]);
    if (unassigned.length > 0) {
      if (state.folders.folders.length > 0) {
        frag.append(node('p', 'folder-root-label', `未归类 · ${unassigned.length}`));
      }
      for (const { record, index } of unassigned) {
        frag.append(buildRow(record, index, state.selectedId));
      }
    }

    railList.replaceChildren(frag);
    if (railList.querySelector(`#cart-opt-${activeIndex()}`)) {
      railList.setAttribute('aria-activedescendant', `cart-opt-${activeIndex()}`);
    } else railList.removeAttribute('aria-activedescendant');
  }

  /** 只同步选中态，不重建 DOM */
  function syncSelection() {
    if (!railList) return;
    const at = activeIndex();
    for (const row of railList.querySelectorAll('.rail-row')) {
      row.setAttribute('aria-selected', String(row.dataset.cartId === state.selectedId));
    }
    if (railList.querySelector(`#cart-opt-${at}`)) {
      railList.setAttribute('aria-activedescendant', `cart-opt-${at}`);
    } else railList.removeAttribute('aria-activedescendant');
  }

  function openRandomMixDialog() {
    const groups = groupCartsBySubject(state.list);
    const subjects = [...groups.keys()];
    if (subjects.length === 0) {
      toast('还没有可抽题的卡带，请先导入卡带。');
      return;
    }

    const currentRecord = state.list[activeIndex()];
    const currentSubject = currentRecord ? cartSubject(currentRecord) : '';
    let selectedSubject = subjects.includes(currentSubject) ? currentSubject : subjects[0];
    let perCart = 5;
    let selectedMode = 'practice';
    let checkedIds = new Set((groups.get(selectedSubject) || []).map((c) => c.record.id));
    let countsById = new Map();

    function seedCountsForSubject(batchCount) {
      countsById = new Map();
      for (const item of groups.get(selectedSubject) || []) {
        countsById.set(item.record.id, Math.min(batchCount, item.total));
      }
    }
    seedCountsForSubject(perCart);

    const dialog = document.createElement('dialog');
    dialog.className = 'action-dialog mix-dialog';

    const title = node('h2', null, '同科目随机抽题');
    const desc = node('p', null, '可先一键批量设置，再在下方为每张卡带单独微调抽取题数，组合成一套综合随机卷。');

    const form = node('div', 'mix-form');

    // 1. 选择科目
    const subjRow = node('div', 'mix-field');
    subjRow.append(node('label', 'mix-label', '选择科目'));
    const subjSelect = document.createElement('select');
    subjSelect.className = 'cart-folder-select mix-select';
    for (const s of subjects) {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = `${s}（${groups.get(s).length} 张卡带）`;
      subjSelect.append(opt);
    }
    subjSelect.value = selectedSubject;
    subjRow.append(subjSelect);

    // 2. 批量快速设置每张卡带抽题数
    const countRow = node('div', 'mix-field');
    countRow.append(node('label', 'mix-label', '批量统一设置（下方可逐张单独改）'));
    const countWrap = node('div', 'mix-count-row');
    const presets = [3, 5, 10, 15];
    const presetBtns = [];
    const customInput = document.createElement('input');
    customInput.type = 'number';
    customInput.min = '1';
    customInput.max = '200';
    customInput.value = String(perCart);
    customInput.className = 'mix-num-input';
    customInput.setAttribute('aria-label', '批量设置每张卡带抽取题数');

    function applyBatchCount(n) {
      perCart = Math.max(1, Math.min(200, Math.floor(Number(n) || 1)));
      seedCountsForSubject(perCart);
      syncCountUI();
    }

    function syncCountUI() {
      customInput.value = String(perCart);
      for (const b of presetBtns) {
        b.setAttribute('aria-pressed', String(Number(b.dataset.n) === perCart));
      }
      paintCartList();
    }

    for (const n of presets) {
      const b = node('button', 'sheet-filter', `全部 ${n} 题`);
      b.type = 'button';
      b.dataset.n = String(n);
      b.addEventListener('click', () => applyBatchCount(n));
      presetBtns.push(b);
      countWrap.append(b);
    }
    customInput.addEventListener('input', () => {
      const raw = Math.floor(Number(customInput.value));
      if (!Number.isFinite(raw) || raw < 1) return;
      perCart = Math.min(200, raw);
      seedCountsForSubject(perCart);
      for (const b of presetBtns) {
        b.setAttribute('aria-pressed', String(Number(b.dataset.n) === perCart));
      }
      paintCartList();
    });
    countWrap.append(customInput);
    countRow.append(countWrap);

    // 3. 勾选参与抽题的卡带（每张可单独设定抽题数）
    const listField = node('div', 'mix-field');
    const listHead = node('div', 'mix-list-head');
    listHead.append(node('span', 'mix-label', '参与抽题的卡带与题数'));
    const toggleAllBtn = node('button', 'link', '全选 / 反选');
    toggleAllBtn.type = 'button';
    listHead.append(toggleAllBtn);
    const cartChecks = node('div', 'mix-cart-list');
    const summaryText = node('p', 'mix-summary');
    listField.append(listHead, cartChecks, summaryText);

    // 4. 作答模式
    const modeRow = node('div', 'mix-field');
    modeRow.append(node('span', 'mix-label', '作答方式'));
    const modeBtns = node('div', 'mix-mode-row');
    const btnPractice = node('button', 'sheet-filter', '自由练习（逐题出解析）');
    btnPractice.type = 'button';
    const btnExam = node('button', 'sheet-filter', '模拟考试（倒计时交卷）');
    btnExam.type = 'button';

    function syncModeUI() {
      btnPractice.setAttribute('aria-pressed', String(selectedMode === 'practice'));
      btnExam.setAttribute('aria-pressed', String(selectedMode === 'exam'));
    }
    btnPractice.addEventListener('click', () => { selectedMode = 'practice'; syncModeUI(); });
    btnExam.addEventListener('click', () => { selectedMode = 'exam'; syncModeUI(); });
    modeBtns.append(btnPractice, btnExam);
    modeRow.append(modeBtns);

    // 底部按钮
    const actions = node('div', 'dialog-actions');
    const cancelBtn = node('button', 'btn btn--secondary', '取消');
    cancelBtn.type = 'button';
    const startBtn = node('button', 'btn btn--primary', '开始随机刷题');
    startBtn.type = 'button';
    actions.append(cancelBtn, startBtn);

    function updateSummary() {
      const items = groups.get(selectedSubject) || [];
      let totalPicked = 0;
      let pickedCarts = 0;
      for (const item of items) {
        if (!checkedIds.has(item.record.id)) continue;
        const c = Math.max(0, Math.min(item.total, Math.floor(Number(countsById.get(item.record.id)) || 0)));
        if (c > 0) {
          totalPicked += c;
          pickedCarts += 1;
        }
      }
      summaryText.textContent = pickedCarts > 0
        ? `将从 ${pickedCarts} 张卡带中共随机抽取 ${totalPicked} 题`
        : '请至少勾选 1 张卡带且抽取题数大于 0';
      startBtn.disabled = totalPicked === 0;
    }

    function paintCartList() {
      const items = groups.get(selectedSubject) || [];
      cartChecks.replaceChildren();

      for (const item of items) {
        const id = item.record.id;
        const checked = checkedIds.has(id);
        const currentCount = countsById.has(id)
          ? Math.max(1, Math.min(item.total, countsById.get(id)))
          : Math.min(perCart, item.total);
        countsById.set(id, currentCount);

        const row = node('div', checked ? 'mix-cart-item is-checked' : 'mix-cart-item');
        const left = node('label', 'mix-cart-left');
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = checked;
        left.append(box, node('span', 'mix-cart-name', item.title));

        const countBox = node('div', 'mix-cart-count-box');
        const numInput = document.createElement('input');
        numInput.type = 'number';
        numInput.className = 'mix-cart-input';
        numInput.min = '1';
        numInput.max = String(item.total);
        numInput.value = String(currentCount);
        numInput.disabled = !checked;
        numInput.setAttribute('aria-label', `${item.title} 抽取题数`);

        box.addEventListener('change', () => {
          if (box.checked) checkedIds.add(id);
          else checkedIds.delete(id);
          row.classList.toggle('is-checked', box.checked);
          numInput.disabled = !box.checked;
          updateSummary();
        });

        numInput.addEventListener('input', () => {
          const raw = Math.floor(Number(numInput.value));
          if (!Number.isFinite(raw) || raw < 0) {
            countsById.set(id, 0);
          } else {
            const clamped = Math.min(item.total, raw);
            countsById.set(id, clamped);
            if (raw > item.total) numInput.value = String(clamped);
          }
          updateSummary();
        });

        numInput.addEventListener('blur', () => {
          const val = Math.max(1, Math.min(item.total, Math.floor(Number(numInput.value) || 1)));
          countsById.set(id, val);
          numInput.value = String(val);
          updateSummary();
        });

        countBox.append(
          node('span', 'mix-cart-meta', '抽'),
          numInput,
          node('span', 'mix-cart-meta', `/ ${item.total} 题`)
        );

        row.append(left, countBox);
        cartChecks.append(row);
      }

      updateSummary();
    }

    subjSelect.addEventListener('change', () => {
      selectedSubject = subjSelect.value;
      checkedIds = new Set((groups.get(selectedSubject) || []).map((c) => c.record.id));
      seedCountsForSubject(perCart);
      paintCartList();
    });

    toggleAllBtn.addEventListener('click', () => {
      const items = groups.get(selectedSubject) || [];
      if (checkedIds.size === items.length) checkedIds.clear();
      else checkedIds = new Set(items.map((c) => c.record.id));
      paintCartList();
    });

    cancelBtn.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove());

    startBtn.addEventListener('click', async () => {
      const items = (groups.get(selectedSubject) || []).filter((c) => checkedIds.has(c.record.id));
      const perCartCounts = Object.fromEntries(countsById);
      const built = buildRandomMixCart({
        subject: selectedSubject,
        records: items.map((c) => c.record),
        perCart,
        perCartCounts,
        shuffleOrder: true,
      });
      if (!built) {
        toast('没有抽到题目，请检查所选卡带。');
        return;
      }

      startBtn.disabled = true;
      const record = {
        id: built.id,
        meta: {
          title: built.cart.title,
          subject: built.cart.subject,
          questions: built.count,
          totalScore: built.totalScore,
          duration: built.cart.duration,
        },
        data: built.cart,
        source: 'mix:subject',
        installedAt: new Date().toISOString(),
      };

      try {
        await db.put('cartridges', record);
      } catch (err) {
        console.error('[shelf] 写入随机卡带失败', err);
        startBtn.disabled = false;
        toast('生成随机卷失败，请检查本机存储');
        return;
      }

      dialog.close();
      location.hash = selectedMode === 'practice'
        ? `#/exam/${encodeURIComponent(built.id)}?mode=practice`
        : `#/exam/${encodeURIComponent(built.id)}`;
    });

    form.append(subjRow, countRow, listField, modeRow);
    dialog.append(title, desc, form, actions);
    document.body.append(dialog);
    syncCountUI();
    syncModeUI();
    dialog.showModal();
  }

  /* ---- main ---- */

  function paintMain() {
    const blocks = [buildWorkspaceIntro(openRandomMixDialog, state.list.length > 0)];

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

    if (state.removing) {
      const record = state.removing;
      const bar = node('div', 'confirm notice');
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', '确认移除卡带');
      bar.append(node('p', 'confirm-text', `移除「${cartTitle(record)}」？本机成绩和错题记录会保留。`));
      const yes = node('button', 'btn btn--secondary btn--compact', '确认移除');
      yes.type = 'button';
      yes.addEventListener('click', async () => {
        yes.disabled = true;
        try {
          await removeCart(record.id);
          state.removing = null;
          await refresh();
          toast('已从卡槽移除卡带');
        } catch (err) {
          console.error('[shelf] 移除失败', err);
          yes.disabled = false;
          toast('移除失败，请检查本机存储');
        }
      });
      const cancel = node('button', 'link', '取消');
      cancel.type = 'button';
      cancel.addEventListener('click', () => { state.removing = null; paintMain(); });
      bar.append(yes, cancel);
      blocks.push(bar);
    }

    if (state.list.length === 0) {
      inner.classList.add('is-empty');
      blocks.push(node('p', 'empty-label', '上机三步'), buildSteps());
    } else {
      inner.classList.remove('is-empty');
      const record = state.list[activeIndex()];
      blocks.push(
        buildHead(record, state.folders, (cartId, folderId) => {
          moveCartToFolder(state.folders, cartId, folderId);
          toast(folderId ? '已移动至目标文件夹' : '已移至根目录');
          paintRail();
          paintMain();
        }),
        buildReadings(record, state),
        buildActions(
          record,
          () => goExam(record, 'exam'),
          () => goExam(record, 'practice'),
          () => {
            writeSelection(record.id);
            location.hash = `#/study/${encodeURIComponent(record.id)}`;
          },
          (mode) => redoExam(record, mode),
          () => { state.removing = record; state.confirm = null; paintMain(); },
          new Set(attemptsOf(state.attempts, record.id)
            .filter((item) => item.status === 'active' || item.status === 'paused')
            .map((item) => item.mode))
        )
      );
    }

    inner.replaceChildren(...blocks);
  }

  /* ---- sheet ---- */

  function paintSheet() {
    const record = state.list[activeIndex()] || null;
    const blocks = [node('h2', 'sheet-title', '卡带概览')];
    if (!record) {
      blocks.push(node('p', 'shelf-overview-note', '插入卡带后，可在这里查看卷面结构和作答记录。'));
      overview.replaceChildren(...blocks);
      return;
    }
    blocks.push(node('p', 'sheet-label', '卷面结构'));
    const sections = node('ul', 'shelf-section-list');
    for (const section of record.data?.sections || []) {
      const row = node('li', 'shelf-section-row');
      row.append(node('span', null, section.title || '未命名大题'));
      row.append(node('span', 'shelf-section-count', (Array.isArray(section.questions) ? section.questions.length : 0) + ' 题'));
      sections.append(row);
    }
    blocks.push(sections, node('div', 'sheet-rule'), node('p', 'sheet-label', '最近作答'));
    const recent = attemptsOf(state.attempts, record.id)
      .filter((item) => item.status === 'submitted')
      .sort((a, b) => stampOf(b) - stampOf(a)).slice(0, 4);
    if (!recent.length) blocks.push(node('p', 'shelf-overview-note', '还没有交卷记录。'));
    for (const item of recent) {
      const score = scoreOf(item, record.data);
      const link = node('button', 'history-row');
      link.type = 'button';
      link.append(node('span', 'history-score', score == null ? '待自评' : score + ' 分'));
      link.append(node('span', 'history-meta', (item.mode === 'practice' ? '练习' : '考试') + ' · ' + shortDate(item)));
      link.addEventListener('click', () => { location.hash = '#/result/' + encodeURIComponent(item.id); });
      blocks.push(link);
    }
    const active = attemptsOf(state.attempts, record.id)
      .filter((item) => item.status === 'active' || item.status === 'paused')
      .sort((a, b) => stampOf(b) - stampOf(a));
    if (active.length) {
      blocks.push(node('div', 'sheet-rule'), node('p', 'sheet-label', '未完成作答'));
      for (const item of active) {
        const link = node('button', 'history-row');
        link.type = 'button';
        link.append(node('span', 'history-score', item.mode === 'practice' ? '继续练习' : '继续考试'));
        link.append(node('span', 'history-meta', shortDate(item)));
        link.addEventListener('click', () => goExam(record, item.mode));
        blocks.push(link);
      }
    }
    overview.replaceChildren(...blocks);
  }

  /* ---- 选中 ---- */

  function select(id) {
    if (!id || !state.list.some((record) => record && record.id === id)) return;
    state.selectedId = id;
    state.removing = null;
    state.confirm = null;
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
      ? `#/exam/${encodeURIComponent(record.id)}?mode=practice`
      : `#/exam/${encodeURIComponent(record.id)}`;
  }

  /** 清空该模式下未完成的进度并重新开始 */
  async function redoExam(record, mode) {
    if (!record || !record.id) return;
    const label = mode === 'practice' ? '练习' : '考试';
    const ok = await confirmAction({
      title: `重做${label}`,
      message: `确定清空「${cartTitle(record)}」未完成的${label}进度并重新开始吗？选项顺序将重新随机。`,
      confirmLabel: '确认重做',
    });
    if (!ok || !alive) return;
    const stale = attemptsOf(state.attempts, record.id)
      .filter((item) => item.mode === mode && (item.status === 'active' || item.status === 'paused'));
    try {
      for (const item of stale) {
        if (item.id) await db.del('attempts', item.id);
      }
    } catch (err) {
      console.error('[shelf] 清理未完成作答失败', err);
      toast('清理旧进度失败，请检查本机存储');
      return;
    }
    if (!alive) return;
    goExam(record, mode);
  }

  function onKeydown(event) {
    if (!alive || state.list.length === 0) return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target?.closest('button, a, dialog')) return;

    const tag = event.target && event.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (event.target && event.target.isContentEditable) return;

    const rows = [...(railList?.querySelectorAll('.rail-row') || [])];
    if (!rows.length) return;
    const at = rows.findIndex((row) => row.dataset.cartId === state.selectedId);
    let next = Math.max(0, at);

    if (event.key === 'ArrowDown') next = Math.min(rows.length - 1, at + 1);
    else if (event.key === 'ArrowUp') next = Math.max(0, at - 1);
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = rows.length - 1;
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

    select(rows[next].dataset.cartId);

    const row = rows[next];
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
      raw = JSON.parse(text.replace(/^\uFEFF/, ''));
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
    search.value = '';
    state.query = '';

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

  function onImport(event) {
    ingest(event.detail);
  }

  function onCartInstalled(event) {
    if (!alive) return;
    search.value = '';
    state.query = '';
    refresh(event.detail || null);
  }

  // 把卡带拖到左侧顶部的「卡带目录」标题上可移回根目录（未归类）
  function onRailHeadDragOver(event) {
    if (!event.dataTransfer || !Array.from(event.dataTransfer.types || []).includes(DRAG_CART_MIME)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    railHead?.classList.add('is-drop-target');
  }
  function onRailHeadDragLeave() {
    railHead?.classList.remove('is-drop-target');
  }
  function onRailHeadDrop(event) {
    railHead?.classList.remove('is-drop-target');
    const cartId = event.dataTransfer && event.dataTransfer.getData(DRAG_CART_MIME);
    if (!cartId) return;
    event.preventDefault();
    moveCartToFolder(state.folders, cartId, null);
    toast('已移回根目录（未归类）');
    paintRail();
    paintMain();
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
      // 未完成的重练 / 随机抽题可从卡槽继续；完成后临时卡带不占卡槽。
      .filter((record) => {
        if (!record) return false;
        const id = String(record.id || '');
        const isTemp = id.startsWith('drill-') || id.startsWith('mix-');
        if (!isTemp) return true;
        return Array.isArray(attemptList) && attemptList.some((item) => item.cartId === record.id
          && (item.status === 'active' || item.status === 'paused'));
      });
    state.wrong = Array.isArray(wrongList) ? wrongList : [];
    state.attempts = Array.isArray(attemptList) ? attemptList : [];
    syncFoldersWithCarts(state.folders, state.list, cartSubject);

    const stored = selectId || readSelection();
    state.selectedId = resolveSelection(state.list, stored);
    if (state.selectedId) writeSelection(state.selectedId);
    else writeSelection(null);

    paintRail();
    paintMain();
    paintSheet();
  }

  document.addEventListener('keydown', onKeydown);
  search.addEventListener('input', () => {
    state.query = search.value.trim();
    paintRail();
  });
  if (railList) {
    railList.removeEventListener('click', onOrphanRailClick);
    railList.addEventListener('click', onRailClick);
  }
  if (drawerButton) drawerButton.addEventListener('click', onDrawerClick);

  window.addEventListener('dragenter', onDragEnter);
  window.addEventListener('dragover', onDragOver);
  window.addEventListener('dragleave', onDragLeave);
  window.addEventListener('drop', onDrop);

  window.addEventListener('overload:import', onImport);
  window.addEventListener('overload:cart-installed', onCartInstalled);
  if (railHead) {
    railHead.addEventListener('dragover', onRailHeadDragOver);
    railHead.addEventListener('dragleave', onRailHeadDragLeave);
    railHead.addEventListener('drop', onRailHeadDrop);
  }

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
    if (drawerButton) { drawerButton.removeEventListener('click', onDrawerClick); drawerButton.textContent = drawerTextBefore || '答题卡 0/0'; }
    window.removeEventListener('dragenter', onDragEnter);
    window.removeEventListener('dragover', onDragOver);
    window.removeEventListener('dragleave', onDragLeave);
    window.removeEventListener('drop', onDrop);
    window.removeEventListener('overload:import', onImport);
    window.removeEventListener('overload:cart-installed', onCartInstalled);
    if (railHead) {
      railHead.classList.remove('is-drop-target');
      railHead.removeEventListener('dragover', onRailHeadDragOver);
      railHead.removeEventListener('dragleave', onRailHeadDragLeave);
      railHead.removeEventListener('drop', onRailHeadDrop);
    }
    showVeil(false);
    window.clearTimeout(toastTimer);
    if (toastEl) toastEl.hidden = true;
    setDrawer(false);
    railTools.remove();
    overview.remove();
    document.body.classList.remove('shelf-mode');
  };
}

export default shelfView;
