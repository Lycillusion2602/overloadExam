// ============================================================================
// folders.js —— 工作台多层文件夹管理（本机 localStorage 持久化，不改动卡带格式）
//
// 结构：{
//   folders: [{ id, name, parentId: null | string, collapsed: boolean }],
//   assignments: { [cartId]: folderId | null },
//   seededSubjects: string[]
// }
// ============================================================================

const STORAGE_KEY = 'overload.folders.v1';

function uid() {
  return 'fld_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

function defaultState() {
  return {
    folders: [],
    assignments: {},
    seededSubjects: [],
  };
}

export function loadFolderState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState();
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return defaultState();
    return {
      folders: Array.isArray(parsed.folders) ? parsed.folders.filter((f) => f && f.id && f.name) : [],
      assignments: parsed.assignments && typeof parsed.assignments === 'object' ? { ...parsed.assignments } : {},
      seededSubjects: Array.isArray(parsed.seededSubjects) ? [...parsed.seededSubjects] : [],
    };
  } catch {
    return defaultState();
  }
}

export function saveFolderState(state) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch { /* ignore */ }
}

/** 自动按卡带的 subject 创建顶层科目文件夹并归入尚未分配过的新卡带 */
export function syncFoldersWithCarts(state, carts, getSubject) {
  let dirty = false;
  const folderById = new Map(state.folders.map((f) => [f.id, f]));

  // 清理已失效的 folderId 引用
  for (const [cartId, folderId] of Object.entries(state.assignments)) {
    if (folderId && !folderById.has(folderId)) {
      state.assignments[cartId] = null;
      dirty = true;
    }
  }

  for (const cart of carts) {
    if (!cart || !cart.id) continue;
    if (Object.prototype.hasOwnProperty.call(state.assignments, cart.id)) continue;

    const subject = String(getSubject(cart) || '').trim();
    if (!subject) {
      state.assignments[cart.id] = null;
      dirty = true;
      continue;
    }

    let folder = state.folders.find((f) => f.parentId === null && f.name === subject);
    if (!folder) {
      folder = { id: uid(), name: subject, parentId: null, collapsed: false };
      state.folders.push(folder);
      folderById.set(folder.id, folder);
      if (!state.seededSubjects.includes(subject)) state.seededSubjects.push(subject);
    }
    state.assignments[cart.id] = folder.id;
    dirty = true;
  }

  if (dirty) saveFolderState(state);
  return state;
}

export function createFolder(state, name, parentId = null) {
  const clean = String(name || '').trim();
  if (!clean) return null;
  const parent = parentId && state.folders.some((f) => f.id === parentId) ? parentId : null;
  const folder = { id: uid(), name: clean, parentId: parent, collapsed: false };
  state.folders.push(folder);
  if (parent) {
    const parentObj = state.folders.find((f) => f.id === parent);
    if (parentObj) parentObj.collapsed = false;
  }
  saveFolderState(state);
  return folder;
}

export function renameFolder(state, folderId, newName) {
  const clean = String(newName || '').trim();
  if (!clean) return false;
  const folder = state.folders.find((f) => f.id === folderId);
  if (!folder) return false;
  folder.name = clean;
  saveFolderState(state);
  return true;
}

/** 删除文件夹：安全地将其下的子文件夹和卡带上移到父级，绝不删除卡带 */
export function deleteFolder(state, folderId) {
  const idx = state.folders.findIndex((f) => f.id === folderId);
  if (idx < 0) return false;
  const parentId = state.folders[idx].parentId || null;
  state.folders.splice(idx, 1);

  for (const child of state.folders) {
    if (child.parentId === folderId) child.parentId = parentId;
  }
  for (const [cartId, assigned] of Object.entries(state.assignments)) {
    if (assigned === folderId) state.assignments[cartId] = parentId;
  }
  saveFolderState(state);
  return true;
}

export function toggleFolderCollapsed(state, folderId) {
  const folder = state.folders.find((f) => f.id === folderId);
  if (!folder) return false;
  folder.collapsed = !folder.collapsed;
  saveFolderState(state);
  return true;
}

export function moveCartToFolder(state, cartId, folderId) {
  if (!cartId) return false;
  const target = folderId && state.folders.some((f) => f.id === folderId) ? folderId : null;
  state.assignments[cartId] = target;
  if (target) {
    // 展开目标及其祖先文件夹，让移动后的卡带立即可见
    let cur = state.folders.find((f) => f.id === target);
    const guard = new Set();
    while (cur && !guard.has(cur.id)) {
      guard.add(cur.id);
      cur.collapsed = false;
      cur = cur.parentId ? state.folders.find((f) => f.id === cur.parentId) : null;
    }
  }
  saveFolderState(state);
  return true;
}

/** 返回扁平的层级选项列表，用于「移动到文件夹」下拉框 */
export function listFolderOptions(state, parentId = null, depth = 0, out = [], seen = new Set()) {
  const children = state.folders.filter((f) => (f.parentId || null) === parentId);
  for (const folder of children) {
    if (seen.has(folder.id)) continue;
    seen.add(folder.id);
    out.push({ id: folder.id, name: folder.name, depth });
    listFolderOptions(state, folder.id, depth + 1, out, seen);
  }
  return out;
}

/** 返回某文件夹及其所有子文件夹的 ID 集合（含自身） */
export function subtreeIds(state, folderId) {
  const set = new Set([folderId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of state.folders) {
      if (f.parentId && set.has(f.parentId) && !set.has(f.id)) {
        set.add(f.id);
        grew = true;
      }
    }
  }
  return set;
}

/** 返回从根到当前文件夹的面包屑路径 */
export function folderPath(state, folderId) {
  const path = [];
  const seen = new Set();
  let cur = folderId ? state.folders.find((f) => f.id === folderId) : null;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    path.unshift(cur);
    cur = cur.parentId ? state.folders.find((f) => f.id === cur.parentId) : null;
  }
  return path;
}
