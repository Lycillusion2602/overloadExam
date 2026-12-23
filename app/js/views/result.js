// ============================================================================
// views/result.js —— 成绩与诊断（M3）
//
// 路由：#/result/:attemptId
//
// 骨架沿用工作台三栏：
//   rail 200  = 大题导航（大题名 + 得分/满分，得分率 <60% 的数字转 --alert）
//   main ≤680 = 待自评条 → 总分区 → 主观题自评卡 → 分大题条 → 知识点表 → 错题 → 操作
//   sheet 240 = 交卷信息卡（用时 / 交卷时间 / 模式 / 题量 / 答题卡缩略）
//
// 判分口径全在 grade.js：本文件只摆事实，不自己算分（gradeAttempt / weakestTags）。
// 主观题自评走 D-04：不接 AI，勾评分点即得分，写 attempt.self[qid]（布尔数组），
// debounce 300ms 落库；没评过的题是 pending，不计入总分。
//
// 错题入库（§四）：客观题 earned<max、主观题自评后 earned<max*0.6 → 写 wrong 表。
// 同一份作答只入一次：幂等标记放 settings 的 `wrongsync::<attemptId>`，
// 重交一份新作答才会让同题的 times 再 +1（不新增行、不改 attempts 形状）。
//
// 卡带内容是外部数据：题干 / 选项 / 解析一律经 md.js 建节点，本文件不拼任何 HTML 字符串。
// ============================================================================

import { db } from '../db.js';
import { writeSelf } from '../attempt-store.js';
import { gradeAttempt, questionMax, weakestTags } from '../grade.js';
import { renderMarkdown } from '../md.js';
import { isShuffleOptionsEnabled, remapAnswerToOriginal, shuffleCartOptions } from '../shuffle.js';

const SUBJECTIVE = new Set(['short', 'codewrite']);
const LOW_RATE = 0.6;
const EPS = 1e-9;
const SYNC_PREFIX = 'wrongsync::';

/** 造元素：文本一律 textContent */
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

const pad2 = (value) => String(value).padStart(2, '0');

/** 2 位小数、去掉多余的 0：3.50 → 3.5，4.00 → 4 */
function formatPoints(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return String(Math.round(num * 100) / 100);
}

/** 毫秒 → mm:ss（过 1 小时长成 h:mm:ss，不截断） */
function formatClock(ms) {
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  if (hours > 0) return `${hours}:${pad2(minutes)}:${pad2(seconds)}`;
  return `${pad2(minutes)}:${pad2(seconds)}`;
}

