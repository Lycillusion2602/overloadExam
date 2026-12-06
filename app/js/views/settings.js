// ============================================================================
// views/settings.js —— 设置（M5 最小版）
//
// 路由：#/settings
//
// 只做两张卡：
//   1. 安装到本机：监听 beforeinstallprompt。有事件 → 出「安装」按钮；
//      没有 → 告诉用户用 Chrome/Edge 打开、从地址栏右侧安装。
//   2. 离线：报 Service Worker 的状态（已注册 / 未注册 / 被浏览器禁用）。
//
// beforeinstallprompt 在模块加载时就开始听——它只发一次，等到设置页挂载再听
// 就晚了。事件对象存模块作用域，视图只管读。
// ============================================================================

let deferredPrompt = null;
let installed = false;

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installed = true;
  });
}

/** 造元素：文本一律 textContent */
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function isStandalone() {
  try {
    if (typeof window.matchMedia === 'function'
      && window.matchMedia('(display-mode: standalone)').matches) return true;
    return window.navigator.standalone === true;
  } catch (err) {
    return false;
  }
}

export function settingsView(el) {
  const shell = {
    status: document.getElementById('status'),
    hint: document.getElementById('hint'),
  };

  const before = {
    status: shell.status ? shell.status.textContent : '',
    hint: shell.hint ? shell.hint.textContent : '',
  };

  let alive = true;

  const head = node('header', 'page-head');
  head.append(node('h1', 'page-title', '设置'));
  head.append(node('p', 'page-meta', '本机 · 零账号'));

  const wrap = node('div', 'settings-wrap');

  /* ---- 卡一：安装到本机 ---- */

  const installCard = node('section', 'settings-card');
  installCard.append(node('p', 'settings-label', '安装到本机'));

  const installText = node('p', 'settings-text');
  const installHint = node('p', 'settings-text is-weak');
  const installButton = node('button', 'btn btn--secondary settings-action', '安装');
  installButton.type = 'button';
  installButton.hidden = true;

  function paintInstall() {
    if (installed || isStandalone()) {
      installText.textContent = '已经装好了，现在就是独立窗口在跑。';
      installHint.textContent = '从开始菜单或桌面图标进入，不经过浏览器地址栏。';
      installButton.hidden = true;
      return;
    }

    if (deferredPrompt) {
      installText.textContent = '可以装到桌面 / 开始菜单，离线也能打开。';
      installHint.textContent = '装完是独立窗口，不带地址栏。';
      installButton.hidden = false;
      return;
    }

    installText.textContent = '用 Chrome/Edge 打开，地址栏右侧可安装。';
    installHint.textContent = '装过一次后，这个入口会显示「已安装」。';
    installButton.hidden = true;
  }

  installButton.addEventListener('click', async () => {
    if (!deferredPrompt) return;
    installButton.disabled = true;
    try {
      await deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice && choice.outcome === 'accepted') installed = true;
    } catch (err) {
      console.warn('[settings] 安装提示失败', err);
    }
    deferredPrompt = null;
    installButton.disabled = false;
    if (alive) paintInstall();
  });

  installCard.append(installText, installHint, installButton);
  wrap.append(installCard);

  /* ---- 卡二：离线 ---- */

  const offlineCard = node('section', 'settings-card');
  offlineCard.append(node('p', 'settings-label', '离线'));

  const offlineState = node('p', 'settings-text', '检测中…');
  const offlineHint = node('p', 'settings-text is-weak');
  offlineCard.append(offlineState, offlineHint);
  wrap.append(offlineCard);

  async function paintOffline() {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
      offlineState.textContent = '被浏览器禁用';
      offlineHint.textContent = '这个浏览器不支持 Service Worker，离线打不开。';
      return;
    }

    if (location.protocol === 'file:') {
      offlineState.textContent = '未注册';
      offlineHint.textContent = 'file:// 下不注册 Service Worker，用 node tools/serve.mjs 起服务。';
      return;
    }

    try {
      const registration = await navigator.serviceWorker.getRegistration();
      if (!alive) return;
      if (registration && (registration.active || registration.waiting || registration.installing)) {
        offlineState.textContent = '已注册';
        offlineHint.textContent = '已缓存的页面断网也能打开；卡带文件优先读网络。';
      } else {
        offlineState.textContent = '未注册';
        offlineHint.textContent = '刷新一次试试；还不行就看控制台里的注册报错。';
      }
    } catch (err) {
      if (!alive) return;
      offlineState.textContent = '未注册';
      offlineHint.textContent = `查注册状态失败：${err && err.message ? err.message : err}`;
    }
  }

  el.replaceChildren(head, wrap);

  // 设置页只用中栏：卡带 rail 与答题 sheet 都让位（样式在 wrong.css）
  document.body.classList.add('settings-mode');

  if (shell.status) shell.status.textContent = '设置 · 本地';
  if (shell.hint) shell.hint.textContent = '本地 · 零账号 · 可离线';

  paintInstall();
  paintOffline();

  return function cleanup() {
    alive = false;
    document.body.classList.remove('settings-mode');
    if (shell.status) shell.status.textContent = before.status || '就绪';
    if (shell.hint) shell.hint.textContent = before.hint || '';
  };
}

export default settingsView;
