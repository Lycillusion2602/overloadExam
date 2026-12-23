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

import { exportBackup, readBackup, mergeBackup } from '../backup.js';
import {
  SHORTCUT_DEFS,
  eventToCombo,
  formatCombo,
  getShortcuts,
  resetShortcuts,
  setShortcut,
} from '../shortcuts.js';
import { isShuffleOptionsEnabled, setShuffleOptionsEnabled } from '../shuffle.js';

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

function isDesktop() {
  return typeof navigator !== 'undefined' && /\bElectron\//.test(navigator.userAgent);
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

  /* ---- 卡零：自定义答题快捷键 ---- */
  const shortcutCard = node('section', 'settings-card');
  const scHead = node('div', 'sc-head');
  const scTitleBox = node('div');
  scTitleBox.append(node('p', 'settings-label', '答题快捷键'));
  scTitleBox.append(node('p', 'settings-text is-weak', '点击任意键帽后按下你想绑定的按键（支持 Ctrl / Alt 组合键，按 Esc 取消）。'));
  const resetBtn = node('button', 'btn btn--secondary btn--compact', '恢复默认');
  resetBtn.type = 'button';
  scHead.append(scTitleBox, resetBtn);

  const scFeedback = node('p', 'sc-feedback');
  scFeedback.setAttribute('aria-live', 'polite');

  const scList = node('div', 'sc-grid');
  let recordingId = null;

  function paintShortcuts() {
    const map = getShortcuts();
    scList.replaceChildren();
    for (const def of SHORTCUT_DEFS) {
      const row = node('div', 'sc-row');
      row.append(node('span', 'sc-label', def.label));
      const isRec = recordingId === def.id;
      const btn = node('button', isRec ? 'sc-key is-recording' : 'sc-key',
        isRec ? '请按键… (Esc取消)' : formatCombo(map[def.id]));
      btn.type = 'button';
      btn.setAttribute('aria-pressed', String(isRec));
      btn.addEventListener('click', () => {
        recordingId = isRec ? null : def.id;
        scFeedback.textContent = recordingId ? `正在为「${def.label}」录制按键…` : '';
        scFeedback.classList.remove('is-error');
        paintShortcuts();
      });
      row.append(btn);
      scList.append(row);
    }
  }

  function onShortcutKeydown(event) {
    if (!recordingId) return;
    event.preventDefault();
    event.stopPropagation();

    if (event.key === 'Escape') {
      recordingId = null;
      scFeedback.textContent = '已取消录制。';
      scFeedback.classList.remove('is-error');
      paintShortcuts();
      return;
    }

    const combo = eventToCombo(event);
    if (!combo) return;

    const result = setShortcut(recordingId, combo);
    if (!result.ok) {
      scFeedback.textContent = result.conflictLabel
        ? `按键 ${formatCombo(combo)} 已被「${result.conflictLabel}」占用，请换一个按键。`
        : (result.reason || '无法绑定该按键。');
      scFeedback.classList.add('is-error');
      return;
    }

    const def = SHORTCUT_DEFS.find((d) => d.id === recordingId);
    recordingId = null;
    scFeedback.textContent = `已将「${def ? def.label : ''}」设为 ${formatCombo(combo)}。`;
    scFeedback.classList.remove('is-error');
    paintShortcuts();
  }

  window.addEventListener('keydown', onShortcutKeydown, true);

  resetBtn.addEventListener('click', () => {
    recordingId = null;
    resetShortcuts();
    scFeedback.textContent = '已恢复全部默认快捷键。';
    scFeedback.classList.remove('is-error');
    paintShortcuts();
  });

  paintShortcuts();
  shortcutCard.append(scHead, scList, scFeedback);
  wrap.append(shortcutCard);

  /* ---- 卡一：答题偏好（选项随机打乱） ---- */
  const prefCard = node('section', 'settings-card');
  const prefRow = node('div', 'pref-row');
  const prefCopy = node('div');
  prefCopy.append(node('p', 'settings-label', '选项顺序随机打乱'));
  prefCopy.append(node('p', 'settings-text is-weak', '每次新开考试或练习时随机打乱选择题选项顺序（自动跳过「以上都对」等位置相关题），避免死记选项字母。'));
  const shuffleToggle = node('button', 'btn btn--compact pref-toggle');
  shuffleToggle.type = 'button';

  function paintShuffleToggle() {
    const on = isShuffleOptionsEnabled();
    shuffleToggle.textContent = on ? '已开启' : '已关闭';
    shuffleToggle.className = on ? 'btn btn--primary btn--compact pref-toggle' : 'btn btn--secondary btn--compact pref-toggle';
    shuffleToggle.setAttribute('aria-pressed', String(on));
  }
  shuffleToggle.addEventListener('click', () => {
    setShuffleOptionsEnabled(!isShuffleOptionsEnabled());
    paintShuffleToggle();
  });
  paintShuffleToggle();
  prefRow.append(prefCopy, shuffleToggle);
  prefCard.append(prefRow);
  wrap.append(prefCard);

  /* ---- 卡一：安装到本机 ---- */

  const installCard = node('section', 'settings-card');
  installCard.append(node('p', 'settings-label', '安装到本机'));

  const installText = node('p', 'settings-text');
  const installHint = node('p', 'settings-text is-weak');
  const installButton = node('button', 'btn btn--secondary settings-action', '安装');
  installButton.type = 'button';
  installButton.hidden = true;

  function paintInstall() {
    if (isDesktop()) {
      installCard.firstElementChild.textContent = '桌面应用';
      installText.textContent = '当前正在使用桌面版。';
      installHint.textContent = '页面和卡带随应用提供。';
      installButton.hidden = true;
      return;
    }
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

  /* ---- 本机数据备份与迁移 ---- */
  const backupCard = node('section', 'settings-card');
  backupCard.append(node('p', 'settings-label', '数据备份'));
  backupCard.append(node('p', 'settings-text', '导出卡带、作答记录、错题本和设置，或从备份合并到本机。'));
  const backupActions = node('div', 'settings-backup-actions');
  const exportButton = node('button', 'btn btn--secondary', '导出备份');
  exportButton.type = 'button';
  const importButton = node('button', 'btn btn--secondary', '导入备份');
  importButton.type = 'button';
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.json,application/json';
  input.hidden = true;
  const feedback = node('div', 'settings-backup-feedback');
  feedback.setAttribute('aria-live', 'polite');
  backupActions.append(exportButton, importButton, input);
  backupCard.append(backupActions, feedback);
  wrap.append(backupCard);

  exportButton.addEventListener('click', async () => {
    exportButton.disabled = true;
    try {
      await exportBackup();
      if (alive) feedback.replaceChildren(node('p', 'settings-text', '备份已生成，请查看下载位置。'));
    } catch (err) {
      if (alive) feedback.replaceChildren(node('p', 'settings-text', `导出失败：${err.message}`));
    } finally { exportButton.disabled = false; }
  });
  importButton.addEventListener('click', () => input.click());
  input.addEventListener('change', async () => {
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    importButton.disabled = true;
    feedback.replaceChildren(node('p', 'settings-text', '正在读取备份…'));
    try {
      const data = await readBackup(file);
      if (!alive) return;
      const message = node('p', 'settings-text',
        `卡带 ${data.cartridges.length} 张 · 作答 ${data.attempts.length} 份 · 错题 ${data.wrong.length} 条。相同编号会覆盖本机记录。`);
      const confirm = node('button', 'btn btn--primary', '确认合并');
      confirm.type = 'button';
      const cancel = node('button', 'link', '取消');
      cancel.type = 'button';
      cancel.addEventListener('click', () => feedback.replaceChildren());
      confirm.addEventListener('click', async () => {
        confirm.disabled = true;
        try {
          await mergeBackup(data);
          if (alive) feedback.replaceChildren(node('p', 'settings-text', '备份已合并。'));
        } catch (err) {
          confirm.disabled = false;
          if (alive) feedback.replaceChildren(node('p', 'settings-text', `合并失败：${err.message}`));
        }
      });
      feedback.replaceChildren(message, confirm, cancel);
    } catch (err) {
      if (alive) feedback.replaceChildren(node('p', 'settings-text', `导入失败：${err.message}`));
    } finally { importButton.disabled = false; }
  });

  async function paintOffline() {
    if (isDesktop()) {
      offlineState.textContent = '本机可离线';
      offlineHint.textContent = '桌面版从本机加载页面和卡带。';
      return;
    }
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
    window.removeEventListener('keydown', onShortcutKeydown, true);
    document.body.classList.remove('settings-mode');
    if (shell.status) shell.status.textContent = before.status || '就绪';
    if (shell.hint) shell.hint.textContent = before.hint || '';
  };
}

export default settingsView;
