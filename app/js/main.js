// ============================================================================
// main.js —— 机壳通电：hash 路由 + 顶栏状态 + 全局句柄
// 路由：#/shelf（默认）  #/exam/:cartId  #/result/:attemptId  #/wrong  #/settings
// 视图签名：export function xxxView(el, params) → 可返回清理函数
// ============================================================================

import { db } from './db.js';
import { CARTRIDGE_PROMPT } from './cart-spec.js';
import { installCart, validateCart } from './cart.js';
import { countQuestions } from './cart-rules.mjs';
import { formatCombo, getShortcuts } from './shortcuts.js';
import { shelfView } from './views/shelf.js';
import { examView } from './views/exam.js';
import { studyView } from './views/study.js';
import { resultView } from './views/result.js';
import { wrongView } from './views/wrong.js';
import { settingsView } from './views/settings.js';

const VERSION = '1.1.0';
const DEFAULT_ROUTE = '/shelf';

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

/** 未接通的模块：渲染占位块，不弹窗、不留白（M4 起五个路由全部接通，保留给后续模块） */
function pendingView(label) {
  return function view(el) {
    const head = node('header', 'page-head');
    head.append(node('h1', 'page-title', label));
    head.append(node('p', 'page-meta', '未接通'));

    const box = node('section', 'pending');
    box.append(node('p', 'pending-text', '该模块还未接通。'));

    el.replaceChildren(head, box);
  };
}

const VIEWS = {
  '/shelf': shelfView,
  '/exam': examView,
  '/study': studyView,
  '/result': resultView,
  '/wrong': wrongView,
  '/settings': settingsView,
};

/** 路由名 → 该段参数名 */
const PARAM_KEYS = {
  '/exam': ['cartId'],
  '/study': ['cartId'],
  '/result': ['attemptId'],
};

const NAV_LABELS = {
  '/shelf': '工作台',
  '/exam': '考试',
  '/study': '背题速览',
  '/result': '成绩',
  '/wrong': '错题本',
  '/settings': '设置',
};

const screen = document.getElementById('screen');
const nav = document.getElementById('nav');
const statusEl = document.getElementById('status');
const hintEl = document.getElementById('hint');
const toastEl = document.getElementById('toast');
const importButton = document.getElementById('import-btn');
const importInput = document.getElementById('import-input');

/** @type {null | (() => void)} */
let cleanup = null;
let toastTimer = 0;
let pendingImport = null;
let lastRenderedHash = '';

function parseHash() {
  const raw = String(location.hash || '').replace(/^#/, '');
  const segments = raw.split('/').filter(Boolean);

  if (segments.length === 0) {
    return { name: DEFAULT_ROUTE, params: {} };
  }

  const name = '/' + segments[0];
  const params = {};
  const keys = PARAM_KEYS[name] || [];
  keys.forEach((key, index) => {
    const value = segments[index + 1];
    if (value) {
      try { params[key] = decodeURIComponent(value.split('?')[0]); }
      catch { params[key] = value.split('?')[0]; }
    }
  });

  return { name, params };
}

function syncNav(name) {
  if (name === '/exam' || name === '/study' || name === '/result') name = '/shelf';
  if (!nav) return;
  for (const link of nav.querySelectorAll('.nav-item')) {
    if (link.dataset.route === name) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  }
}

function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

function toast(message, duration = 2400) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, duration);
}

