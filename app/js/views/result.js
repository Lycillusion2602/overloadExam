// ============================================================================
// views/result.js —— 交卷骨架（M3 会整份重写）
//
// 这里**不算分数**：只把这次作答的元信息摆出来，占位块写明 M3 才接通判分。
// 两个动作：回卡槽 / 再做一遍（新建一条 attempt，接着进答题页）。
// ============================================================================

import { db } from '../db.js';
import { countQuestions } from '../cart-rules.mjs';

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function randomToken(length) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (const byte of bytes) out += alphabet[byte % alphabet.length];
  return out;
}

/** 有没有作答内容：形状按题型，空对象 / 空数组 / 空串都算没答 */
function answeredCount(attempt) {
  const answers = attempt && attempt.answers && typeof attempt.answers === 'object' ? attempt.answers : {};
  let total = 0;

  for (const qid of Object.keys(answers)) {
    const value = answers[qid];
    if (value == null) continue;
    if (typeof value === 'string') {
      if (value.trim() !== '') total += 1;
      continue;
    }
    if (typeof value === 'boolean') {
      total += 1;
      continue;
    }
    if (Array.isArray(value)) {
      if (value.length > 0) total += 1;
      continue;
    }
    if (typeof value === 'object') {
      if (Object.values(value).some((item) => typeof item === 'string' && item.trim() !== '')) total += 1;
    }
  }

  return total;
}

function minutesOf(attempt) {
  const started = Number(attempt.startedAt);
  const ended = Number(attempt.submittedAt);
  if (!Number.isFinite(started) || !Number.isFinite(ended)) return null;
  return Math.max(1, Math.round((ended - started) / 60000));
}

export function resultView(el, params) {
  let alive = true;
  const attemptId = String(params && params.attemptId != null ? params.attemptId : '');

  // 成绩页是单栏：把答题页的侧栏收掉（rail 的内容也清空，别留着上一场的大题导航）
  document.body.classList.add('result-mode');
  const railList = document.getElementById('rail-list');
  if (railList) railList.replaceChildren();

  const head = node('header', 'page-head');
  head.append(node('h1', 'page-title', '成绩'));
  head.append(node('p', 'page-meta', '已交卷'));
  el.replaceChildren(head, node('p', 'empty-label', '读取作答记录…'));

  async function boot() {
    let attempt;
    try {
      attempt = await db.get('attempts', attemptId);
    } catch (err) {
      console.error('[result] 读作答记录失败', err);
      attempt = null;
    }
    if (!alive) return;

    if (!attempt) {
      const fail = node('section', 'fail');
      fail.append(node('p', 'fail-label', '找不到这次作答记录'));
      fail.append(node('p', 'pending-text', `attemptId：${attemptId || '（空）'}`));
      el.replaceChildren(head, fail);
      return;
    }

    let record = null;
    try {
      record = await db.get('cartridges', attempt.cartId);
    } catch (err) {
      console.warn('[result] 读卡带失败', err);
    }
    if (!alive) return;

    const total = record && record.data ? countQuestions(record.data) : (Array.isArray(attempt.order) ? attempt.order.length : 0);
    const answered = answeredCount(attempt);
    const minutes = minutesOf(attempt);
    const modeLabel = attempt.mode === 'practice' ? '练习' : '考试';
    const title = record && record.data && record.data.title ? record.data.title : attempt.cartId;

    head.replaceChildren(
      node('h1', 'page-title', '已交卷'),
      node('p', 'page-meta', modeLabel)
    );

    const meta = node('p', 'result-meta');
    meta.append(node('span', 'result-title', title));
    meta.append(node('span', 'result-sep', '·'));
    meta.append(node('span', 'result-figures',
      `用时 ${minutes == null ? '—' : `${minutes} 分钟`} · 已答 ${answered}/${total}`));

    const pending = node('section', 'pending result-pending');
    pending.append(node('p', 'pending-text', '判分与诊断由 M3 接通。'));

    const actions = node('div', 'actions');
    const back = node('button', 'btn btn--secondary', '回卡槽');
    back.type = 'button';
    back.addEventListener('click', () => {
      location.hash = '#/shelf';
    });

    const again = node('button', 'btn btn--primary', '再做一遍');
    again.type = 'button';
    again.addEventListener('click', async () => {
      again.disabled = true;
      const startedAt = Date.now();
      const minutesRaw = record && record.data ? Number(record.data.duration) : NaN;
      const deadline = attempt.mode === 'exam' && Number.isFinite(minutesRaw) && minutesRaw > 0
        ? startedAt + minutesRaw * 60000
        : null;

      const order = Array.isArray(attempt.order) ? attempt.order.slice() : [];
      const fresh = {
        id: `att-${randomToken(8)}`,
        cartId: attempt.cartId,
        mode: attempt.mode,
        startedAt,
        deadline,
        submittedAt: null,
        status: 'active',
        order,
        cursor: order.length > 0 ? order[0] : '',
        answers: {},
        flags: [],
        self: {},
      };

      try {
        await db.put('attempts', fresh);
      } catch (err) {
        console.error('[result] 新建作答失败', err);
        again.disabled = false;
        return;
      }

      location.hash = fresh.mode === 'practice'
        ? `#/exam/${fresh.cartId}?mode=practice`
        : `#/exam/${fresh.cartId}`;
    });

    actions.append(back, again);
    el.replaceChildren(head, meta, pending, actions);
  }

  boot().catch((err) => {
    console.error('[result] 启动失败', err);
    if (alive) el.replaceChildren(head, node('p', 'pending-text', '成绩页打不开，看控制台。'));
  });

  return () => {
    alive = false;
    document.body.classList.remove('result-mode');
  };
}

export default resultView;
