// ============================================================================
// electron/main.js —— OVERLOAD 桌面壳
//
// 壳只做三件事：
//   1. 在 127.0.0.1 上起一个静态服务（实现在 ../tools/lib/serve-core.mjs，
//      与 tools/serve.mjs 同一份，不复制）
//   2. 开一个没有地址栏、没有菜单的独立窗口，loadURL 到 /app/
//   3. 退出时把服务关掉
//
// 业务代码一行都没有：app/ 里那套原样加载。数据仍然落在本机的
// IndexedDB 里（Electron 的 userData 目录），断网照常答题。
//
// 端口固定 8791：IndexedDB 按 origin 隔离，端口一变就是另一个库，
// 关掉重开必须还是同一个库，所以不能每次随机取端口。
// ============================================================================

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { app, BrowserWindow, Menu, dialog, shell, session, ipcMain } = require('electron');

const HOST = '127.0.0.1';
const PREVIEW = !app.isPackaged && process.env.OVERLOAD_PREVIEW === '1';
if (PREVIEW) {
  const previewData = path.join(__dirname, '..', 'dist', '预览数据');
  fs.mkdirSync(previewData, { recursive: true });
  app.setPath('userData', previewData);
}
const PORT = PREVIEW ? 0 : 8791;

// 站根 / 应用根：
//   打包后 —— resources/app 里直接躺着 main.js、app/、tools/、cartridges/，就是 __dirname
//   开发时 —— 本文件在 electron/ 子目录里，根是上一级
// 判断依据是 app/index.html 在不在，别猜路径层级。
const APP_ROOT = fs.existsSync(path.join(__dirname, 'app', 'index.html'))
  ? __dirname
  : path.resolve(__dirname, '..');

let serverHandle = null;
let mainWindow = null;
let splashWindow = null;

const TITLEBAR_THEMES = {
  light: { color: '#EAE6DB', symbolColor: '#1A1B1E', height: 56, bg: '#F3F1EA' },
  dark: { color: '#181A20', symbolColor: '#F2F0E9', height: 56, bg: '#141519' },
};

