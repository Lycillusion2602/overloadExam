// OVERLOAD / 过载 —— 智谱出口（唯一出现真实模型名的地方）
// 零依赖：只用 node 内置模块。app/ 不引用本文件，应用运行时仍然完全离线。
// 真实模型名只写在 PROFILES / resolveModel 里；其它文件一律用 fast / mid / vision。
// 资源包 2026-12-06 到期后，改环境变量（或 PROFILES）即可，不动调用方。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');

/** 别名 → 真实模型名。全项目唯一一处。 */
export const PROFILES = { fast: 'glm-4.5-air', mid: 'glm-4.7', vision: 'glm-4.6v' };

const ENV_OF = {
  fast: 'ZHIPU_MODEL_FAST',
  mid: 'ZHIPU_MODEL_MID',
  vision: 'ZHIPU_MODEL_VISION',
};

const ENDPOINT = 'https://open.bigmodel.cn/api/paas/v4/chat/completions';
const MAX_TEXT_CHARS = 60000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const RETRY_DELAY_MS = 1500;

const IMAGE_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

/** 读项目根 .env（自己解析，不引依赖）。真环境变量优先，方便临时开关。 */
function loadDotEnv() {
  try {
    const raw = fs.readFileSync(path.join(ROOT, '.env'), 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith('#')) continue;
      const eq = s.indexOf('=');
      if (eq < 1) continue;
      const k = s.slice(0, eq).trim();
      let v = s.slice(eq + 1).trim();
      if (v.length > 1 && (v[0] === '"' || v[0] === "'") && v.at(-1) === v[0]) v = v.slice(1, -1);
      if (!Object.hasOwn(process.env, k)) process.env[k] = v;
    }
  } catch {
    // 没有 .env 是正常状态
  }
}
loadDotEnv();

/** 兼容环境里已有的 ZHIPU_KEY 写法；ZHIPU_API_KEY 优先。 */
function apiKey() {
  return process.env.ZHIPU_API_KEY || process.env.ZHIPU_KEY || '';
}

/** 日志里 key 只准出现前 4 位 + 长度。 */
export function maskKey(k = apiKey()) {
  return k ? `${k.slice(0, 4)}…(len=${k.length})` : '(none)';
}

/** 有 key 且没被显式关掉才算启用。 */
export function isEnabled() {
  if (!apiKey()) return false;
  return String(process.env.ZHIPU_ENABLED ?? 'true').trim().toLowerCase() !== 'false';
}

/** 别名 → 模型名，允许 ZHIPU_MODEL_FAST|MID|VISION 覆盖。 */
export function resolveModel(profile = 'fast') {
  const alias = Object.hasOwn(PROFILES, profile) ? profile : 'fast';
  const override = (process.env[ENV_OF[alias]] || '').trim();
  return override || PROFILES[alias];
}

async function readError(res) {
  let raw = '';
  try {
    raw = await res.text();
  } catch {
    return { code: '', message: '' };
  }
  let code = '';
  let message = raw;
  try {
    const j = JSON.parse(raw);
    code = String(j?.error?.code ?? '');
    message = String(j?.error?.message ?? raw);
  } catch {
    // 非 JSON 错误体，原样截断
  }
  return { code, message: message.slice(0, 300) };
}

/**
 * 调一次模型。永不抛异常，失败返回 { ok:false, reason }。
 * 返回 { ok:true, model, text, usage:{prompt_tokens,completion_tokens,total_tokens} }
 */
export async function ask({
  profile = 'fast',
  system,
  user,
  imagePath,
  maxTokens = 8192,
  temperature = 0.2,
  timeoutMs = 180000,
} = {}) {
  if (!isEnabled()) return { ok: false, reason: 'disabled' };

  const model = resolveModel(profile);

  const textLen = (system ? String(system).length : 0) + (typeof user === 'string' ? user.length : 0);
  if (textLen > MAX_TEXT_CHARS) {
    return { ok: false, reason: 'too-large', chars: textLen, limit: MAX_TEXT_CHARS };
  }

  let content = user;
  if (imagePath) {
    let buf;
    try {
      buf = fs.readFileSync(imagePath);
    } catch (err) {
      return {
        ok: false,
        reason: 'bad-image',
        message: `${err?.code || err?.message || err} (image=${path.basename(String(imagePath))})`,
      };
    }
    if (buf.byteLength > MAX_IMAGE_BYTES) {
      return { ok: false, reason: 'too-large', bytes: buf.byteLength, limit: MAX_IMAGE_BYTES };
    }
    const mime = IMAGE_MIME[path.extname(imagePath).toLowerCase()] || 'image/jpeg';
    content = [
      { type: 'text', text: String(user || '请转录图片内容。') },
      { type: 'image_url', image_url: { url: `data:${mime};base64,${buf.toString('base64')}` } },
    ];
  }

  const messages = [];
  if (system) messages.push({ role: 'system', content: String(system) });
  messages.push({ role: 'user', content });

  const body = JSON.stringify({
    model,
    messages,
    temperature,
    max_tokens: maxTokens,
    stream: false,
  });

  // 失败绝不换模型；网络错误 / 超时对同一模型重试 1 次，HTTP 状态码一律不重试。
  let lastName = 'network';
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt === 2) {
      console.error(`[llm] retry model=${model} after=${lastName} wait=${RETRY_DELAY_MS}ms`);
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    }
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey()}`,
          'Content-Type': 'application/json',
        },
        body,
        signal: ac.signal,
      });

      if (!res.ok) {
        const { code, message } = await readError(res);
        return { ok: false, reason: 'http', status: res.status, code, message };
      }

      const data = await res.json();
      const usage = data?.usage || {};
      return {
        ok: true,
        model,
        text: String(data?.choices?.[0]?.message?.content ?? ''),
        usage: {
          prompt_tokens: Number(usage.prompt_tokens) || 0,
          completion_tokens: Number(usage.completion_tokens) || 0,
          total_tokens: Number(usage.total_tokens) || 0,
        },
      };
    } catch (err) {
      const timedOut = err?.name === 'AbortError';
      lastName = timedOut ? 'timeout' : 'network';
      const detail = timedOut ? `timeout ${timeoutMs}ms` : String(err?.message || err).slice(0, 160);
      if (attempt === 2) {
        return {
          ok: false,
          reason: lastName,
          status: null,
          message: `${detail} (model=${model} status=-)`,
        };
      }
    } finally {
      clearTimeout(timer);
    }
  }

  return { ok: false, reason: lastName, status: null, message: `unreachable (model=${model} status=-)` };
}