function render() {
  if (lastRenderedHash && lastRenderedHash !== location.hash) {
    const target = location.hash || '#/shelf';
    const leave = new CustomEvent('overload:leave-exam', { detail: { target }, cancelable: true });
    if (!window.dispatchEvent(leave)) {
      history.replaceState(null, '', lastRenderedHash);
      return;
    }
  }

  const { name, params } = parseHash();

  if (!VIEWS[name]) {
    // 未知路由回卡槽；用 replace 免得历史里堆垃圾
    location.replace('#' + DEFAULT_ROUTE);
    return;
  }

  lastRenderedHash = location.hash;
  if (typeof cleanup === 'function') {
    try {
      cleanup();
    } catch (err) {
      console.error('[route] 视图清理失败', err);
    }
  }
  cleanup = null;

  screen.replaceChildren();

  let result;
  try {
    result = VIEWS[name](screen, params);
  } catch (err) {
    console.error('[route] 视图渲染失败', name, err);
    screen.replaceChildren(node('p', 'pending-text', '这个页面渲染失败了，看控制台。'));
  }
  cleanup = typeof result === 'function' ? result : null;

  if (name === '/shelf' && pendingImport) {
    const file = pendingImport;
    pendingImport = null;
    window.dispatchEvent(new CustomEvent('overload:import', { detail: file }));
  }

  syncNav(name);
  document.title = `${NAV_LABELS[name] || 'OVERLOAD'} · OVERLOAD`;

  window.scrollTo(0, 0);
  screen.focus({ preventScroll: true });
}

function wireImport() {
  if (!importButton || !importInput) return;

  function openFile(file) {
    if (!file) return;
    if (parseHash().name === '/shelf') {
      window.dispatchEvent(new CustomEvent('overload:import', { detail: file }));
    } else {
      pendingImport = file;
      location.hash = '#/shelf';
    }
  }

  importButton.addEventListener('click', () => importInput.click());

  importInput.addEventListener('change', () => {
    const file = importInput.files && importInput.files[0];
    importInput.value = '';
    openFile(file);
  });

  for (const type of ['dragover', 'drop']) {
    window.addEventListener(type, (event) => {
      if (parseHash().name === '/shelf') return;
      if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
      event.preventDefault();
      if (type === 'drop') openFile(event.dataTransfer.files[0]);
    });
  }
}

function wireTheme() {
  const button = document.getElementById('theme-btn');
  const themeMeta = document.querySelector('meta[name="theme-color"]');

  function apply(theme) {
    document.documentElement.dataset.theme = theme;
    const isDark = theme === 'dark';
    if (button) {
      button.setAttribute('aria-pressed', String(isDark));
      button.title = isDark ? '切换为浅色模式' : '切换为深色模式';
    }
    if (themeMeta) themeMeta.setAttribute('content', isDark ? '#141519' : '#F3F1EA');
    try {
      window.overloadDesktop?.setTheme?.(theme);
    } catch { /* ignore */ }
  }

  const current = document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
  apply(current);

  if (button) {
    button.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      apply(next);
      try { localStorage.setItem('overload.theme', next); } catch { /* ignore */ }
    });
  }
}