/** 时间戳 → MM-DD HH:mm */
function formatStamp(ts) {
  const num = Number(ts);
  if (!Number.isFinite(num) || num <= 0) return '—';
  const date = new Date(num);
  if (Number.isNaN(date.getTime())) return '—';
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

/** 8 位小写字母数字（与 exam.js 同一套，此处用于「再做一遍」新建记录） */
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

/** 题干首行：单行显示用，去掉 markdown 记号与填空占位 */
function stemLine(question) {
  const raw = question && typeof question.stem === 'string' ? question.stem : '';
  const first = raw.split('\n').map((line) => line.trim()).find((line) => line !== '') || '';
  return first
    .replace(/\{\{\}\}/g, '____')
    .replace(/`+/g, '')
    .replace(/\*\*/g, '')
    .replace(/^#+\s*/, '')
    .replace(/^>\s*/, '');
}

/** 有没有作答内容：形状按题型，空串 / 空数组 / 空对象都算没答 */
function hasAnswer(type, value) {
  if (value == null) return false;
  switch (type) {
    case 'single':
      return typeof value === 'string' && value.trim() !== '';
    case 'multi':
      return Array.isArray(value) && value.length > 0;
    case 'judge':
      return typeof value === 'boolean';
    case 'fill':
    case 'codefill':
      return typeof value === 'object'
        && Object.values(value).some((item) => typeof item === 'string' && item.trim() !== '');
    case 'short':
    case 'codewrite':
      return typeof value === 'string' && value.trim() !== '';
    default:
      return false;
  }
}

/** 作答的只读呈现：代码题等宽，其余保留换行 */
function buildAnswerBody(entry, value) {
  const isCode = entry.type === 'codewrite';

  if (!hasAnswer(entry.type, value)) {
    return node('p', 'res-answer-empty', '（未作答）');
  }

  if (entry.type === 'fill') {
    const blanks = Array.isArray(entry.question.blanks) ? entry.question.blanks : [];
    return node('p', 'res-answer-text', blanks
      .map((blank, index) => `${index + 1}. ${value[`b${index}`] || '—'}`)
      .join('　'));
  }

  if (entry.type === 'codefill') {
    const slots = Array.isArray(entry.question.slots) ? entry.question.slots : [];
    return node('p', 'res-answer-text', slots
      .map((slot) => `${slot.mark} ${value[String(slot.mark)] || '—'}`)
      .join('　'));
  }

  if (entry.type === 'judge') {
    return node('p', 'res-answer-text', value ? '正确' : '错误');
  }

  if (entry.type === 'multi' && Array.isArray(value)) {
    return node('p', 'res-answer-text', value.map((x) => String(x).toUpperCase()).join('、'));
  }

  if (isCode) {
    const pre = node('pre', 'q-code');
    const code = document.createElement('code');
    code.append(document.createTextNode(String(value)));
    pre.append(code);
    return pre;
  }

  const text = typeof value === 'string' ? value : String(value);
  return node('p', 'res-answer-text', text);
}

/** 自评卡片的题干 / 参考答案折叠块（details，原生可折叠） */
function buildFold(summaryText, open) {
  const fold = document.createElement('details');
  fold.className = 'res-fold';
  if (open) fold.open = true;
  fold.append(node('summary', 'res-fold-sum', summaryText));
  return fold;
}

export function resultView(el, params) {
  const attemptId = String(params && params.attemptId != null ? params.attemptId : '');

  const shell = {
    rail: document.getElementById('rail'),
    railHead: document.getElementById('rail-head'),
    railList: document.getElementById('rail-list'),
    sheet: document.getElementById('sheet'),
    status: document.getElementById('status'),
    hint: document.getElementById('hint'),
  };

  const before = {
    railHead: shell.railHead ? shell.railHead.textContent : '',
    status: shell.status ? shell.status.textContent : '',
    hint: shell.hint ? shell.hint.textContent : '',
  };

  // 结果页三栏不变：只给 body 挂个 result-mode，样式表据此把 sheet 换成信息卡
  document.body.classList.add('result-mode');
  const sheetCard = node('div', 'result-sheet');
  if (shell.sheet) shell.sheet.append(sheetCard);

  const state = {
    alive: true,
    attempt: null,
    cart: null,
    grade: null,
    itemMap: new Map(),
    order: [],
    index: new Map(),
    sections: [],
    cardScore: new Map(),
    expanded: new Set(),
    saveTimer: 0,
    chain: Promise.resolve(),
    lastSelf: null,
    syncing: Promise.resolve(),
  };

  const head = node('header', 'page-head');
  head.append(node('h1', 'page-title', '成绩'));
  head.append(node('p', 'page-meta', '已交卷'));
  el.replaceChildren(head, node('p', 'empty-label', '读取作答记录…'));

  /* ---- 索引 ---- */

  function buildIndex(cart) {
    const order = [];
    const sections = [];
    const index = new Map();
    const rawSections = Array.isArray(cart.sections) ? cart.sections : [];

    rawSections.forEach((section) => {
      const questions = Array.isArray(section.questions) ? section.questions : [];
      questions.forEach((question) => {
        const qid = String(question.id);
        const entry = {
          qid,
          index: order.length,
          sectionId: section.id,
          type: section.type,
          question,
          max: Number(questionMax(question, section.type)) || 0,
        };
        order.push(entry);
        index.set(qid, entry);
      });
      sections.push({ id: section.id, title: section.title });
    });

    state.order = order;
    state.index = index;
    state.sections = sections;
  }

  /* ---- 自评落库（debounce 300ms） ---- */

  function save() {
    if (!state.attempt) return state.chain;
    let copy;
    try {
      copy = JSON.parse(JSON.stringify(state.attempt));
    } catch (err) {
      console.warn('[result] 自评快照失败', err);
      return state.chain;
    }

    state.chain = state.chain
      .then(() => writeSelf(copy.id, copy.self, state.lastSelf))
      .then(() => {
        state.lastSelf = copy.self;
        return true;
      })
      .catch((err) => {
        console.error('[result] 自评保存失败', err);
        if (shell.status) shell.status.textContent = '自评保存失败，请检查本机存储';
        return false;
      });

    return state.chain;
  }

  function markDirty() {
    save().then((saved) => { if (saved) syncWrong(); });
  }

  function flushSave() {
    window.clearTimeout(state.saveTimer);
    state.saveTimer = 0;
    return save();
  }

  /* ---- 错题入库（幂等：一份作答只入一次） ---- */

  /** §四 口径：客观 earned<max，主观自评后 earned<max*0.6 */
  function isWrongRecord(item, type) {
    if (!item || item.max <= 0) return false;
    if (item.state === 'pending') return false;
    if (SUBJECTIVE.has(type)) return item.earned < item.max * LOW_RATE - EPS;
    return item.earned < item.max - EPS;
  }

  function wrongTargets() {
    const targets = [];
    for (const section of state.grade ? state.grade.sections : []) {
      for (const item of section.items) {
        if (!isWrongRecord(item, section.type)) continue;
        const entry = state.index.get(item.qid);
        if (!entry) continue;
        const tags = Array.isArray(entry.question.tags) ? entry.question.tags.map(String) : [];
        let answer;
        try {
          const raw = state.attempt.answers[item.qid];
          const cloned = raw == null ? null : JSON.parse(JSON.stringify(raw));
          answer = remapAnswerToOriginal(entry.question, cloned);
        } catch {
          answer = null;
        }
        targets.push({ qid: item.qid, tags, answer });
      }
    }
    return targets;
  }

  function syncWrong() {
    state.syncing = state.syncing.then(async () => {
      if (!state.alive || !state.attempt || !state.grade) return;
      // 重练（drill-live）只用来练手：不写 wrong、不写任何统计
      if (state.attempt.isDrill || String(state.attempt.cartId || '').startsWith('drill-')) return;
      const attempt = state.attempt;
      const markerKey = `${SYNC_PREFIX}${attempt.id}`;
      const targets = wrongTargets();
      if (!targets.length) return;
      const cartId = String(attempt.cartId || '');
      const lastAt = Number(attempt.submittedAt) || Date.now();

      try {
        await db.tx(['wrong', 'settings'], 'readwrite', ({ store }) => {
          const wrongStore = store('wrong');
          const settings = store('settings');
          const marker = settings.get(markerKey);
          marker.onsuccess = () => {
            const synced = new Set(Array.isArray(marker.result?.qids) ? marker.result.qids : []);
            const fresh = targets.filter((item) => !synced.has(item.qid));
            if (!fresh.length) return;
            for (const item of fresh) {
              const key = `${cartId}::${item.qid}`;
              const request = wrongStore.get(key);
              request.onsuccess = () => {
                const prev = request.result;
                wrongStore.put({
                  key,
                  cartId,
                  qid: item.qid,
                  tags: item.tags,
                  times: (Number(prev && prev.times) || 0) + 1,
                  lastAt,
                  lastAnswer: item.answer,
                });
              };
            }
            settings.put({ key: markerKey, qids: [...synced, ...fresh.map((item) => item.qid)], at: Date.now() });
          };
        });
      } catch (err) {
        console.warn('[result] 错题入库失败', err);
      }
    });

    return state.syncing;
  }

  /* ---- 主区各块 ---- */

  function pendingPoints(grade) {
    let total = 0;
    for (const section of grade.sections) {
      for (const item of section.items) {
        if (item.state === 'pending') total += item.max;
      }
    }
    return total;
  }

  function paintSummary(slot) {
    const grade = state.grade;
    const wave = node('div', 'res-summary');

    if (grade.subjective.pending > 0) {
      const bar = node('section', 'res-pending');
      bar.append(node('p', 'res-pending-text',
        `${grade.subjective.pending} 道主观题待自评 · 评完才出总分`));
      wave.append(bar);
    }

    const done = grade.subjective.pending === 0;
    const box = node('section', 'res-total');
    box.append(node('p', 'res-total-label', done ? '总分' : '客观题'));

    const score = node('p', 'res-total-score');
    score.append(node('span', 'res-total-num', formatPoints(done ? grade.earned : grade.objective.earned)));
    score.append(node('span', 'res-total-max', ` / ${formatPoints(done ? grade.max : grade.objective.max)}`));
    box.append(score);
    box.append(node('p', 'res-total-note',
      done ? dueNote(grade) : `待自评 ${formatPoints(pendingPoints(grade))} 分`));
    wave.append(box);

    slot.replaceChildren(wave);
  }

  function dueNote(grade) {
    if (grade.max <= 0) return '这张卷子没有分值。';
    const rate = Math.round((grade.earned / grade.max) * 100);
    return `得分率 ${rate}% · 错 ${grade.wrong.length} 题`;
  }

  /** 一个大题里还没自评的分值 */
  function pendingOf(section) {
    let total = 0;
    for (const item of section.items) {
      if (item.state === 'pending') total += item.max;
    }
    return total;
  }

  function paintSections(slot) {
    const block = node('section', 'res-block');
    block.append(node('h2', 'res-block-title', '分大题'));

    const list = node('ul', 'res-bars');
    for (const section of state.grade.sections) {
      // 未自评的主观题不按 0 分算：分母只取已评部分，另起一行「待自评 N 分」
      const pendingMax = pendingOf(section);
      const gradedMax = Math.max(0, section.max - pendingMax);

      const row = node('li', pendingMax > 0 ? 'res-bar has-pending' : 'res-bar');
      row.append(node('span', 'res-bar-name', section.title));

      const track = node('span', 'res-bar-track');
      const rate = gradedMax > 0 ? Math.max(0, Math.min(1, section.earned / gradedMax)) : 0;
      const fill = node('span', 'res-bar-fill');
      fill.style.width = `${Math.round(rate * 1000) / 10}%`;
      track.append(fill);
      row.append(track);

      if (pendingMax > 0) {
        // 先给分数位（可能是「—」），再缀「待自评 N 分」，读起来是「已评多少 · 还差多少」
        row.append(node('span', 'res-bar-score',
          gradedMax > 0 ? `${formatPoints(section.earned)} / ${formatPoints(gradedMax)}` : '—'));
        row.append(node('span', 'res-bar-pending', `待自评 ${formatPoints(pendingMax)} 分`));
      } else {
        row.append(node('span', 'res-bar-score',
          `${formatPoints(section.earned)} / ${formatPoints(section.max)}`));
      }
      list.append(row);
    }

    block.append(list);
    slot.replaceChildren(block);
  }

  /** 知识点表要全部 tag（含满分），weakestTags 现在只返回薄弱项，所以排序自己来 */
  function tagRows(byTag) {
    const rows = [];

    for (const tag of Object.keys(byTag || {})) {
      const cell = byTag[tag];
      if (!cell || typeof cell !== 'object') continue;
      const max = Number(cell.max);
      if (!Number.isFinite(max) || max <= 0) continue;
      const earnedRaw = Number(cell.earned);
      const earned = Number.isFinite(earnedRaw) ? earnedRaw : 0;
      rows.push({
        tag,
        earned,
        max,
        count: Number(cell.count) || 0,
        rate: earned / max,
      });
    }

    rows.sort((a, b) => a.rate - b.rate
      || b.count - a.count
      || a.tag.localeCompare(b.tag, 'zh-Hans-CN'));

    return rows;
  }

  function paintTags(slot) {
    const block = node('section', 'res-block');
    block.append(node('h2', 'res-block-title', '知识点'));

    const rows = tagRows(state.grade.byTag);
    if (rows.length === 0) {
      block.append(node('p', 'res-note', '卡带没有知识点标签。'));
      slot.replaceChildren(block);
      return;
    }

    // 「薄弱」= 得分率 < 60% 的全部（M4 修：不再只标前 3 个，也不给满分卷乱标）
    const weak = new Set(weakestTags(state.grade.byTag).map((row) => row.tag));
    const list = node('ul', 'res-tags');

    for (const row of rows) {
      const item = node('li', 'res-tag');
      item.append(node('span', 'res-tag-name', row.tag));
      item.append(node('span', 'res-tag-flag', weak.has(row.tag) ? '薄弱' : ''));
      item.append(node('span', 'res-tag-score',
        `${formatPoints(row.earned)} / ${formatPoints(row.max)}`));
      list.append(item);
    }

    block.append(list);
    slot.replaceChildren(block);
  }

  function paintWrongs(slot) {
    const grade = state.grade;
    const block = node('section', 'res-block');
    block.append(node('h2', 'res-block-title', '错题'));

    if (grade.wrong.length === 0) {
      block.append(node('p', 'res-note', '这张卷子没有错题。'));
      slot.replaceChildren(block);
      return;
    }

    const list = node('ul', 'res-wrongs');

    for (const qid of grade.wrong) {
      const entry = state.index.get(qid);
      const item = state.itemMap.get(qid);
      if (!entry || !item) continue;

      const li = node('li', 'res-wrong');
      const isExpanded = state.expanded.has(qid);
      const row = node('button', 'res-wrong-row');
      row.type = 'button';
      row.setAttribute('aria-expanded', String(isExpanded));
      row.append(node('span', 'res-wrong-caret', isExpanded ? '▾' : '▸'));
      row.append(node('span', 'res-wrong-no', String(entry.index + 1)));
      row.append(node('span', 'res-wrong-stem', stemLine(entry.question)));
      row.append(node('span', 'res-wrong-score',
        `${formatPoints(item.earned)} / ${formatPoints(item.max)}`));

      row.addEventListener('click', () => {
        if (state.expanded.has(qid)) state.expanded.delete(qid);
        else state.expanded.add(qid);
        paintWrongs(slot);
      });
      li.append(row);

      // 就地展开的「看解析」，不走路由
      if (state.expanded.has(qid)) {
        li.append(buildWrongDetail(entry));
      }

      list.append(li);
    }

    block.append(list);
    slot.replaceChildren(block);
  }

  function formatExpectedSummary(entry) {
    const q = entry.question || {};
    if (entry.type === 'single') return q.answer ? String(q.answer).toUpperCase() : '—';
    if (entry.type === 'multi') {
      return Array.isArray(q.answer) ? q.answer.map((x) => String(x).toUpperCase()).join('、') : String(q.answer || '—');
    }
    if (entry.type === 'judge') return typeof q.answer === 'boolean' ? (q.answer ? '正确' : '错误') : '—';
    if (entry.type === 'fill') {
      const blanks = Array.isArray(q.blanks) ? q.blanks : [];
      if (!blanks.length) return '—';
      return blanks.map((b, i) => {
        const val = Array.isArray(b && b.accept) ? b.accept[0] : (typeof b === 'string' ? b : '');
        return `${i + 1}. ${val || '—'}`;
      }).join('　');
    }
    if (entry.type === 'codefill') {
      const slots = Array.isArray(q.slots) ? q.slots : [];
      if (!slots.length) return '—';
      return slots.map((slot) => {
        const val = Array.isArray(slot && slot.accept) ? slot.accept[0] : '';
        return `${slot.mark || ''} ${val || '—'}`.trim();
      }).join('　');
    }
    return typeof q.answer === 'string' && q.answer.trim() ? q.answer.trim() : '—';
  }

  function buildWrongDetail(entry) {
    const question = entry.question;
    const detail = node('div', 'res-wrong-detail');
    const givenRaw = state.attempt.answers[entry.qid];

    // 1. 知识点标签
    const tags = Array.isArray(question.tags) ? question.tags.filter(Boolean) : [];
    if (tags.length > 0) {
      const tagRow = node('div', 'review-tags');
      for (const t of tags) tagRow.append(node('span', 'review-tag', String(t)));
      detail.append(tagRow);
    }

    // 2. 完整题干
    detail.append(node('p', 'res-label', '完整题干'));
    const stemBox = node('div', 'q-stem review-stem');
    stemBox.append(renderMarkdown(question.stem || ''));
    detail.append(stemBox);

    // 3. 选择题完整选项对照（标出你的错选与正确答案）
    const options = Array.isArray(question.options) ? question.options : [];
    if ((entry.type === 'single' || entry.type === 'multi') && options.length > 0) {
      const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
      const chosenSet = new Set(
        Array.isArray(givenRaw)
          ? givenRaw.map((x) => String(x).toUpperCase())
          : (givenRaw ? [String(givenRaw).toUpperCase()] : [])
      );
      const rightSet = new Set(
        Array.isArray(question.answer)
          ? question.answer.map((x) => String(x).toUpperCase())
          : (question.answer ? [String(question.answer).toUpperCase()] : [])
      );

      detail.append(node('p', 'res-label', '选项对照'));
      const optList = node('ul', 'review-options');
      options.forEach((rawOpt, idx) => {
        const key = letters[idx] || String(idx + 1);
        const text = typeof rawOpt === 'string' ? rawOpt : String(rawOpt && rawOpt.text != null ? rawOpt.text : '');
        const isRight = rightSet.has(key);
        const isChosen = chosenSet.has(key);
        let cls = 'review-opt';
        if (isRight) cls += ' is-right';
        else if (isChosen) cls += ' is-wrong';

        const li = node('li', cls);
        li.append(node('span', 'review-opt-key', key));
        const bodySpan = node('span', 'review-opt-text');
        bodySpan.append(renderMarkdown(text, { inline: true }));
        li.append(bodySpan);
        if (isRight && isChosen) li.append(node('span', 'review-opt-badge is-right', '已选 · 正确'));
        else if (isRight) li.append(node('span', 'review-opt-badge is-right', '正确答案'));
        else if (isChosen) li.append(node('span', 'review-opt-badge is-wrong', '你的选择'));
        optList.append(li);
      });
      detail.append(optList);
    }

    // 4. 你的作答 vs 正确答案
    const compare = node('div', 'review-compare');
    const colGiven = node('div', 'review-col is-given');
    colGiven.append(node('p', 'res-label', '你的作答'));
    colGiven.append(buildAnswerBody(entry, givenRaw));

    const colRight = node('div', 'review-col is-expected');
    colRight.append(node('p', 'res-label', entry.type === 'short' || entry.type === 'codewrite' ? '参考答案' : '正确答案'));
    const expEl = node('div', 'res-answer-text');
    expEl.append(renderMarkdown(formatExpectedSummary(entry), { inline: entry.type !== 'short' && entry.type !== 'codewrite' }));
    colRight.append(expEl);

    compare.append(colGiven, colRight);
    detail.append(compare);

    // 5. 完整解析
    const explain = typeof question.explain === 'string' ? question.explain.trim() : '';
    const answer = typeof question.answer === 'string' ? question.answer.trim() : '';
    const explainBox = node('div', 'review-explain');
    explainBox.append(node('p', 'res-label', explain ? '考点解析' : '参考答案'));
    const body = node('div', 'q-ref-body');
    body.append(renderMarkdown(explain || answer || '（卡带没给解析）'));
    explainBox.append(body);
    detail.append(explainBox);

    return detail;
  }

  /* ---- 自评卡（一次建成，之后只改分数标签） ---- */

  function buildSelfCard(entry) {
    const question = entry.question;
    const rubric = Array.isArray(question.rubric) ? question.rubric : [];
    const card = node('section', 'res-card');

    const cardHead = node('div', 'q-head');
    const line = node('p', 'q-line');
    line.append(node('span', 'q-index', String(entry.index + 1)));
    line.append(node('span', 'q-total', `/ ${state.order.length} · ${formatPoints(entry.max)} 分`));
    cardHead.append(line);
    card.append(cardHead);

    // 题干：默认展开，可折叠
    const stemFold = buildFold('题干', true);
    const stem = node('div', 'q-stem');
    stem.append(renderMarkdown(question.stem || ''));
    stemFold.append(stem);
    card.append(stemFold);

    // 你的作答：只读，代码题等宽
    card.append(node('p', 'res-label', '你的作答'));
    card.append(buildAnswerBody(entry, state.attempt.answers[entry.qid]));

    // 参考答案：自评时默认展开，省去逐题点开
    const refFold = buildFold('参考答案', true);
    const refBody = node('div', 'q-ref-body');
    refBody.append(renderMarkdown(question.answer || '（卡带没给参考答案）'));
    refFold.append(refBody);
    card.append(refFold);

    // 评分点：勾一项得一项
    if (rubric.length === 0) {
      card.append(node('p', 'res-note', '这道题没有评分点，没法自评。'));
      card.append(buildCardFoot(entry));
      return card;
    }

    card.append(node('p', 'res-label', '评分点'));
    const marks = Array.isArray(state.attempt.self[entry.qid]) ? state.attempt.self[entry.qid] : null;
    const list = node('ul', 'res-rubric');

    rubric.forEach((rubricItem, index) => {
      const points = Number(rubricItem && rubricItem.points) > 0 ? Number(rubricItem.points) : 0;
      const row = document.createElement('label');
      row.className = 'res-rubric-row';

      const box = document.createElement('input');
      box.type = 'checkbox';
      box.className = 'res-rubric-box';
      box.checked = Boolean(marks && marks[index] === true);
      box.addEventListener('change', () => onRubricChange(entry, index, box.checked));

      const text = node('span', 'res-rubric-text');
      text.append(renderMarkdown(String(rubricItem && rubricItem.text != null ? rubricItem.text : ''), { inline: true }));

      row.append(box, text, node('span', 'res-rubric-pts', `${formatPoints(points)} 分`));
      list.append(row);
    });

    card.append(list);
    const selfActions = node('div', 'res-self-actions');
    const full = node('button', 'link', '全选满分');
    full.type = 'button';
    full.addEventListener('click', () => {
      state.attempt.self[entry.qid] = rubric.map(() => true);
      for (const box of list.querySelectorAll('input')) box.checked = true;
      markDirty();
      paintScores();
    });
    const zero = node('button', 'link', '本题评为 0 分');
    zero.type = 'button';
    zero.addEventListener('click', () => {
      state.attempt.self[entry.qid] = rubric.map(() => false);
      for (const box of list.querySelectorAll('input')) box.checked = false;
      markDirty();
      paintScores();
    });
    selfActions.append(full, zero);
    card.append(selfActions);
    card.append(buildCardFoot(entry));
    return card;
  }

  /** 卡片底部：勾选即时变的「本题 x / y」 */
  function buildCardFoot(entry) {
    const foot = node('div', 'res-card-foot');
    const score = node('span', 'res-card-score', `本题 — / ${formatPoints(entry.max)}`);
    state.cardScore.set(entry.qid, score);
    foot.append(score);
    return foot;
  }

  function onRubricChange(entry, index, checked) {
    const rubric = Array.isArray(entry.question.rubric) ? entry.question.rubric : [];
    const current = Array.isArray(state.attempt.self[entry.qid])
      ? state.attempt.self[entry.qid].slice()
      : [];
    while (current.length < rubric.length) current.push(false);
    current[index] = Boolean(checked);
    state.attempt.self[entry.qid] = current;

    markDirty();
    paintScores();
  }

  /* ---- 右栏：交卷信息卡 ---- */

  function paintSheet() {
    const grade = state.grade;
    const attempt = state.attempt;
    const started = Number(attempt.startedAt);
    const ended = Number(attempt.submittedAt);
    const elapsed = Number.isFinite(started) && Number.isFinite(ended)
      ? Math.max(0, ended - started - (Number(attempt.pausedMs) || 0)) : null;

    const info = node('div', 'res-info');
    const addRow = (label, value) => {
      const row = node('p', 'res-info-row');
      row.append(node('span', 'res-info-label', label));
      row.append(node('span', 'res-info-val', value));
      info.append(row);
    };

    addRow('用时', elapsed == null ? '—' : formatClock(elapsed));
    addRow('交卷时间', formatStamp(ended));
    addRow('模式', attempt.mode === 'practice' ? '练习' : '考试');
    addRow('题量', `${state.order.length} 题`);

    const grid = node('div', 'answer-grid');
    for (const entry of state.order) {
      const item = state.itemMap.get(entry.qid);
      const value = attempt.answers[entry.qid];
      const cell = node('span', 'answer-cell', String(entry.index + 1));

      if (hasAnswer(entry.type, value)) {
        if (item && item.state === 'pending') cell.classList.add('is-answered');
        else if (item && item.state === 'correct') cell.classList.add('is-correct');
        else if (grade.wrong.includes(entry.qid)) cell.classList.add('is-wrong');
        else cell.classList.add('is-answered');
      }
      grid.append(cell);
    }

    const gridBlock = node('div', 'res-sheet-block');
    gridBlock.append(node('p', 'sheet-label', `答题卡 ${state.order.length}`), grid);

    sheetCard.replaceChildren(
      node('h2', 'sheet-title', '交卷信息'),
      info,
      gridBlock,
    );
  }

  /* ---- 左栏：大题导航 ---- */

  function paintRail() {
    if (!shell.railList) return;
    if (shell.rail) shell.rail.classList.remove('is-empty');
    if (shell.railHead) shell.railHead.textContent = `大题 · ${state.sections.length}`;

    const rows = state.grade.sections.map((section) => {
      const pendingMax = pendingOf(section);
      const gradedMax = Math.max(0, section.max - pendingMax);
      const row = node('div', 'res-sec');
      row.append(node('span', 'res-sec-name', section.title));
      const score = node('span', 'res-sec-score',
        gradedMax > 0 ? `${formatPoints(section.earned)} / ${formatPoints(gradedMax)}` : '—');
      if (gradedMax > 0 && section.earned / gradedMax < LOW_RATE - EPS) score.classList.add('is-low');
      if (pendingMax > 0) row.title = `待自评 ${formatPoints(pendingMax)} 分`;
      row.append(score);
      return row;
    });

    shell.railList.replaceChildren(...rows);
  }

  /* ---- 一次重算全部依赖分数的块 ---- */

  function paintScores() {
    state.grade = gradeAttempt(state.cart, state.attempt);
    state.itemMap = new Map();
    for (const section of state.grade.sections) {
      for (const item of section.items) state.itemMap.set(item.qid, item);
    }

    if (!state.alive) return;

    paintSummary(slots.summary);
    paintSections(slots.sections);
    paintTags(slots.tags);
    paintWrongs(slots.wrong);
    paintRail();
    paintSheet();

    for (const [qid, label] of state.cardScore) {
      const item = state.itemMap.get(qid);
      const max = item ? item.max : 0;
      if (!item || item.state === 'pending') {
        label.textContent = `本题 — / ${formatPoints(max)}`;
        label.classList.remove('is-full');
      } else {
        label.textContent = `本题 ${formatPoints(item.earned)} / ${formatPoints(max)}`;
        label.classList.toggle('is-full', item.earned >= max - EPS && max > 0);
      }
    }

    if (shell.status && state.attempt) {
      const seconds = state.attempt.submittedAt && state.attempt.startedAt
        ? Math.max(0, Number(state.attempt.submittedAt) - Number(state.attempt.startedAt)
          - (Number(state.attempt.pausedMs) || 0))
        : null;
      shell.status.textContent = `已交卷 · ${state.grade.wrong.length} 题错 · 用时 ${seconds == null ? '—' : formatClock(seconds)}`;
    }
  }

  const slots = {
    summary: node('div', 'res-slot'),
    self: node('div', 'res-slot'),
    sections: node('div', 'res-slot'),
    tags: node('div', 'res-slot'),
    wrong: node('div', 'res-slot'),
  };

  /* ---- 底部操作 ---- */

  function buildActions(record) {
    const actions = node('div', 'actions');

    const back = node('button', 'btn btn--secondary', '回卡槽');
    back.type = 'button';
    back.addEventListener('click', () => {
      location.hash = '#/shelf';
    });

    const again = node('button', 'btn btn--primary', '再做一遍');
    again.type = 'button';
    if (!record) {
      again.disabled = true;
      again.title = '请先把原卡带插回卡槽';
    }
    again.addEventListener('click', async () => {
      again.disabled = true;
      const startedAt = Date.now();
      const minutes = record && record.data ? Number(record.data.duration) : NaN;
      const deadline = state.attempt.mode === 'exam' && Number.isFinite(minutes) && minutes > 0
        ? startedAt + minutes * 60000
        : null;

      const order = Array.isArray(state.attempt.order) ? state.attempt.order.slice() : [];
      const fresh = {
        id: `att-${randomToken(8)}`,
        cartId: state.attempt.cartId,
        mode: state.attempt.mode,
        startedAt,
        deadline,
        submittedAt: null,
        status: 'active',
        order,
        cursor: order.length > 0 ? order[0] : '',
        answers: {},
        flags: [],
        self: {},
        ...(isShuffleOptionsEnabled() && record && record.data
          ? { cartSnapshot: shuffleCartOptions(record.data) }
          : {}),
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

    const drill = node('button', 'link', '打开错题本');
    drill.type = 'button';
    drill.addEventListener('click', () => { location.hash = '#/wrong'; });

    actions.append(back, again, drill);
    return actions;
  }

  /* ---- 启动 ---- */

  async function boot() {
    let attempt;
    try {
      attempt = await db.get('attempts', attemptId);
    } catch (err) {
      console.error('[result] 读作答记录失败', err);
      attempt = null;
    }
    if (!state.alive) return;

    if (!attempt) {
      const fail = node('section', 'fail');
      fail.append(node('p', 'fail-label', '找不到这次作答记录'));
      fail.append(node('p', 'pending-text', `attemptId：${attemptId || '（空）'}`));
      el.replaceChildren(head, fail);
      return;
    }

    if (attempt.status !== 'submitted') {
      el.replaceChildren(head, node('p', 'pending-text', '这份作答还没有交卷，请从卡槽继续。'));
      return;
    }

    state.attempt = attempt;
    if (!state.attempt.answers || typeof state.attempt.answers !== 'object') state.attempt.answers = {};
    if (!state.attempt.self || typeof state.attempt.self !== 'object') state.attempt.self = {};
    state.lastSelf = JSON.parse(JSON.stringify(state.attempt.self));

    let record = null;
    try {
      record = await db.get('cartridges', attempt.cartId);
    } catch (err) {
      console.warn('[result] 读卡带失败', err);
    }
    if (!state.alive) return;

    if ((!record || !record.data) && !attempt.cartSnapshot) {
      const fail = node('section', 'fail');
      fail.append(node('p', 'fail-label', '卡带不在卡槽里，判不了分'));
      fail.append(node('p', 'pending-text', `cartId：${attempt.cartId}（重新插卡后成绩会回来）`));
      el.replaceChildren(head, fail);
      return;
    }

    state.cart = attempt.cartSnapshot || record.data;
    buildIndex(state.cart);

    const title = typeof state.cart.title === 'string' && state.cart.title.trim() !== ''
      ? state.cart.title
      : attempt.cartId;

    head.replaceChildren(
      node('h1', 'page-title', title),
      node('p', 'page-meta', attempt.mode === 'practice' ? '已交卷 · 练习' : '已交卷 · 考试'),
    );

    // 自评卡建成后不再重建，只改分数标签
    const selfWrap = node('div', 'res-self');
    for (const entry of state.order) {
      if (SUBJECTIVE.has(entry.type)) selfWrap.append(buildSelfCard(entry));
    }
    slots.self.replaceChildren(selfWrap);

    if (shell.hint) shell.hint.textContent = '点错题行展开解析';

    el.replaceChildren(
      head,
      slots.summary,
      slots.self,
      slots.sections,
      slots.tags,
      slots.wrong,
      buildActions(record),
    );

    paintScores();
    await syncWrong();
  }

  function onVisibility() {
    if (document.visibilityState === 'hidden') flushSave();
  }

  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('pagehide', flushSave);

  boot().catch((err) => {
    console.error('[result] 启动失败', err);
    if (!state.alive) return;
    el.replaceChildren(head, node('p', 'pending-text', '成绩页打不开，看控制台。'));
  });

  return function cleanup() {
    state.alive = false;
    window.clearTimeout(state.saveTimer);
    flushSave();

    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('pagehide', flushSave);

    document.body.classList.remove('result-mode');
    if (sheetCard.parentNode) sheetCard.remove();

    if (shell.railList) shell.railList.replaceChildren();
    if (shell.railHead) shell.railHead.textContent = before.railHead || '卡带 · 0';
    if (shell.status) shell.status.textContent = before.status || '就绪';
    if (shell.hint) shell.hint.textContent = before.hint || '';
  };
}

export default resultView;
