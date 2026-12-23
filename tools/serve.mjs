// OVERLOAD / 过载 —— 开发服务器
// 零依赖：只用 node 内置模块。
// 用法：node tools/serve.mjs        （PORT=9000 node tools/serve.mjs 可换端口）
//
// 路由与 MIME 全在 tools/lib/serve-core.mjs —— exe 壳（electron/main.js）用的是同一份。
// 这里只负责：选根目录、打印地址、处理 Ctrl+C。

import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { startServer } from './lib/serve-core.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = Number(process.env.PORT) || 8787;

function lanAddresses() {
  const found = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const info of ifaces[name] || []) {
      const v4 = info.family === 'IPv4' || info.family === 4;
      if (v4 && !info.internal) found.push({ name, address: info.address });
    }
  }
  return found;
}

let handle;
try {
  // host 缺省 = 监听所有网卡，手机同局域网能打开
  handle = await startServer({ root: ROOT, port: PORT });
} catch (err) {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`[serve] 端口 ${PORT} 已被占用。换个端口：PORT=8788 node tools/serve.mjs`);
  } else {
    console.error('[serve]', err);
  }
  process.exit(1);
}

const port = handle.port;
const lan = lanAddresses();

console.log('');
console.log('  OVERLOAD / 过载 · 开发服务器');
console.log(`  root    ${ROOT}`);
console.log(`  本机    http://localhost:${port}/app/`);
if (lan.length === 0) {
  console.log('  局域网  （没有可用的 IPv4 网卡）');
} else {
  for (const { name, address } of lan) {
    console.log(`  局域网  http://${address}:${port}/app/   [${name}]`);
  }
}
console.log(`  提示    访问 / 会自动转到 /app/`);
console.log('  Ctrl+C 退出');
console.log('');

if (process.argv.includes('--open')) {
  const url = `http://localhost:${port}/app/`;
  const command = process.platform === 'win32'
    ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  execFile(command[0], command[1], (err) => {
    if (err) console.warn(`[serve] 无法自动打开浏览器，请手动访问 ${url}`);
  });
}

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n[serve] ${signal}，正在关闭…`);
  handle.close().then(() => {
    console.log('[serve] 已退出。');
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
