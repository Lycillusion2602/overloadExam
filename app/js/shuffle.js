// ============================================================================
// shuffle.js —— 考试/练习选项随机打乱（保护位置相关选项 + 错题本原字母还原）
// ============================================================================

const STORAGE_KEY = 'overload.shuffleOptions.v1';
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

// 含位置引用的选项不打乱，避免把「以上都对」「A和B」移到 A 位产生歧义
const POSITIONAL_RE = /(以上|以下|上述|A\s*[和与、,]\s*B|B\s*[和与、,]\s*C|A\s*[和与、,]\s*C|全[部都]?[对错正确错误]|均[对错正确错误]|都[不]?[对正确])/i;

export function isShuffleOptionsEnabled() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function setShuffleOptionsEnabled(enabled) {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? '1' : '0');
  } catch { /* ignore */ }
}

export function shouldShuffleOptions(options) {
  if (!Array.isArray(options) || options.length < 2 || options.length > LETTERS.length) {
    return false;
  }
  for (const opt of options) {
    const text = typeof opt === 'string' ? opt : String(opt && opt.text != null ? opt.text : '');
    if (POSITIONAL_RE.test(text)) return false;
  }
  return true;
}

function shuffledIndices(length) {
  const arr = Array.from({ length }, (_, i) => i);
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/**
 * 返回卡带的深拷贝，并将其中的单选题 / 多选题选项顺序随机打乱，
 * 同步重映射 answer 字段，并在每题上附带 _origMap（打乱后下标 → 原字母）。
 */
export function shuffleCartOptions(cart) {
  let copy;
  try {
    copy = JSON.parse(JSON.stringify(cart));
  } catch {
    return cart;
  }
  if (!copy || !Array.isArray(copy.sections)) return copy;

  for (const section of copy.sections) {
    if (!section || (section.type !== 'single' && section.type !== 'multi')) continue;
    if (!Array.isArray(section.questions)) continue;

    for (const q of section.questions) {
      if (!q || !shouldShuffleOptions(q.options)) continue;

      const order = shuffledIndices(q.options.length);
      // order[newIdx] = origIdx
      const origToNew = new Map();
      const origMap = [];
      const newOptions = [];

      for (let newIdx = 0; newIdx < order.length; newIdx += 1) {
        const origIdx = order[newIdx];
        const origLetter = LETTERS[origIdx];
        const newLetter = LETTERS[newIdx];
        origToNew.set(origLetter, newLetter);
        origMap.push(origLetter);
        newOptions.push(q.options[origIdx]);
      }

      q.options = newOptions;
      q._origMap = origMap;

      if (section.type === 'single' && typeof q.answer === 'string') {
        const mapped = origToNew.get(q.answer.trim().toUpperCase());
        if (mapped) q.answer = mapped;
      } else if (section.type === 'multi' && Array.isArray(q.answer)) {
        q.answer = q.answer
          .map((letter) => origToNew.get(String(letter).trim().toUpperCase()) || String(letter).trim().toUpperCase())
          .sort();
      }
    }
  }

  return copy;
}

/** 将打乱后的作答字母还原为原始卡带对应的字母，供错题本准确高亮原选项 */
export function remapAnswerToOriginal(question, answer) {
  if (!question || !Array.isArray(question._origMap) || answer == null) return answer;
  const origMap = question._origMap;
  const mapOne = (letter) => {
    const idx = LETTERS.indexOf(String(letter).trim().toUpperCase());
    return idx >= 0 && origMap[idx] ? origMap[idx] : letter;
  };
  if (typeof answer === 'string') return mapOne(answer);
  if (Array.isArray(answer)) return answer.map(mapOne).sort();
  return answer;
}
