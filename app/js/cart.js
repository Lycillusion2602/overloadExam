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
const HIDDEN_PREFIX = 'hiddenBuiltin::';

// 卡带被替换或移除前，给已有作答保留原卷，避免历史成绩随新题目变化。
function archiveAttempts(store, current) {
  if (!current?.data) return;
  const attempts = store('attempts');
  const request = attempts.index('cartId').openCursor(IDBKeyRange.only(current.id));
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    if (!cursor.value.cartSnapshot) cursor.update({ ...cursor.value, cartSnapshot: current.data });
    cursor.continue();
  };
}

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
export async function installCart(raw, source = 'file', revision = null) {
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
    ...(revision ? { revision } : {}),
    installedAt: new Date().toISOString(),
  };

  if (String(source).startsWith('builtin:')) {
    // 删除内置卡带与自动装载可能同时发生；在同一事务里检查是否已隐藏。
    const outcome = { installed: false };
    await db.tx([STORE, 'settings', 'attempts'], 'readwrite', ({ store }) => {
      const settings = store('settings').get(HIDDEN_PREFIX + cart.id);
      settings.onsuccess = () => {
        if (settings.result) return;
        const request = store(STORE).get(cart.id);
        request.onsuccess = () => {
          const current = request.result;
          if (current && !String(current.source || '').startsWith('builtin:')) return;
          if (current && revision && current.revision === revision) return;
          archiveAttempts(store, current);
          store(STORE).put(record);
          outcome.installed = true;
        };
      };
    });
    return outcome.installed ? cart : null;
  }
  await db.tx([STORE, 'settings', 'attempts'], 'readwrite', ({ store }) => {
    const request = store(STORE).get(cart.id);
    request.onsuccess = () => {
      archiveAttempts(store, request.result);
      store(STORE).put(record);
      store('settings').delete(HIDDEN_PREFIX + cart.id);
    };
  });
  return cart;
}

/** 从本机卡槽移除；内置卡带不会在下次打开时自动插回。历史记录保留。 */
export async function removeCart(id) {
  await db.tx([STORE, 'settings', 'attempts'], 'readwrite', ({ store }) => {
    const request = store(STORE).get(id);
    request.onsuccess = () => {
      archiveAttempts(store, request.result);
      store(STORE).delete(id);
      store('settings').put({ key: HIDDEN_PREFIX + id, at: Date.now() });
    };
  });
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
      const [record, hidden] = await Promise.all([
        db.get(STORE, entry.id),
        db.get('settings', HIDDEN_PREFIX + entry.id),
      ]);
      if (hidden) continue;
      existing = record;
    } catch (err) {
      console.warn('[cart] 读卡槽失败，跳过内置卡带', entry.id, err);
      continue;
    }
    // 用户自己插进来的卡（source = 'file'）不动，避免覆盖掉他改过的版本；
    // 版本未变化时不再重复下载、校验和写入。
    if (existing && !String(existing.source || '').startsWith('builtin:')) continue;
    if (existing && (!entry.revision || existing.revision === entry.revision)) continue;

    try {
      const response = await fetch(new URL(entry.file, CART_DIR_URL), { cache: 'no-store' });
      if (!response.ok) continue;
      const raw = await response.json();
      const result = await installCart(raw, `builtin:${entry.file}`, entry.revision || null);
      if (result) installed.push(entry.id);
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