async function boot() {
  if (window.overloadDesktop?.isDesktop || /\bElectron\//.test(navigator.userAgent)) {
    document.body.classList.add('is-desktop');
  }
  window.addEventListener('hashchange', render);

  wireTheme();
  wireImport();
  window.addEventListener('overload:navigation-cancelled', () => { pendingImport = null; });
  const guide = document.getElementById('guide-dialog');
  const guideShortcuts = guide ? guide.querySelector('.guide-shortcuts') : null;

  function paintGuideShortcuts() {
    if (!guideShortcuts) return;
    const s = getShortcuts();
    const rows = [
      ['上一题 / 下一题', `${formatCombo(s.prev)} / ${formatCombo(s.next)}`],
      ['选择选项', `${formatCombo(s.opt1)} – ${formatCombo(s.opt4)}（或 A – F）`],
      ['标记本题', formatCombo(s.flag)],
      ['确认并下一题', formatCombo(s.confirmNext)],
      ['检查并交卷', formatCombo(s.submit)],
    ];
    guideShortcuts.replaceChildren(...rows.map(([label, keys]) => {
      const wrap = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      const kbd = document.createElement('kbd');
      kbd.textContent = keys;
      dd.append(kbd);
      wrap.append(dt, dd);
      return wrap;
    }));
  }

  paintGuideShortcuts();
  window.addEventListener('overload:shortcuts-changed', paintGuideShortcuts);

  document.getElementById('guide-btn')?.addEventListener('click', () => {
    paintGuideShortcuts();
    if (guide && !guide.open) guide.showModal();
  });
  document.getElementById('guide-custom-btn')?.addEventListener('click', () => {
    if (guide && guide.open) guide.close();
    location.hash = '#/settings';
  });

  const specDialog = document.getElementById('spec-dialog');
  const specCode = document.getElementById('spec-code');
  const specCopyBtn = document.getElementById('spec-copy-btn');
  const tabPrompt = document.getElementById('spec-tab-prompt');
  const tabPaste = document.getElementById('spec-tab-paste');
  const panePrompt = document.getElementById('spec-pane-prompt');
  const panePaste = document.getElementById('spec-pane-paste');
  const pasteInput = document.getElementById('spec-paste-input');
  const pasteFeedback = document.getElementById('spec-paste-feedback');
  const pasteImportBtn = document.getElementById('spec-paste-import');
  const pasteClearBtn = document.getElementById('spec-paste-clear');
  const pasteCloseBtn = document.getElementById('spec-paste-close');

  if (specCode) specCode.textContent = CARTRIDGE_PROMPT;

  function switchSpecTab(tab) {
    const isPaste = tab === 'paste';
    if (panePrompt) panePrompt.hidden = isPaste;
    if (panePaste) panePaste.hidden = !isPaste;
    if (tabPrompt) {
      tabPrompt.setAttribute('aria-selected', String(!isPaste));
      tabPrompt.setAttribute('aria-pressed', String(!isPaste));
    }
    if (tabPaste) {
      tabPaste.setAttribute('aria-selected', String(isPaste));
      tabPaste.setAttribute('aria-pressed', String(isPaste));
    }
    if (isPaste && pasteInput) pasteInput.focus();
  }

  tabPrompt?.addEventListener('click', () => switchSpecTab('prompt'));
  tabPaste?.addEventListener('click', () => switchSpecTab('paste'));

  function stripCodeFences(raw) {
    let text = String(raw || '').trim();
    const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced && fenced[1]) text = fenced[1].trim();
    return text;
  }

  async function copyText(str) {
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(str);
        return true;
      }
    } catch { /* fallback */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = str;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  }

  async function commitPastedCart(cart) {
    try {
      const saved = await installCart(cart, 'paste:json');
      if (pasteInput) pasteInput.value = '';
      if (pasteFeedback) pasteFeedback.replaceChildren();
      if (specDialog && specDialog.open) specDialog.close();
      try { sessionStorage.setItem('overload.selectedCartId', saved.id); } catch { /* ignore */ }
      if (parseHash().name === '/shelf') {
        window.dispatchEvent(new CustomEvent('overload:cart-installed', { detail: saved.id }));
      } else {
        location.hash = '#/shelf';
      }
      toast(`已导入卡带 · ${saved.title} · ${countQuestions(saved)} 题`);
    } catch (err) {
      if (pasteFeedback) {
        pasteFeedback.replaceChildren(node('p', 'spec-err-title', `写入失败：${err && err.message ? err.message : err}`));
      }
    }
  }

  function showPasteErrors(errors) {
    if (!pasteFeedback) return;
    const box = node('div', 'spec-err-box');
    box.append(node('p', 'spec-err-title', `校验未通过（共 ${errors.length} 处）：`));
    const ul = node('ul', 'fail-list');
    const shown = errors.slice(0, 6);
    for (const err of shown) {
      const where = err.qid || err.path || 'json';
      ul.append(node('li', 'fail-item', `${where} · ${err.message}`));
    }
    box.append(ul);
    const fixBtn = node('button', 'btn btn--secondary btn--compact spec-copy-err', '复制报错发给 AI 修正');
    fixBtn.type = 'button';
    fixBtn.addEventListener('click', async () => {
      const report = [
        '刚才生成的 OVERLOAD 卡带 JSON 校验未通过，请按以下报错修正并重新只输出完整 JSON 代码块：',
        ...errors.slice(0, 12).map((e, i) => `${i + 1}. [${e.qid || e.path || 'json'}] ${e.message}`),
      ].join('\n');
      if (await copyText(report)) toast('已复制报错信息，可直接发给 AI 让它修正');
    });
    box.append(fixBtn);
    pasteFeedback.replaceChildren(box);
  }

  pasteImportBtn?.addEventListener('click', async () => {
    const cleaned = stripCodeFences(pasteInput ? pasteInput.value : '');
    if (!cleaned) {
      if (pasteFeedback) pasteFeedback.replaceChildren(node('p', 'spec-err-title', '请先粘贴 JSON 内容。'));
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch (err) {
      showPasteErrors([{ path: 'JSON语法', message: err && err.message ? err.message : '无法解析为 JSON' }]);
      return;
    }
    const checked = validateCart(parsed);
    if (!checked.ok) {
      showPasteErrors(checked.errors);
      return;
    }

    const existing = await db.get('cartridges', checked.cart.id).catch(() => null);
    if (existing) {
      const bar = node('div', 'confirm');
      bar.append(node('p', 'confirm-text', `卡槽已有同 ID 卡带「${checked.cart.title}」（${checked.cart.id}），覆盖它？`));
      const yes = node('button', 'btn btn--primary btn--compact', '确认覆盖');
      yes.type = 'button';
      yes.addEventListener('click', () => commitPastedCart(checked.cart));
      const no = node('button', 'link', '取消');
      no.type = 'button';
      no.addEventListener('click', () => pasteFeedback?.replaceChildren());
      bar.append(yes, no);
      pasteFeedback?.replaceChildren(bar);
      return;
    }

    await commitPastedCart(checked.cart);
  });

  pasteClearBtn?.addEventListener('click', () => {
    if (pasteInput) pasteInput.value = '';
    if (pasteFeedback) pasteFeedback.replaceChildren();
    pasteInput?.focus();
  });
  pasteCloseBtn?.addEventListener('click', () => specDialog?.close());

  document.getElementById('spec-btn')?.addEventListener('click', () => {
    if (specCopyBtn) specCopyBtn.textContent = '一键复制给 AI';
    if (pasteFeedback) pasteFeedback.replaceChildren();
    switchSpecTab('prompt');
    if (specDialog && !specDialog.open) specDialog.showModal();
  });

  specCopyBtn?.addEventListener('click', async () => {
    const copied = await copyText(CARTRIDGE_PROMPT);
    if (copied) {
      specCopyBtn.textContent = '已复制到剪贴板 ✓';
      toast('已复制卡带规范与 AI 提示词，拿到 JSON 后可切到标签②直接粘贴导入');
      window.setTimeout(() => {
        if (specCopyBtn) specCopyBtn.textContent = '一键复制给 AI';
      }, 2400);
    } else {
      toast('复制失败，请手动全选文本框内容复制');
    }
  });

  // 唯一的全局句柄，后续模块调试用
  window.__overload = {
    version: VERSION,
    routes: Object.keys(VIEWS),
  };

  if (hintEl) hintEl.textContent = '选择卡带开始 · 支持拖入卡带文件';

  // 先把外壳画出来：存储能不能开是后面的事，页面不许白着。
  // 用 replaceState 补默认路由，它不触发 hashchange，免得渲染两遍。
  if (!location.hash) {
    try {
      history.replaceState(null, '', '#' + DEFAULT_ROUTE);
    } catch (err) {
      // 极少数环境禁 replaceState；parseHash 空 hash 本来也会回默认路由
      console.warn('[boot] 补默认路由失败，按默认路由渲染', err);
    }
  }
  render();

  // 再异步自检存储：失败只动底栏状态与 toast，视图自己兜自己的错
  try {
    await db.all('cartridges');
    setStatus('存储就绪');
  } catch (err) {
    console.error('[boot] IndexedDB 不可用', err);
    setStatus('存储不可用');
    toast('本机存储打不开，卡带与成绩都存不下来。');
  } finally {
    document.getElementById('boot-screen')?.remove();
  }
}

boot().catch((err) => {
  console.error('[boot] 启动失败', err);
  setStatus('启动失败');
  document.getElementById('boot-message')?.replaceChildren('启动失败，请重新载入。');
  const retry = document.getElementById('boot-retry');
  if (retry) retry.hidden = false;
});
