import { db } from './db.js';
import { checkCart } from './cart-rules.mjs';
import { downloadText } from './download.js';

const FORMAT = 'overload-backup/1';
const STORES = ['cartridges', 'attempts', 'wrong', 'settings'];
const KEYS = { cartridges: 'id', attempts: 'id', wrong: 'key', settings: 'key' };
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export async function exportBackup() {
  const data = {};
  await db.tx(STORES, 'readonly', ({ store }) => {
    for (const name of STORES) {
      const request = store(name).getAll();
      request.onsuccess = () => { data[name] = request.result; };
    }
  });
  const date = new Date().toISOString().slice(0, 10);
  downloadText(`OVERLOAD-备份-${date}.json`, JSON.stringify({
    format: FORMAT, createdAt: new Date().toISOString(), data,
  }, null, 2), 'application/json;charset=utf-8');
}

export async function readBackup(file) {
  if (file.size > 50 * 1024 * 1024) throw new Error('备份文件超过 50 MB。');
  let backup;
  try { backup = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
  catch { throw new Error('备份不是有效的 JSON 文件。'); }
  if (backup?.format !== FORMAT || !object(backup.data)) throw new Error('不是 OVERLOAD 备份文件。');
  for (const store of STORES) {
    const rows = backup.data[store];
    if (!Array.isArray(rows)) throw new Error(`备份缺少 ${store}。`);
    const seen = new Set();
    for (const row of rows) {
      const key = row?.[KEYS[store]];
      if (!object(row) || typeof key !== 'string' || !key || seen.has(key)) {
        throw new Error(`${store} 中存在无效或重复的记录编号。`);
      }
      seen.add(key);
      if (store === 'cartridges') {
        if (!object(row.data) || row.data.id !== key || !Array.isArray(row.data.sections)) {
          throw new Error(`卡带 ${key} 的内容不完整。`);
        }
        if (!key.startsWith('drill-') && !checkCart(row.data).ok) {
          throw new Error(`卡带 ${key} 未通过格式校验。`);
        }
      }
      if (store === 'attempts' && (typeof row.cartId !== 'string'
        || !['active', 'paused', 'submitted'].includes(row.status)
        || !['exam', 'practice'].includes(row.mode) || !object(row.answers))) {
        throw new Error(`作答记录 ${key} 的格式不正确。`);
      }
      if (store === 'wrong' && (typeof row.cartId !== 'string' || typeof row.qid !== 'string'
        || key !== `${row.cartId}::${row.qid}` || !Array.isArray(row.tags))) {
        throw new Error(`错题记录 ${key} 的格式不正确。`);
      }
    }
  }
  return backup.data;
}

/** 合并备份；同编号覆盖，未出现在备份里的本机记录保留。 */
export async function mergeBackup(data) {
  await db.tx(STORES, 'readwrite', ({ store }) => {
    const carts = store('cartridges').getAll();
    const attempts = store('attempts').getAll();
    let pending = 2;
    const finish = () => {
      pending -= 1;
      if (pending) return;
      const oldCarts = new Map(carts.result.map((row) => [row.id, row]));
      const replaced = new Set(data.cartridges.map((row) => row.id));
      const incoming = new Set(data.attempts.map((row) => row.id));
      for (const attempt of attempts.result) {
        const old = oldCarts.get(attempt.cartId);
        if (old?.data && replaced.has(attempt.cartId) && !incoming.has(attempt.id) && !attempt.cartSnapshot) {
          store('attempts').put({ ...attempt, cartSnapshot: old.data });
        }
      }
      for (const name of STORES) for (const row of data[name]) store(name).put(row);
    };
    carts.onsuccess = finish;
    attempts.onsuccess = finish;
  });
}
