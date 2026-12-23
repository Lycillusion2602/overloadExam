// ============================================================================
// shortcuts.js —— 答题快捷键配置（本机 localStorage 持久化）
// ============================================================================

const STORAGE_KEY = 'overload.shortcuts.v1';

export const SHORTCUT_DEFS = [
  { id: 'prev', label: '上一题', defaultKey: 'ArrowUp' },
  { id: 'next', label: '下一题', defaultKey: 'ArrowDown' },
  { id: 'confirmNext', label: '确认并下一题', defaultKey: 'Enter' },
  { id: 'flag', label: '标记 / 取消标记本题', defaultKey: 'f' },
  { id: 'submit', label: '检查并交卷', defaultKey: 'Ctrl+Enter' },
  { id: 'opt1', label: '选项 A / 判断「正确」', defaultKey: '1' },
  { id: 'opt2', label: '选项 B / 判断「错误」', defaultKey: '2' },
  { id: 'opt3', label: '选项 C', defaultKey: '3' },
  { id: 'opt4', label: '选项 D', defaultKey: '4' },
  { id: 'opt5', label: '选项 E', defaultKey: '5' },
  { id: 'opt6', label: '选项 F', defaultKey: '6' },
];

export const DEFAULT_SHORTCUTS = Object.fromEntries(
  SHORTCUT_DEFS.map((item) => [item.id, item.defaultKey])
);

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta']);

export function normalizeKeyName(raw) {
  if (!raw) return '';
  if (raw === ' ') return 'Space';
  if (raw.length === 1) return raw.toLowerCase();
  return raw;
}

export function eventToCombo(event) {
  if (!event || MODIFIER_KEYS.has(event.key)) return '';
  const key = normalizeKeyName(event.key);
  if (!key) return '';
  const parts = [];
  if (event.ctrlKey || event.metaKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey && key.length > 1) parts.push('Shift');
  parts.push(key);
  return parts.join('+');
}

export function formatCombo(combo) {
  if (!combo) return '未设置';
  const map = {
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Space: 'Space',
    Enter: 'Enter',
    Backspace: 'Backspace',
    Tab: 'Tab',
  };
  return combo.split('+').map((part) => {
    if (map[part]) return map[part];
    if (part.length === 1) return part.toUpperCase();
    return part;
  }).join(' + ');
}

export function getShortcuts() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SHORTCUTS };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SHORTCUTS };
    const merged = { ...DEFAULT_SHORTCUTS };
    for (const def of SHORTCUT_DEFS) {
      if (typeof parsed[def.id] === 'string' && parsed[def.id].trim() !== '') {
        merged[def.id] = parsed[def.id];
      }
    }
    return merged;
  } catch {
    return { ...DEFAULT_SHORTCUTS };
  }
}

function saveShortcuts(map) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
  window.dispatchEvent(new CustomEvent('overload:shortcuts-changed', { detail: map }));
}

export function setShortcut(actionId, combo) {
  if (!Object.prototype.hasOwnProperty.call(DEFAULT_SHORTCUTS, actionId)) {
    return { ok: false, reason: '未知操作' };
  }
  if (!combo) return { ok: false, reason: '无效按键' };

  const current = getShortcuts();
  const conflict = SHORTCUT_DEFS.find((def) => def.id !== actionId && current[def.id] === combo);
  if (conflict) {
    return { ok: false, conflictId: conflict.id, conflictLabel: conflict.label };
  }

  const next = { ...current, [actionId]: combo };
  saveShortcuts(next);
  return { ok: true, map: next };
}

export function resetShortcuts() {
  const next = { ...DEFAULT_SHORTCUTS };
  saveShortcuts(next);
  return next;
}

export function matchAction(event, map) {
  const combo = eventToCombo(event);
  if (!combo) return null;
  const active = map || getShortcuts();
  for (const def of SHORTCUT_DEFS) {
    if (active[def.id] === combo) return def.id;
  }
  return null;
}

export function buildExamHint(map) {
  const s = map || getShortcuts();
  const opts = `${formatCombo(s.opt1)}–${formatCombo(s.opt4)}`;
  return `${opts} 选项 · ${formatCombo(s.prev)}/${formatCombo(s.next)} 上下题 · ${formatCombo(s.flag)} 标记 · ${formatCombo(s.confirmNext)} 下一题 · ${formatCombo(s.submit)} 交卷`;
}
