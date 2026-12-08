// ============================================================================
// tools/lib/serve-core.mjs —— 静态服务内核
//
// 一份实现，两个入口共用：
//   · tools/serve.mjs      —— 开发服务器（CLI，打印局域网地址）
//   · electron/main.js     —— exe 壳内起的本机服务（只监听 127.0.0.1）
// 不许复制第二份。要改路由行为只改这里。
//
// 零依赖：只用 node 内置模块。
// ============================================================================

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';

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

/**
 * 造一个 request handler，把 root 下的文件当静态资源发出去。
 * 应用本体在 app/，根路径直接转到 /app/。
 * @param {string} root 站点根目录（exe 里是 resources/app）
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void>}
 */
export function createHandler(root) {
  const ROOT = path.resolve(root);

  return async function handle(req, res) {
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
  };
}

/**
 * 起一个静态服务。
 * @param {object} options
 * @param {string} options.root 站点根目录
 * @param {number} [options.port] 0 = 让系统分配
 * @param {string|undefined} [options.host] '127.0.0.1' 只本机 / undefined 所有网卡
 * @returns {Promise<{server: import('node:http').Server, port: number, origin: string, close: () => Promise<void>}>}
 */
export function startServer({ root, port = 0, host = '127.0.0.1' }) {
  const server = http.createServer(createHandler(root));

  return new Promise((resolve, reject) => {
    function onError(err) {
      server.removeListener('listening', onListening);
      reject(err);
    }

    function onListening() {
      server.removeListener('error', onError);
      const address = server.address();
      const actualPort = typeof address === 'object' && address ? address.port : port;
      // IPv6 与 IPv4 的双栈地址都归一成 127.0.0.1，页面里只需要一个稳定 origin
      const shownHost = !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
      resolve({
        server,
        port: actualPort,
        origin: `http://${shownHost}:${actualPort}`,
        close: () =>
          new Promise((done) => {
            server.close(() => done());
            // 有长连接挂着时兜底，别让退出卡住
            setTimeout(done, 1500).unref();
          }),
      });
    }

    server.once('error', onError);
    server.once('listening', onListening);

    if (host) server.listen(port, host);
    else server.listen(port);
  });
}

export default { createHandler, startServer };
