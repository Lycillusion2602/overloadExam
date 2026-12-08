// ============================================================================
// cart.js —— 卡带层：校验 · 导入 · 内置扫描 · 列目录
//
// 规则不在这里：一份实现写在 cart-rules.mjs，Node 的 tools/validate.mjs 与
// 这个文件 import 的是同一个模块，不许两套。
//
// 写库形状（规范之外的约定，M2/M3 都照它读）：
//   { id, meta: { title, subject, questions, totalScore, duration },
//     data: cart, source: 'file:<文件名>' | 'builtin:<文件名>', installedAt: ISO 串 }
//
// 卡带是**外部数据**：本文件只搬数据，不拼字符串、不产出 HTML。
// ============================================================================

import { db } from './db.js';
import {
  MAX_CART_BYTES,
  checkCart,
  compareByTitle,
  countQuestions,
  sumPoints,
} from './cart-rules.mjs';

const STORE = 'cartridges';
const INDEX_URL = new URL('../../cartridges/index.json', import.meta.url);
const CART_DIR_URL = new URL('../../cartridges/', import.meta.url);

/** 导入失败一律抛这个：带上逐条错误，界面直接展开成面板 */
export class CartInstallError extends Error {
  constructor(message, errors = [], code = 'invalid') {
    super(message);
    this.name = 'CartInstallError';
    this.code = code;
    this.errors = Array.isArray(errors) ? errors : [];
  }
}

/** 校验一份已 parse 的卡带 → {ok:true, cart} | {ok:false, errors} */
export function validateCart(raw) {
  return checkCart(raw);
}

/** 单文件超过 5MB 就拒绝（在读完文件之前先问，别把大文件读进内存） */
export function isCartTooLarge(bytes) {
  return Number(bytes) > MAX_CART_BYTES;
}

/**
 * 校验 → 归一化 → 入库。同 id 覆盖；要不要覆盖由调用方先问用户。
 * @param {unknown} raw 已 JSON.parse 的卡带
 * @param {string} source 来源标记，如 'file:sample.cart.json'
 * @returns {Promise<object>} 归一化后的 cart
 */
export async function installCart(raw, source = 'file') {
  const checked = checkCart(raw);
  if (!checked.ok) {
    throw new CartInstallError('卡带校验未通过', checked.errors, 'invalid');
  }

  const cart = checked.cart;
  const totalScore = Number.isFinite(Number(cart.totalScore)) ? Number(cart.totalScore) : sumPoints(cart);

  const record = {
    id: cart.id,
    meta: {
      title: cart.title,
      subject: cart.subject,
      questions: countQuestions(cart),
      totalScore,
      duration: Number(cart.duration),
    },
    data: cart,
    source: String(source || 'file'),
    installedAt: new Date().toISOString(),
  };

  await db.put(STORE, record);
  return cart;
}

/**
 * 把 cartridges/index.json 里还没装过的内置卡带装进来。
 * index.json 不存在（或读不动）就静默跳过，不算错——首次启动时它本来就可能没有。
 * @returns {Promise<{installed: string[], skipped?: string}>}
 */
export async function loadBuiltin() {
  let entries;
  try {
    const response = await fetch(INDEX_URL, { cache: 'no-store' });
    if (!response.ok) return { installed: [], skipped: 'missing' };
    const data = await response.json();
    entries = Array.isArray(data) ? data : [];
  } catch (err) {
    return { installed: [], skipped: 'missing' };
  }

  const installed = [];

  for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || typeof entry.file !== 'string') continue;

    let existing;
    try {
      existing = await db.get(STORE, entry.id);
    } catch (err) {
      console.warn('[cart] 读卡槽失败，跳过内置卡带', entry.id, err);
      continue;
    }
    // 用户自己插进来的卡（source = 'file'）不动，避免覆盖掉他改过的版本；
    // 内置卡带每次跟随应用包更新，否则打包换了卡带也永远读不到新的。
    if (existing && !String(existing.source || '').startsWith('builtin:')) continue;

    try {
      const response = await fetch(new URL(entry.file, CART_DIR_URL), { cache: 'no-store' });
      if (!response.ok) continue;
      const raw = await response.json();
      await installCart(raw, `builtin:${entry.file}`);
      installed.push(entry.id);
    } catch (err) {
      // 内置卡带坏了不该挡住开机，记一条警告继续下一张
      console.warn('[cart] 内置卡带装载失败', entry.file, err);
    }
  }

  return { installed };
}

/** 卡槽目录，按 title 排（与 tools/scan.mjs 同一套比较器） */
export async function listCarts() {
  const records = await db.all(STORE);
  const list = Array.isArray(records) ? records.slice() : [];
  return list.sort(compareByTitle);
}

export default { validateCart, installCart, loadBuiltin, listCarts, isCartTooLarge, CartInstallError };