function createSplashWindow() {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; }
  html, body {
    margin: 0; width: 100%; height: 100%; overflow: hidden;
    background-color: #F3F1EA;
    background-image: radial-gradient(rgba(26,27,30,0.12) 1px, transparent 1px);
    background-size: 16px 16px;
    font-family: "Microsoft YaHei UI", "PingFang SC", system-ui, sans-serif;
    color: #1A1B1E;
    display: grid; place-items: center; padding: 16px;
    user-select: none; -webkit-app-region: drag;
  }
  .card {
    width: 100%; height: 100%;
    background: #FFFDF8;
    border: 2px solid #1A1B1E;
    border-radius: 12px;
    box-shadow: 4px 4px 0 #1A1B1E;
    padding: 22px 24px;
    display: flex; flex-direction: column; justify-content: space-between;
  }
  .top { display: flex; align-items: center; gap: 12px; }
  .mark {
    width: 38px; height: 38px; border-radius: 9px;
    background: #E06D32; border: 1.5px solid #1A1B1E;
    box-shadow: 0 2px 0 #1A1B1E;
    display: flex; align-items: flex-end; justify-content: center;
    gap: 3px; padding-bottom: 8px; flex-shrink: 0;
  }
  .mark i { display: block; width: 4px; background: #fff; border-radius: 1.5px; }
  .mark i:nth-child(1) { height: 8px; }
  .mark i:nth-child(2) { height: 17px; }
  .mark i:nth-child(3) { height: 12px; }
  .title { font-size: 19px; font-weight: 800; letter-spacing: .05em; line-height: 1.2; }
  .sub { font-size: 12px; color: #57564F; margin-top: 3px; font-weight: 600; }
  .status { font-size: 13px; font-weight: 700; color: #1A1B1E; margin: 0 0 10px; }
  .track {
    width: 100%; height: 10px; border-radius: 999px;
    background: #EAE6DB; border: 1.5px solid #1A1B1E; overflow: hidden;
    position: relative;
  }
  .bar {
    position: absolute; inset: 0 auto 0 0; width: 42%;
    background: #E06D32; border-radius: 999px;
    animation: slide 1.15s ease-in-out infinite;
  }
  @keyframes slide {
    0% { transform: translateX(-100%); }
    100% { transform: translateX(260%); }
  }
  .foot { font-size: 11px; color: #7E7C73; display: flex; justify-content: space-between; margin-top: 10px; }
</style>
</head>
<body>
  <div class="card">
    <div class="top">
      <div class="mark"><i></i><i></i><i></i></div>
      <div>
        <div class="title">OVERLOAD · 过载</div>
        <div class="sub">卡带式离线刷题工作台</div>
      </div>
    </div>
    <div>
      <p class="status" id="st">正在通电启动本地服务…</p>
      <div class="track"><div class="bar"></div></div>
      <div class="foot"><span>本机离线运行</span><span>请稍候片刻</span></div>
    </div>
  </div>
</body>
</html>`;

  const win = new BrowserWindow({
    width: 400,
    height: 224,
    frame: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    center: true,
    show: true,
    backgroundColor: '#F3F1EA',
    icon: path.join(APP_ROOT, 'app', 'assets', 'icon-512.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  win.on('closed', () => {
    if (splashWindow === win) splashWindow = null;
  });
  return win;
}

function updateSplash(message) {
  if (!splashWindow || splashWindow.isDestroyed()) return;
  const safe = JSON.stringify(String(message || ''));
  splashWindow.webContents.executeJavaScript(`var el=document.getElementById('st');if(el)el.textContent=${safe};`).catch(() => {});
}

function closeSplash() {
  if (splashWindow && !splashWindow.isDestroyed()) {
    splashWindow.close();
  }
  splashWindow = null;
}

// 排查用：OVERLOAD_DEBUG=1 时把启动/退出关键点写进临时目录的 overload-main.log
const DEBUG = process.env.OVERLOAD_DEBUG === '1';
const DEBUG_LOG = path.join(os.tmpdir(), 'overload-main.log');
function trace(...args) {
  if (!DEBUG) return;
  const line = `[${new Date().toISOString()}] ${args.join(' ')}\n`;
  try {
    fs.appendFileSync(DEBUG_LOG, line);
  } catch {
    /* 日志写不进去不该影响启动 */
  }

}

/** 起本机静态服务；端口被占就抛 EADDRINUSE，交给上层弹窗 */
async function startLocalServer() {
  const corePath = path.join(APP_ROOT, 'tools', 'lib', 'serve-core.mjs');
  const { startServer } = await import(pathToFileURL(corePath).href);
  return startServer({ root: APP_ROOT, port: PORT, host: HOST });
}

function createWindow(origin) {
  const isWin = process.platform === 'win32';
  const win = new BrowserWindow({
    width: 1220,
    height: 860,
    minWidth: 760,
    minHeight: 600,
    show: false,
    backgroundColor: TITLEBAR_THEMES.light.bg,
    title: '过载 OVERLOAD',
    autoHideMenuBar: true,
    ...(isWin ? {
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: TITLEBAR_THEMES.light.color,
        symbolColor: TITLEBAR_THEMES.light.symbolColor,
        height: TITLEBAR_THEMES.light.height,
      },
    } : {}),
    icon: path.join(APP_ROOT, 'app', 'assets', 'icon-512.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  // 没有菜单栏，就没有「视图 / 开发者工具 / 地址」这些入口
  win.setMenuBarVisibility(false);
  win.removeMenu();

  let shown = false;
  function revealMain() {
    if (shown || win.isDestroyed()) return;
    shown = true;
    win.show();
    closeSplash();
  }

  win.once('ready-to-show', revealMain);
  win.webContents.once('did-finish-load', () => {
    setTimeout(revealMain, 180);
  });
  win.webContents.on('did-fail-load', () => closeSplash());

  // 只在壳自己的 origin 里导航，别的一律丢给系统浏览器，窗口本身不跑外部页面
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(origin + '/')) {
      event.preventDefault();
      if (/^https?:/i.test(url)) shell.openExternal(url);
    }
  });

  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
    trace('window closed');
  });
  win.webContents.on('did-finish-load', () => trace('did-finish-load', win.webContents.getURL()));
  win.webContents.on('did-fail-load', (e, code, desc, url) => trace('did-fail-load', code, desc, url));
  win.webContents.on('render-process-gone', (e, details) => trace('render-process-gone', JSON.stringify(details)));

  win.loadURL(`${origin}/app/`);
  return win;
}

async function quitWithError(title, detail) {
  closeSplash();
  dialog.showErrorBox(title, detail);
  app.quit();
}

// 只许开一个实例：第二个进程直接退出并唤醒已有窗口（也避免两个实例抢同一个端口）
const gotTheLock = app.requestSingleInstanceLock();
trace('single instance lock =', gotTheLock, 'userData =', app.getPath('userData'));
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    trace('second-instance');
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    trace('ready');
    Menu.setApplicationMenu(null);

    splashWindow = createSplashWindow();

    ipcMain.on('overload:set-theme', (_event, theme) => {
      if (!mainWindow || mainWindow.isDestroyed()) return;
      const spec = theme === 'dark' ? TITLEBAR_THEMES.dark : TITLEBAR_THEMES.light;
      try {
        mainWindow.setBackgroundColor(spec.bg);
        if (typeof mainWindow.setTitleBarOverlay === 'function') {
          mainWindow.setTitleBarOverlay({
            color: spec.color,
            symbolColor: spec.symbolColor,
            height: spec.height,
          });
        }
      } catch (err) {
        trace('setTitleBarOverlay failed', String(err && err.message));
      }
    });

    try {
      serverHandle = await startLocalServer();
      trace('server up', serverHandle.origin, 'root =', APP_ROOT);
      updateSplash('正在装载本机卡带库与界面…');
    } catch (err) {
      trace('server failed', (err && err.code) || '', String(err && err.message));
      if (err && err.code === 'EADDRINUSE') {
        await quitWithError(
          '过载 OVERLOAD 起不来',
          `端口 ${PORT} 已被别的程序占用。\n\n通常是已经开着一个 OVERLOAD（看任务栏）。若确实不是，关掉占用 ${PORT} 的程序再开。`
        );
      } else {
        await quitWithError('过载 OVERLOAD 起不来', String((err && err.stack) || err));
      }
      return;
    }

    try {
      // 桌面版直接读取本机文件。仅移除旧页面缓存，保留 IndexedDB 等学习数据。
      try {
        await session.defaultSession.clearStorageData({
          origin: serverHandle.origin,
          storages: ['serviceworkers', 'cachestorage'],
        });
      } catch (err) {
        trace('desktop page cache refresh failed', String(err && err.message));
      }
      mainWindow = createWindow(serverHandle.origin);
      trace('window created');
    } catch (err) {
      trace('createWindow threw', String((err && err.stack) || err));
      await quitWithError('过载 OVERLOAD 起不来', String((err && err.stack) || err));
      return;
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0 && serverHandle) {
        mainWindow = createWindow(serverHandle.origin);
      }
    });
  });
  app.on('window-all-closed', () => {
    trace('window-all-closed → quit');
    app.quit();
  });

  // 窗口关了就把服务停掉，进程干净退出
  app.on('will-quit', (event) => {
    trace('will-quit, server =', !!serverHandle);
    if (!serverHandle) return;
    event.preventDefault();
    const handle = serverHandle;
    serverHandle = null;
    handle.close().then(() => app.quit());
  });
}
