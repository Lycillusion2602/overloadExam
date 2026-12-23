// 作答写入集中在事务内合并，避免两个标签页用旧快照覆盖彼此的答案。
import { db } from './db.js';

const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function openAttempt(candidate) {
  const result = { record: null, restored: false };
  await db.tx('attempts', 'readwrite', ({ store }) => {
    const attempts = store('attempts');
    const request = attempts.index('cartId').getAll(candidate.cartId);
    request.onsuccess = () => {
      const previous = request.result
        .filter((item) => item.mode === candidate.mode && (item.status === 'active' || item.status === 'paused'))
        .sort((a, b) => Number(b.startedAt) - Number(a.startedAt))[0];
      if (!previous) {
        result.record = candidate;
        attempts.put(candidate);
        return;
      }
      result.restored = true;
      if (previous.status === 'paused') {
        const now = Date.now();
        const paused = Number.isFinite(previous.pausedAt) ? Math.max(0, now - previous.pausedAt) : 0;
        if (Number.isFinite(previous.deadline) && Number.isFinite(previous.pausedAt)) {
          previous.deadline += paused;
        }
        previous.pausedMs = (Number(previous.pausedMs) || 0) + paused;
        previous.status = 'active';
        delete previous.pausedAt;
        previous.updatedAt = now;
        attempts.put(previous);
      }
      result.record = previous;
    };
  });
  return result;
}

/** previous 是此标签页上一次成功写入的本地快照。 */
export async function writeAttempt(next, previous, transition = null) {
  const result = { record: null, conflict: false };
  await db.tx('attempts', 'readwrite', ({ store }) => {
    const attempts = store('attempts');
    const request = attempts.get(next.id);
    request.onsuccess = () => {
      const current = request.result;
      if (!current || current.status !== 'active') {
        result.conflict = true;
        return;
      }

      const merged = { ...current, answers: { ...(current.answers || {}) } };
      const before = previous?.answers || {};
      const after = next.answers || {};
      for (const qid of new Set([...Object.keys(before), ...Object.keys(after)])) {
        if (equal(before[qid], after[qid])) continue;
        if (Object.prototype.hasOwnProperty.call(after, qid)) merged.answers[qid] = after[qid];
        else delete merged.answers[qid];
      }

      const beforeFlags = new Set(previous?.flags || []);
      const afterFlags = new Set(next.flags || []);
      const flags = new Set(current.flags || []);
      for (const id of beforeFlags) if (!afterFlags.has(id)) flags.delete(id);
      for (const id of afterFlags) if (!beforeFlags.has(id)) flags.add(id);
      merged.flags = [...flags];
      if (next.cursor !== previous?.cursor) merged.cursor = next.cursor;
      if (transition) Object.assign(merged, transition);
      merged.updatedAt = Date.now();
      result.record = merged;
      attempts.put(merged);
    };
  });
  if (result.conflict) {
    const error = new Error('这份作答已在另一个窗口暂离或交卷，请重新打开。');
    error.code = 'ATTEMPT_CHANGED';
    throw error;
  }
  return result.record;
}

/** 自评按题和评分点合并，保留其它窗口已经勾选的评分点。 */
export async function writeSelf(id, next, previous) {
  const result = { missing: false };
  await db.tx('attempts', 'readwrite', ({ store }) => {
    const attempts = store('attempts');
    const request = attempts.get(id);
    request.onsuccess = () => {
      const current = request.result;
      if (!current || current.status !== 'submitted') {
        result.missing = true;
        return;
      }
      const self = { ...(current.self || {}) };
      for (const qid of Object.keys(next || {})) {
        const after = next[qid] || [];
        const before = previous?.[qid] || [];
        if (equal(after, before)) continue;
        const marks = Array.isArray(self[qid]) ? self[qid].slice() : [];
        for (let i = 0; i < after.length; i += 1) {
          if (Boolean(after[i]) !== Boolean(before[i])) marks[i] = Boolean(after[i]);
          else if (marks[i] == null) marks[i] = Boolean(after[i]);
        }
        self[qid] = marks;
      }
      attempts.put({ ...current, self, updatedAt: Date.now() });
    };
  });
  if (result.missing) throw new Error('成绩记录不存在或尚未交卷。');
}
