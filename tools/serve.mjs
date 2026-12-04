// OVERLOAD / 过载 —— 开发服务器
// 零依赖：只用 node 内置模块。
// 用法：node tools/serve.mjs        （PORT=9000 node tools/serve.mjs 可换端口）

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const PORT = Number(process.env.PORT) || 8787;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

const BASE_HEADERS = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function sendText(res, status, body, method) {
  res.writeHead(status, {
    ...BASE_HEADERS,
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(method === 'HEAD' ? undefined : body);
}

/** 目录跳转：目录必须以 / 结尾，否则页面里的相对路径会算错 */
function sendRedirect(res, location) {
  res.writeHead(302, {
    ...BASE_HEADERS,
    Location: location,
    'Content-Length': 0,
  });
  res.end();
}

/** 目标路径必须落在 root 内，否则视为越界 */
function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

const server = http.createServer(async (req, res) => {
  const method = req.method || 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    sendText(res, 405, '405 Method Not Allowed\n', method);
    return;
  }

  let pathname;
  try {
    pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
  } catch {
    sendText(res, 400, '400 Bad Request\n', method);
    return;
  }

  let target = path.resolve(ROOT, '.' + pathname);
  if (!isInside(ROOT, target)) {
    sendText(res, 403, '403 Forbidden\n', method);
    return;
  }

  // 应用本体在 app/，根路径直接送过去
  if (pathname === '/') {
    sendRedirect(res, '/app/');
    return;
  }

  try {
    let stat = await fs.stat(target);

    // 目录 → 补斜杠后取 index.html
    if (stat.isDirectory()) {
      if (!pathname.endsWith('/')) {
        sendRedirect(res, pathname + '/');
        return;
      }
      target = path.join(target, 'index.html');
      if (!isInside(ROOT, target)) {
        sendText(res, 403, '403 Forbidden\n', method);
        return;
      }
      stat = await fs.stat(target);
    }

    if (!stat.isFile()) {
      sendText(res, 404, '404 Not Found\n', method);
      return;
    }

    const body = await fs.readFile(target);
    res.writeHead(200, {
      ...BASE_HEADERS,
      'Content-Type': MIME[path.extname(target).toLowerCase()] || 'application/octet-stream',
      'Content-Length': body.byteLength,
    });
    res.end(method === 'HEAD' ? undefined : body);
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) {
      sendText(res, 404, '404 Not Found\n', method);
      return;
    }
    console.error(`[serve] ${pathname} → ${err && err.code ? err.code : err}`);
    sendText(res, 500, '500 Internal Server Error\n', method);
  }
});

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

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE') {
    console.error(`[serve] 端口 ${PORT} 已被占用。换个端口：PORT=8788 node tools/serve.mjs`);
  } else {
    console.error('[serve]', err);
  }
  process.exitCode = 1;
});

server.listen(PORT, () => {
  const lan = lanAddresses();
  console.log('');
  console.log('  OVERLOAD / 过载 · 开发服务器');
  console.log(`  root    ${ROOT}`);
  console.log(`  本机    http://localhost:${PORT}/app/`);
  if (lan.length === 0) {
    console.log('  局域网  （没有可用的 IPv4 网卡）');
  } else {
    for (const { name, address } of lan) {
      console.log(`  局域网  http://${address}:${PORT}/app/   [${name}]`);
    }
  }
  console.log(`  提示    访问 / 会自动转到 /app/`);
  console.log('  Ctrl+C 退出');
  console.log('');
});

let closing = false;
function shutdown(signal) {
  if (closing) return;
  closing = true;
  console.log(`\n[serve] ${signal}，正在关闭…`);
  server.close(() => {
    console.log('[serve] 已退出。');
    process.exit(0);
  });
  // 有长连接挂着时兜底
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
