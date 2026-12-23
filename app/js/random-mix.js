// ============================================================================
// random-mix.js —— 同科目多卡带随机抽题组卷（输出标准 overload-cartridge/1）
// ============================================================================

import { questionPoints } from './cart-rules.mjs';

const TYPE_ORDER = ['single', 'multi', 'judge', 'fill', 'codefill', 'short', 'codewrite'];
const TYPE_LABEL = {
  single: '选择题',
  multi: '多选题',
  judge: '判断题',
  fill: '填空题',
  codefill: '程序填空题',
  short: '简答题',
  codewrite: '综合 / 代码题',
};
const ORDINALS = ['一', '二', '三', '四', '五', '六', '七', '八'];

/** Fisher-Yates 洗牌（返回新数组，不改原数组） */
function shuffle(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

/** 收集一张卡带里的全部题目（附带题型与来源信息） */
export function extractCartQuestions(record) {
  const data = record && record.data;
  if (!data || !Array.isArray(data.sections)) return [];
  const out = [];
  for (const section of data.sections) {
    if (!section || !Array.isArray(section.questions)) continue;
    const type = section.type;
    if (!TYPE_ORDER.includes(type)) continue;
    for (const q of section.questions) {
      if (!q || !q.id) continue;
      out.push({
        type,
        question: q,
        cartId: record.id,
        cartTitle: data.title || (record.meta && record.meta.title) || record.id,
      });
    }
  }
  return out;
}

/** 按科目归组全部卡带（过滤掉临时重练/随机卷） */
export function groupCartsBySubject(list) {
  const groups = new Map();
  for (const record of list || []) {
    if (!record || !record.id) continue;
    const id = String(record.id);
    if (id.startsWith('drill-') || id.startsWith('mix-')) continue;
    const data = record.data || {};
    const meta = record.meta || {};
    const subject = String(data.subject || meta.subject || '未分类').trim() || '未分类';
    const questions = extractCartQuestions(record);
    if (questions.length === 0) continue;
    if (!groups.has(subject)) groups.set(subject, []);
    groups.get(subject).push({
      record,
      title: data.title || meta.title || id,
      total: questions.length,
    });
  }
  return groups;
}

/**
 * 从指定的同科目多张卡带中，按每张卡带各自的题数（perCartCounts[id] 或默认 perCart）
 * 随机抽取题目（不足则全抽），按题型分组并在各题型内洗牌，拼成一张标准 overload-cartridge/1 临时卡带。
 */
export function buildRandomMixCart({ subject, records, perCart = 5, perCartCounts = null, shuffleOrder = true }) {
  const defaultWant = Math.max(1, Math.floor(Number(perCart) || 1));
  const buckets = new Map(TYPE_ORDER.map((t) => [t, []]));
  const summary = [];
  let totalScore = 0;

  for (const record of records || []) {
    const pool = extractCartQuestions(record);
    if (pool.length === 0) continue;
    const rawCustom = perCartCounts && Object.prototype.hasOwnProperty.call(perCartCounts, record.id)
      ? Number(perCartCounts[record.id])
      : defaultWant;
    const want = Number.isFinite(rawCustom) ? Math.max(0, Math.floor(rawCustom)) : defaultWant;
    if (want <= 0) continue;
    const picked = shuffle(pool).slice(0, Math.min(want, pool.length));
    const cartTitle = (record.data && record.data.title) || (record.meta && record.meta.title) || record.id;
    summary.push({ id: record.id, title: cartTitle, picked: picked.length, total: pool.length });

    for (const item of picked) {
      let cloned;
      try {
        cloned = JSON.parse(JSON.stringify(item.question));
      } catch {
        continue;
      }
      // 跨卷唯一 ID，避免不同卡带 qid 冲突
      cloned.id = `${item.cartId}::${item.question.id}`;
      // 补上来源卡带标签，方便复盘知道出自哪张卷子
      const tags = Array.isArray(cloned.tags) ? cloned.tags.filter(Boolean) : [];
      if (!tags.includes(item.cartTitle)) {
        cloned.tags = [...tags, item.cartTitle];
      }
      buckets.get(item.type).push(cloned);
      totalScore += Number(questionPoints(cloned, item.type)) || 0;
    }
  }

  const sections = [];
  let count = 0;
  for (const type of TYPE_ORDER) {
    const items = buckets.get(type);
    if (!items || items.length === 0) continue;
    sections.push({
      id: `mix-${sections.length + 1}`,
      type,
      title: `${ORDINALS[sections.length] || String(sections.length + 1)}、${TYPE_LABEL[type] || type}`,
      questions: shuffleOrder ? shuffle(items) : items,
    });
    count += items.length;
  }

  if (sections.length === 0 || count === 0) return null;

  const roundedScore = Math.round(totalScore * 100) / 100;
  const duration = Math.max(10, Math.min(180, Math.ceil(count * 1.5)));
  const subjectName = String(subject || '随机抽题').trim() || '随机抽题';
  const mixId = `mix-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

  const detail = summary.map((s) => `${s.title}×${s.picked}`).join('、');
  const cart = {
    format: 'overload-cartridge/1',
    id: mixId,
    title: `${subjectName} · 随机抽题（${count} 题）`,
    subject: subjectName,
    duration,
    totalScore: roundedScore,
    note: `从 ${summary.length} 张卡带随机抽取共 ${count} 题（${detail}）`,
    sections,
  };

  return {
    id: mixId,
    count,
    totalScore: roundedScore,
    summary,
    cart,
  };
}
