// ============================================================================
// db.js —— IndexedDB 封装
// 库名 overload / 版本 1 / 四个 store。
// 这里是唯一的存储出入口，上层不许直接碰 indexedDB。
// 接口固定为 db.all / get / put / del / clear / tx，不许改签名 —— 后续模块全靠它。
// 所有方法返回 Promise；出错一律 reject 原始 DOMException，不包装、不吞。
// ============================================================================

const DB_NAME = 'overload';
const DB_VERSION = 1;

const SCHEMA = [
  {
    name: 'cartridges',
    options: { keyPath: 'id' },
    indexes: [],
  },
  {
    name: 'attempts',
    options: { keyPath: 'id' },
    indexes: [{ name: 'cartId', keyPath: 'cartId', options: { unique: false } }],
  },
  {
    name: 'wrong',
    options: { keyPath: 'key' },
    indexes: [],
  },
  {
    name: 'settings',
    options: { keyPath: 'key' },
    indexes: [],
  },
];

/** @type {Promise<IDBDatabase> | null} */
let connection = null;

function openDatabase() {
  if (connection) return connection;

  connection = new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch (err) {
      reject(err);
      return;
    }

    request.onupgradeneeded = () => {
      const database = request.result;
      for (const spec of SCHEMA) {
        const store = database.objectStoreNames.contains(spec.name)
          ? request.transaction.objectStore(spec.name)
          : database.createObjectStore(spec.name, spec.options);
        for (const index of spec.indexes) {
          if (!store.indexNames.contains(index.name)) {
            store.createIndex(index.name, index.keyPath, index.options);
          }
        }
      }
    };

    request.onsuccess = () => {
      const database = request.result;
      // 连接被外部关掉（比如浏览器回收）时丢掉缓存，下次重新 open
      database.onclose = () => {
        if (connection) connection = null;
      };
      database.onversionchange = () => {
        database.close();
        connection = null;
      };
      resolve(database);
    };

    request.onerror = () => reject(request.error);

    request.onblocked = () => {
      reject(new DOMException('数据库被其它标签页占用，无法升级', 'AbortError'));
    };
  });

  // 失败不留坏连接
  connection.catch(() => {
    connection = null;
  });

  return connection;
}

/**
 * 单 store 事务。fn 里返回一个 IDBRequest 时，resolve 它的 result。
 * @param {string} store
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore, tx: IDBTransaction) => IDBRequest | void} fn
 */
function run(store, mode, fn) {
  return openDatabase().then(
    (database) =>
      new Promise((resolve, reject) => {
        let transaction;
        try {
          transaction = database.transaction(store, mode);
        } catch (err) {
          reject(err);
          return;
        }

        const objectStore = transaction.objectStore(store);

        let request;
        try {
          request = fn(objectStore, transaction);
        } catch (err) {
          try { transaction.abort(); } catch { /* 已结束 */ }
          reject(err);
          return;
        }

        transaction.oncomplete = () => resolve(request ? request.result : undefined);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => {
          reject(transaction.error || new DOMException('事务已中止', 'AbortError'));
        };
      })
  );
}

export const db = {
  /** 整表读出 */
  all(store) {
    return run(store, 'readonly', (objectStore) => objectStore.getAll());
  },

  /** 按主键取一条，没有则 undefined */
  get(store, key) {
    return run(store, 'readonly', (objectStore) => objectStore.get(key));
  },

  /** 写入（新增或覆盖），resolve 写入的值 */
  put(store, value) {
    return run(store, 'readwrite', (objectStore) => objectStore.put(value)).then(() => value);
  },

  /** 按主键删除 */
  del(store, key) {
    return run(store, 'readwrite', (objectStore) => objectStore.delete(key)).then(() => undefined);
  },

  /** 清空整表 */
  clear(store) {
    return run(store, 'readwrite', (objectStore) => objectStore.clear()).then(() => undefined);
  },

  /**
   * 跨表事务。store 可以传一个名字或名字数组。
   * fn({ store(name), tx }, ...) 自己拿 objectStore 干活；resolve fn 的返回值。
   * @param {string | string[]} store
   * @param {IDBTransactionMode} mode
   * @param {(ctx: { store: (name: string) => IDBObjectStore, tx: IDBTransaction }) => any} fn
   */
  tx(store, mode, fn) {
    const names = Array.isArray(store) ? store : [store];
    return openDatabase().then(
      (database) =>
        new Promise((resolve, reject) => {
          let transaction;
          try {
            transaction = database.transaction(names, mode);
          } catch (err) {
            reject(err);
            return;
          }

          let out;
          try {
            out = fn({
              store: (name) => transaction.objectStore(name),
              tx: transaction,
            });
          } catch (err) {
            try { transaction.abort(); } catch { /* 已结束 */ }
            reject(err);
            return;
          }

          transaction.oncomplete = () => resolve(out);
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => {
            reject(transaction.error || new DOMException('事务已中止', 'AbortError'));
          };
        })
    );
  },
};

export default db;
