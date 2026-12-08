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
const { app, BrowserWindow, Menu, dialog, shell } = require('electron');

const HOST = '127.0.0.1';
const PORT = 8791;

// 站根 / 应用根：
//   打包后 —— resources/app 里直接躺着 main.js、app/、tools/、cartridges/，就是 __dirname
//   开发时 —— 本文件在 electron/ 子目录里，根是上一级
// 判断依据是 app/index.html 在不在，别猜路径层级。
const APP_ROOT = fs.existsSync(path.join(__dirname, 'app', 'index.html'))
  ? __dirname
  : path.resolve(__dirname, '..');

let serverHandle = null;
let mainWindow = null;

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
  console.log('[overload]', ...args);
}

/** 起本机静态服务；端口被占就抛 EADDRINUSE，交给上层弹窗 */
async function startLocalServer() {
  const corePath = path.join(APP_ROOT, 'tools', 'lib', 'serve-core.mjs');
  const { startServer } = await import(pathToFileURL(corePath).href);
  return startServer({ root: APP_ROOT, port: PORT, host: HOST });
}

function createWindow(origin) {
  const win = new BrowserWindow({
    width: 880,
    height: 1000,
    minWidth: 720,
    minHeight: 600,
    show: false,
    backgroundColor: '#FBF6EE',
    title: '过载 OVERLOAD',
    autoHideMenuBar: true,
    icon: path.join(APP_ROOT, 'app', 'assets', 'icon-512.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  // 没有菜单栏，就没有「视图 / 开发者工具 / 地址」这些入口
  win.setMenuBarVisibility(false);
  win.removeMenu();

  win.once('ready-to-show', () => win.show());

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

    try {
      serverHandle = await startLocalServer();
      trace('server up', serverHandle.origin, 'root =', APP_ROOT);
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
