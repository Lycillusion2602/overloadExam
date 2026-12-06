// ============================================================================
// main.js —— 机壳通电：hash 路由 + 顶栏状态 + 全局句柄
// 路由：#/shelf（默认）  #/exam/:cartId  #/result/:attemptId  #/wrong  #/settings
// 视图签名：export function xxxView(el, params) → 可返回清理函数
// ============================================================================

import { db } from './db.js';
import { shelfView } from './views/shelf.js';
import { examView } from './views/exam.js';
import { resultView } from './views/result.js';
import { wrongView } from './views/wrong.js';
import { settingsView } from './views/settings.js';

const VERSION = '0.1.0-M0';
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
  '/result': resultView,
  '/wrong': wrongView,
  '/settings': settingsView,
};

/** 路由名 → 该段参数名 */
const PARAM_KEYS = {
  '/exam': ['cartId'],
  '/result': ['attemptId'],
};

const NAV_LABELS = {
  '/shelf': '卡槽',
  '/exam': '考试',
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
    if (value) params[key] = decodeURIComponent(value);
  });

  return { name, params };
}

function syncNav(name) {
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
  const { name, params } = parseHash();

  if (!VIEWS[name]) {
    // 未知路由回卡槽；用 replace 免得历史里堆垃圾
    location.replace('#' + DEFAULT_ROUTE);
    return;
  }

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

  syncNav(name);
  document.title = `${NAV_LABELS[name] || 'OVERLOAD'} · OVERLOAD`;

  window.scrollTo(0, 0);
  screen.focus({ preventScroll: true });
}

function wireImport() {
  if (!importButton || !importInput) return;

  importButton.addEventListener('click', () => importInput.click());

  importInput.addEventListener('change', () => {
    const file = importInput.files && importInput.files[0];
    importInput.value = '';
    if (!file) return;
    // 导入器属于后续模块，本模块只确认按钮链路是通的
    toast(`「${file.name}」—— 导入器还未接通。`);
  });
}

async function boot() {
  window.addEventListener('hashchange', render);

  wireImport();

  // 唯一的全局句柄，后续模块调试用
  window.__overload = {
    version: VERSION,
    routes: Object.keys(VIEWS),
  };

  if (hintEl) hintEl.textContent = '点导航切换 · 插卡开始';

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
  }
}

boot().catch((err) => {
  console.error('[boot] 启动失败', err);
  setStatus('启动失败');
});
