// ============================================================================
// views/wrong.js —— 错题本（M4）
//
// 路由：#/wrong
//
// 数据：wrong 表，key = `${cartId}::${qid}`，
//       值 { key, cartId, qid, tags, times, lastAt, lastAnswer }（M3 定的形状，不动）。
// 口径：D-05 —— 跨卷归堆、按知识点聚合。
//
// 三栏：
//   左 rail 200 = 知识点聚合（全部 + 每个 tag：错 N 题 / 累计 M 次，按累计降序）
//   中 main ≤680 = 筛选行 + 错题卡（题号 / 来源卷 / 错次 / 题干 3 行 / 你的答案 + 正确答案
//                  / 解析折叠 / 删单条 + 去原卷）+ 每 20 条「加载更多」
//   右 sheet 240 = 重练面板（选中范围 / 开始重练 / 说明 / 按知识点删 / 清空这本册子）
//
// 重练：把当前筛选范围内的错题按题型拼成一张临时卡带 id=drill-live，写进 cartridges
// （同 id 覆盖），跳 #/exam/drill-live?mode=practice。它不进卡槽（shelf.js 过滤 drill- 前缀），
// exam.js 建出的 attempt 带 isDrill:true，result.js 不往 wrong / 统计里写。
//
// 卡带内容是外部数据：题干走 textContent，解析走 md.js，零 HTML 字符串注入。
// 删除全部用内联确认条，不碰 window.confirm。
// ============================================================================

import { db } from '../db.js';
import { questionPoints } from '../cart-rules.mjs';
import { renderMarkdown } from '../md.js';
import { downloadText } from '../download.js';

const PAGE_SIZE = 20;
const JUMP_KEY = 'overload.jumpTo';

const TYPE_ORDER = ['single', 'multi', 'fill', 'judge', 'short', 'codefill', 'codewrite'];
const TYPE_LABEL = {
  single: '选择题',
  multi: '多选题',
  fill: '填空题',
  judge: '判断题',
  short: '简答题',
  codefill: '程序填空',
  codewrite: '程序改写',
};
const ORDINALS = ['一', '二', '三', '四', '五', '六', '七'];

/** 造元素：文本一律 textContent */
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

const num = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const hasText = (value) => typeof value === 'string' && value.trim() !== '';

/** 题干压成一行给卡片用：去 markdown 记号、填空占位换成 ____ */
function stemText(raw) {
  if (typeof raw !== 'string' || raw.trim() === '') return '';
  return raw
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line
      .replace(/^#{1,6}\s*/, '')
      .replace(/^>\s?/, '')
      .replace(/^\s*[-*+]\s+/, '')
      .replace(/^\s*\d+[.)]\s+/, ''))
    .join(' ')
    .replace(/\{\{\}\}/g, '____')
    .replace(/`+/g, '')
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 作答值 → 一行可读文字；空作答返回空串 */
function formatGiven(entry, value) {
  if (!entry) return '';
  const question = entry.question;

  switch (entry.type) {
    case 'single':
      return hasText(value) ? String(value).trim() : '';

    case 'multi':
      if (Array.isArray(value)) return value.filter(hasText).join('、');
      return hasText(value) ? String(value) : '';

    case 'judge':
      return typeof value === 'boolean' ? (value ? '正确' : '错误') : '';

    case 'fill': {
      const blanks = Array.isArray(question.blanks) ? question.blanks : [];
      const given = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
      const used = blanks.some((blank, index) => hasText(given[`b${index}`]));
      if (!used) return '';
      return blanks
        .map((blank, index) => `${index + 1}. ${hasText(given[`b${index}`]) ? given[`b${index}`] : '—'}`)
        .join('　');
    }

    case 'codefill': {
      const slots = Array.isArray(question.slots) ? question.slots : [];
      const given = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
      const used = slots.some((slot) => hasText(given[String(slot.mark)]));
      if (!used) return '';
      return slots
        .map((slot) => {
          const mark = String(slot.mark);
          return `${mark} ${hasText(given[mark]) ? given[mark] : '—'}`;
        })
        .join('　');
    }

    default:
      return hasText(value) ? String(value) : '';
  }
}

/** 一行展示用：去掉粗体 / 反引号记号（卡带答案是 markdown 原文） */
function inlinePlain(text) {
  return String(text).replace(/`+/g, '').replace(/\*\*/g, '').trim();
}

/** 正确答案：客观题给标准答案，主观题给参考答案 */
function formatExpected(entry) {
  const question = entry.question;

  switch (entry.type) {
    case 'single':
      return hasText(question.answer) ? String(question.answer).trim() : '';

    case 'multi':
      if (Array.isArray(question.answer)) return question.answer.join('、');
      return hasText(question.answer) ? String(question.answer) : '';

    case 'judge':
      return typeof question.answer === 'boolean' ? (question.answer ? '正确' : '错误') : '';

    case 'fill': {
      const blanks = Array.isArray(question.blanks) ? question.blanks : [];
      return blanks
        .map((blank, index) => {
          const accept = blank && Array.isArray(blank.accept) ? blank.accept : [];
          return `${index + 1}. ${accept[0] != null ? accept[0] : '—'}`;
        })
        .join('　');
    }

    case 'codefill': {
      const slots = Array.isArray(question.slots) ? question.slots : [];
      return slots
        .map((slot) => {
          const accept = slot && Array.isArray(slot.accept) ? slot.accept : [];
          return `${slot.mark} ${accept[0] != null ? accept[0] : '—'}`;
        })
        .join('　');
    }

    default:
      return hasText(question.answer) ? inlinePlain(question.answer) : '';
  }
}

const SUBJECTIVE = new Set(['short', 'codewrite']);

export function wrongView(el) {
  const shell = {
    rail: document.getElementById('rail'),
    railHead: document.getElementById('rail-head'),
    railList: document.getElementById('rail-list'),
    sheet: document.getElementById('sheet'),
    status: document.getElementById('status'),
    hint: document.getElementById('hint'),
    toast: document.getElementById('toast'),
    drawer: document.getElementById('drawer-btn'),
  };

  const before = {
    railHead: shell.railHead ? shell.railHead.textContent : '',
    railClass: shell.rail ? shell.rail.className : '',
    status: shell.status ? shell.status.textContent : '',
    hint: shell.hint ? shell.hint.textContent : '',
    drawer: shell.drawer ? shell.drawer.textContent : '',
  };

  const state = {
    alive: true,
    rows: [],
    carts: new Map(),
    indexCache: new Map(),
    filter: null,
    limit: PAGE_SIZE,
    openStem: new Set(),
    openExplain: new Set(),
    confirm: null, // { kind: 'one', key } | { kind: 'tag' } | { kind: 'all' }
    drilling: false,
    toastTimer: 0,
  };

  document.body.classList.add('wrong-mode');
  const sheetCard = node('div', 'wrong-sheet');
  if (shell.sheet) shell.sheet.append(sheetCard);

  const head = node('header', 'page-head');
  head.append(node('h1', 'page-title', '错题本'));
  head.append(node('p', 'page-meta', '读取错题…'));
  const filterRow = node('div', 'wrong-filter');
  const listSlot = node('div', 'wrong-slot');
  const moreSlot = node('div', 'wrong-more');

  el.replaceChildren(head, filterRow, listSlot, moreSlot);

  /* ---- 提示条 ---- */

  function toast(message, duration = 2600) {
    if (!shell.toast) return;
    shell.toast.textContent = message;
    shell.toast.hidden = false;
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => {
      shell.toast.hidden = true;
    }, duration);
  }

  /* ---- 索引：cartId → qid → { question, type, no, cartTitle, subject } ---- */

  function indexOf(cartId) {
    if (state.indexCache.has(cartId)) return state.indexCache.get(cartId);

    const record = state.carts.get(cartId);
    const map = new Map();
    const data = record && record.data;
    let no = 0;

    if (data && Array.isArray(data.sections)) {
      for (const section of data.sections) {
        const questions = section && Array.isArray(section.questions) ? section.questions : [];
        for (const question of questions) {
          no += 1;
          const qid = String(question && question.id != null ? question.id : '');
          map.set(qid, {
            question,
            type: String(section.type || ''),
            no,
            cartTitle: String(data.title || record.id || cartId),
            subject: String(data.subject || ''),
          });
        }
      }
    }

    state.indexCache.set(cartId, map);
    return map;
  }

  function entryOf(row) {
    return indexOf(String(row.cartId || '')).get(String(row.qid || '')) || null;
  }

  /* ---- 聚合 ---- */

  const tagsOf = (row) => (Array.isArray(row.tags) ? row.tags.filter(hasText) : []);

  function tagRows() {
    const map = new Map();

    for (const row of state.rows) {
      const times = num(row.times);
      for (const tag of tagsOf(row)) {
        const cell = map.get(tag) || { tag, count: 0, times: 0 };
        cell.count += 1;
        cell.times += times;
        map.set(tag, cell);
      }
    }

    return [...map.values()].sort((a, b) => b.times - a.times
      || b.count - a.count
      || a.tag.localeCompare(b.tag, 'zh-Hans-CN'));
  }

  function totalTimes() {
    return state.rows.reduce((sum, row) => sum + num(row.times), 0);
  }

  function scopeRows() {
    if (!state.filter) return state.rows;
    return state.rows.filter((row) => tagsOf(row).includes(state.filter));
  }

  function scopeLabel() {
    return state.filter || '全部';
  }

  /* ---- 左栏：知识点 ---- */

  function paintRail() {
    if (!shell.railList) return;
    if (shell.rail) {
      shell.rail.classList.remove('is-empty');
    }
    if (shell.railHead) shell.railHead.textContent = `知识点 · ${tagRows().length}`;

    const all = node('div', state.filter ? 'wrong-tag' : 'wrong-tag is-current');
    all.setAttribute('role', 'option');
    all.setAttribute('aria-selected', String(!state.filter));
    all.dataset.tag = '';
    all.append(node('span', 'wrong-tag-name', '全部'));
    all.append(node('span', 'wrong-tag-meta', `${state.rows.length} 题 · 累计 ${totalTimes()} 次`));

    const rows = tagRows().map((cell) => {
      const current = state.filter === cell.tag;
      const row = node('div', current ? 'wrong-tag is-current' : 'wrong-tag');
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(current));
      row.dataset.tag = cell.tag;
      row.append(node('span', 'wrong-tag-name', cell.tag));
      row.append(node('span', 'wrong-tag-meta', `错 ${cell.count} 题 / 累计 ${cell.times} 次`));
      return row;
    });

    shell.railList.replaceChildren(all, ...rows);
  }

  function onRailClick(event) {
    const target = event.target;
    const row = target && typeof target.closest === 'function' ? target.closest('.wrong-tag') : null;
    if (!row || !shell.railList || !shell.railList.contains(row)) return;

    const tag = row.dataset.tag ? String(row.dataset.tag) : null;
    selectFilter(tag);
  }

  function selectFilter(tag) {
    const next = tag && tagRows().some((cell) => cell.tag === tag) ? tag : null;
    if (state.filter === next) return;
    state.filter = next;
    state.limit = PAGE_SIZE;
    state.confirm = null;
    paintRail();
    paintMain();
    paintSheet();
    if (el.scrollTop) el.scrollTop = 0;
  }

  /* ---- 主区 ---- */

  function paintHead(scope) {
    head.replaceChildren(
      node('h1', 'page-title', '错题本'),
      node('p', 'page-meta', `${tagRows().length} 个知识点 · ${state.rows.length} 题`)
    );

    filterRow.replaceChildren(
      node('p', 'wrong-filter-text', `当前筛选：${scopeLabel()} · ${scope.length} 题`)
    );

    if (state.filter) {
      const clear = node('button', 'link wrong-filter-clear', '清空筛选');
      clear.type = 'button';
      clear.addEventListener('click', () => selectFilter(null));
      filterRow.append(clear);
    }
  }

  function buildAnswerRow(label, value, modifier) {
    const row = node('div', 'wrong-answer-row');
    row.append(node('span', 'wrong-answer-label', label));
    row.append(node('span', modifier ? `wrong-answer-value ${modifier}` : 'wrong-answer-value',
      value || '（未作答）'));
    return row;
  }

  function buildCard(row) {
    const key = String(row.key || '');
    const entry = entryOf(row);
    const times = num(row.times);

    const card = node('section', 'wrong-card');
    card.dataset.key = key;

    /* 第一行：题号 + 来源卷名 + 错 N 次 */
    const headLine = node('div', 'wrong-card-head');
    headLine.append(node('span', 'wrong-no', entry ? String(entry.no) : '—'));
    headLine.append(node('span', 'wrong-source',
      entry ? entry.cartTitle : `${row.cartId || '未知卡带'} · 原卷不在卡槽`));
    headLine.append(node('span', 'wrong-times', `错 ${times} 次`));
    card.append(headLine);

    /* 知识点标签 */
    if (entry && Array.isArray(entry.question.tags) && entry.question.tags.length > 0) {
      const tagRow = node('div', 'review-tags');
      for (const t of entry.question.tags.filter(Boolean)) {
        tagRow.append(node('span', 'review-tag', String(t)));
      }
      if (tagRow.childNodes.length) card.append(tagRow);
    }

    /* 题干：16px 最多 3 行，点开收起 */
    const openStem = state.openStem.has(key);
    const stem = node('button', openStem ? 'wrong-stem is-open' : 'wrong-stem',
      entry ? (stemText(entry.question.stem) || '（这道题没有题干）') : '（原卷不在卡槽，题干读不到）');
    stem.type = 'button';
    stem.setAttribute('aria-expanded', String(openStem));
    stem.addEventListener('click', () => {
      if (state.openStem.has(key)) state.openStem.delete(key);
      else state.openStem.add(key);
      paintMain();
    });
    card.append(stem);

    /* 选择题完整选项对照 */
    if (entry && (entry.type === 'single' || entry.type === 'multi') && Array.isArray(entry.question.options) && entry.question.options.length > 0) {
      const letters = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
      const chosenSet = new Set(
        Array.isArray(row.lastAnswer)
          ? row.lastAnswer.map((x) => String(x).toUpperCase())
          : (row.lastAnswer ? [String(row.lastAnswer).toUpperCase()] : [])
      );
      const rightSet = new Set(
        Array.isArray(entry.question.answer)
          ? entry.question.answer.map((x) => String(x).toUpperCase())
          : (entry.question.answer ? [String(entry.question.answer).toUpperCase()] : [])
      );
      const optList = node('ul', 'review-options');
      entry.question.options.forEach((rawOpt, idx) => {
        const optKey = letters[idx] || String(idx + 1);
        const text = typeof rawOpt === 'string' ? rawOpt : String(rawOpt && rawOpt.text != null ? rawOpt.text : '');
        const isRight = rightSet.has(optKey);
        const isChosen = chosenSet.has(optKey);
        let cls = 'review-opt';
        if (isRight) cls += ' is-right';
        else if (isChosen) cls += ' is-wrong';
        const li = node('li', cls);
        li.append(node('span', 'review-opt-key', optKey));
        const bodySpan = node('span', 'review-opt-text');
        bodySpan.append(renderMarkdown(text, { inline: true }));
        li.append(bodySpan);
        if (isRight && isChosen) li.append(node('span', 'review-opt-badge is-right', '已选 · 正确'));
        else if (isRight) li.append(node('span', 'review-opt-badge is-right', '正确答案'));
        else if (isChosen) li.append(node('span', 'review-opt-badge is-wrong', '你的误选'));
        optList.append(li);
      });
      card.append(optList);
    }

    /* 你的答案 / 正确答案（主观题给参考答案） */
    if (entry) {
      const answers = node('div', 'wrong-answers');
      const given = formatGiven(entry, row.lastAnswer);
      answers.append(buildAnswerRow('你的答案', given, 'is-given'));

      const expected = formatExpected(entry);
      if (SUBJECTIVE.has(entry.type)) {
        if (expected) answers.append(buildAnswerRow('参考答案', expected, 'is-expected'));
      } else {
        answers.append(buildAnswerRow('正确答案', expected, 'is-expected'));
      }
      card.append(answers);
    }

    /* 解析：折叠按钮 + md.js 渲染 */
    if (entry) {
      const openExplain = state.openExplain.has(key);
      const toggle = node('button', 'link wrong-explain-toggle', openExplain ? '收起解析' : '解析');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', String(openExplain));
      toggle.addEventListener('click', () => {
        if (state.openExplain.has(key)) state.openExplain.delete(key);
        else state.openExplain.add(key);
        paintMain();
      });
      card.append(toggle);

      if (openExplain) {
        const question = entry.question;
        const explain = hasText(question.explain) ? question.explain.trim() : '';
        const answer = hasText(question.answer) ? question.answer.trim() : '';
        const body = node('div', 'q-ref-body wrong-explain');
        body.append(renderMarkdown(explain || answer || '（卡带没给解析）'));
        card.append(body);
      }
    }

    /* 页脚：删单条 / 去原卷（删除走内联确认条） */
    const foot = node('div', 'wrong-foot');

    if (state.confirm && state.confirm.kind === 'one' && state.confirm.key === key) {
      const bar = node('div', 'wrong-confirm');
      bar.append(node('p', 'wrong-confirm-text', '从这本册子里删掉这题？'));

      const yes = node('button', 'btn btn--secondary btn--compact', '删掉');
      yes.type = 'button';
      yes.addEventListener('click', () => deleteKeys([key]));

      const no = node('button', 'link', '取消');
      no.type = 'button';
      no.addEventListener('click', () => {
        state.confirm = null;
        paintMain();
      });

      bar.append(yes, no);
      foot.append(bar);
    } else {
      const mastered = node('button', 'btn btn--secondary btn--compact wrong-mastered-btn', '✓ 标为已掌握');
      mastered.type = 'button';
      mastered.title = '一键移出错题本';
      mastered.addEventListener('click', () => {
        deleteKeys([key]);
      });

      const remove = node('button', 'link', '删除');
      remove.type = 'button';
      remove.addEventListener('click', () => {
        state.confirm = { kind: 'one', key };
        paintMain();
      });

      const source = node('button', 'link', '去原卷');
      source.type = 'button';
      source.disabled = !entry;
      if (!entry) source.title = '原卷不在卡槽里';
      source.addEventListener('click', () => goSource(row, entry));

      foot.append(mastered, remove, source);
    }

    card.append(foot);
    return card;
  }

  function paintMain() {
    if (!state.alive) return;

    const scope = scopeRows();
    paintHead(scope);

    if (state.rows.length === 0) {
      const empty = node('section', 'wrong-empty');
      empty.append(node('p', 'empty-label', '错题本是空的'));
      empty.append(node('p', 'pending-text', '交卷后答错的题会自己进来，按知识点归堆。'));
      listSlot.replaceChildren(empty);
      moreSlot.replaceChildren();
      return;
    }

    if (scope.length === 0) {
      const empty = node('section', 'wrong-empty');
      empty.append(node('p', 'empty-label', `「${scopeLabel()}」下没有错题`));
      empty.append(node('p', 'pending-text', '可能刚被删掉，点「清空筛选」回到全部。'));
      listSlot.replaceChildren(empty);
      moreSlot.replaceChildren();
      return;
    }

    const shown = scope.slice(0, state.limit);
    const list = node('ul', 'wrong-list');
    for (const row of shown) {
      const item = document.createElement('li');
      item.append(buildCard(row));
      list.append(item);
    }
    listSlot.replaceChildren(list);

    if (scope.length > shown.length) {
      const more = node('button', 'btn btn--secondary', `加载更多（还有 ${scope.length - shown.length} 题）`);
      more.type = 'button';
      more.addEventListener('click', () => {
        state.limit += PAGE_SIZE;
        paintMain();
      });
      moreSlot.replaceChildren(more);
    } else {
      moreSlot.replaceChildren();
    }
  }

  /* ---- 右栏：重练面板 ---- */

  function buildConfirmBar(text, yesLabel, onYes) {
    const bar = node('div', 'wrong-sheet-confirm');
    bar.append(node('p', 'wrong-confirm-text', text));

    const yes = node('button', 'btn btn--secondary btn--compact', yesLabel);
    yes.type = 'button';
    yes.addEventListener('click', onYes);

    const no = node('button', 'link', '取消');
    no.type = 'button';
    no.addEventListener('click', () => {
      state.confirm = null;
      paintSheet();
    });

    bar.append(yes, no);
    return bar;
  }

  function paintSheet() {
    const scope = scopeRows();

    const label = node('p', 'sheet-label', '选中范围');
    const scopeText = node('p', 'wrong-scope-text', `${scopeLabel()} · ${scope.length} 题`);

    const drill = node('button', 'btn btn--primary btn--block', '开始重练');
    drill.type = 'button';
    drill.disabled = scope.length === 0 || state.drilling;
    drill.setAttribute('aria-disabled', String(drill.disabled));
    drill.addEventListener('click', startDrill);

    const note = node('p', 'wrong-note', '重练只包含错题，不计入成绩。');

    const manage = node('div', 'wrong-manage');

    if (scope.length > 0) {
      const exportButton = node('button', 'link', '导出当前范围为 Markdown');
      exportButton.type = 'button';
      exportButton.addEventListener('click', () => {
        const lines = [`# 错题本 · ${scopeLabel()}`, ''];
        for (const row of scope) {
          const entry = entryOf(row);
          lines.push(`## ${entry ? `${entry.cartTitle} · 第 ${entry.no} 题` : row.key}`, '');
          if (!entry) {
            lines.push('原卷不在卡槽，插回原卷后可查看题目。', '');
            continue;
          }
          const question = entry.question;
          lines.push(String(question.stem || ''), '');
          for (const [index, option] of (question.options || []).entries()) {
            lines.push(`- ${String.fromCharCode(65 + index)}. ${option}`);
          }
          if (question.code || question.given) {
            lines.push('', ...String(question.code || question.given).split('\n').map((line) => '    ' + line));
          }
          lines.push('', `- 你的答案：${formatGiven(entry, row.lastAnswer) || '未作答'}`,
            `- ${SUBJECTIVE.has(entry.type) ? '参考答案' : '正确答案'}：${formatExpected(entry) || '未提供'}`,
            `- 知识点：${tagsOf(row).join('、') || '无'}`, `- 错误次数：${num(row.times)}`);
          if (hasText(question.explain)) lines.push('', '**解析**', '', question.explain);
          lines.push('');
        }
        downloadText('OVERLOAD-错题本.md', lines.join('\n'), 'text/markdown;charset=utf-8');
      });
      manage.append(exportButton);
    }

    if (state.filter && scope.length > 0) {
      const removeTag = node('button', 'link', `删掉「${state.filter}」下的 ${scope.length} 题`);
      removeTag.type = 'button';
      removeTag.addEventListener('click', () => {
        state.confirm = { kind: 'tag' };
        paintSheet();
      });
      manage.append(removeTag);
    }

    if (state.rows.length > 0) {
      const clearAll = node('button', 'link', '清空这本册子');
      clearAll.type = 'button';
      clearAll.addEventListener('click', () => {
        state.confirm = { kind: 'all' };
        paintSheet();
      });
      manage.append(clearAll);
    }

    const blocks = [
      node('h2', 'sheet-title', '重练'),
      label,
      scopeText,
      drill,
      note,
    ];

    if (manage.childElementCount > 0) blocks.push(node('div', 'sheet-rule'), manage);

    if (state.confirm && state.confirm.kind === 'tag') {
      blocks.push(buildConfirmBar(
        `删掉「${state.filter}」下的 ${scope.length} 题？`,
        '删掉',
        () => deleteByTag(state.filter)
      ));
    } else if (state.confirm && state.confirm.kind === 'all') {
      blocks.push(buildConfirmBar(
        `清空全部 ${state.rows.length} 题？`,
        '清空',
        deleteAll
      ));
    }

    sheetCard.replaceChildren(...blocks);
  }

  /* ---- 删除 ---- */

  function afterDelete(removedKeys) {
    const gone = new Set(removedKeys);
    state.rows = state.rows.filter((row) => !gone.has(String(row.key || '')));
    for (const key of gone) {
      state.openStem.delete(key);
      state.openExplain.delete(key);
    }
    state.confirm = null;
    state.limit = Math.max(PAGE_SIZE, Math.min(state.limit, state.rows.length || PAGE_SIZE));

    if (state.filter && !tagRows().some((cell) => cell.tag === state.filter)) {
      state.filter = null;
    }

    paintRail();
    paintMain();
    paintSheet();
  }

  async function deleteKeys(keys) {
    const list = keys.filter((key) => typeof key === 'string' && key !== '');
    if (list.length === 0) return;

    try {
      await db.tx('wrong', 'readwrite', ({ store }) => {
        const wrongStore = store('wrong');
        for (const key of list) wrongStore.delete(key);
      });
    } catch (err) {
      console.error('[wrong] 删除失败', err);
      toast('删不掉，检查本机存储');
      return;
    }

    afterDelete(list);
    toast(list.length === 1 ? '已删掉这一题' : `已删掉 ${list.length} 题`);
  }

  async function deleteByTag(tag) {
    const keys = state.rows
      .filter((row) => tagsOf(row).includes(tag))
      .map((row) => String(row.key || ''))
      .filter(Boolean);
    if (keys.length === 0) return;
    await deleteKeys(keys);
  }

  async function deleteAll() {
    try {
      await db.clear('wrong');
    } catch (err) {
      console.error('[wrong] 清空失败', err);
      toast('清空失败，检查本机存储');
      return;
    }
    state.filter = null;
    afterDelete(state.rows.map((row) => String(row.key || '')));
    toast('错题本已清空');
  }

  /* ---- 去原卷 ---- */

  function goSource(row, entry) {
    if (!entry) {
      toast('原卷不在卡槽里，先插卡。');
      return;
    }
    try {
      sessionStorage.setItem(JUMP_KEY, JSON.stringify({
        cartId: String(row.cartId || ''),
        qid: String(row.qid || ''),
      }));
    } catch (err) {
      console.warn('[wrong] 记录跳转目标失败', err);
    }
    location.hash = `#/exam/${encodeURIComponent(String(row.cartId || ''))}?mode=practice`;
  }

  /* ---- 重练：当前筛选范围 → 临时卡带 drill-live ---- */

  function buildDrillCart(scope) {
    const buckets = new Map(TYPE_ORDER.map((type) => [type, []]));
    const subjects = new Set();
    let totalScore = 0;

    for (const row of scope) {
      const entry = entryOf(row);
      if (!entry || !buckets.has(entry.type)) continue;

      let question;
      try {
        question = JSON.parse(JSON.stringify(entry.question));
      } catch (err) {
        continue;
      }

      question.id = String(row.key); // cartId::qid，跨卷也不重
      buckets.get(entry.type).push(question);
      totalScore += Number(questionPoints(question, entry.type)) || 0;
      if (entry.subject.trim() !== '') subjects.add(entry.subject.trim());
    }

    const sections = [];
    let count = 0;

    for (const type of TYPE_ORDER) {
      const questions = buckets.get(type);
      if (questions.length === 0) continue;
      sections.push({
        id: `drill-${sections.length + 1}`,
        type,
        title: `${ORDINALS[sections.length] || String(sections.length + 1)}、${TYPE_LABEL[type] || type}`,
        questions,
      });
      count += questions.length;
    }

    if (sections.length === 0) return null;

    return {
      count,
      totalScore: Math.round(totalScore * 100) / 100,
      cart: {
        format: 'overload-cartridge/1',
        id: '',
        title: `错题重练 · ${count} 题`,
        subject: [...subjects].join('、') || '错题重练',
        duration: Math.max(10, count * 2),
        totalScore: Math.round(totalScore * 100) / 100,
        sections,
      },
    };
  }

  async function startDrill() {
    if (state.drilling) return;

    const built = buildDrillCart(scopeRows());
    if (!built) {
      toast('这批错题的原卷都不在卡槽里，没法重练。');
      return;
    }

    state.drilling = true;
    paintSheet();

    const data = built.cart;
    const drillId = `drill-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    data.id = drillId;
    const record = {
      id: drillId,
      meta: {
        title: data.title,
        subject: data.subject,
        questions: built.count,
        totalScore: data.totalScore,
        duration: data.duration,
      },
      data,
      source: 'drill:wrong',
      installedAt: new Date().toISOString(),
    };

    try {
      await db.put('cartridges', record);
    } catch (err) {
      console.error('[wrong] 写重练卡带失败', err);
      state.drilling = false;
      paintSheet();
      toast('拼卡带失败，检查本机存储');
      return;
    }

    if (!state.alive) return;
    state.drilling = false;
    location.hash = `#/exam/${drillId}?mode=practice`;
  }

  /* ---- 状态栏 ---- */

  function paintStatus() {
    if (shell.status) shell.status.textContent = `错题本 · ${state.rows.length} 题 · 累计 ${totalTimes()} 次`;
    if (shell.hint) shell.hint.textContent = '点知识点筛选 · 重练只做错题，不计入成绩';
    if (shell.drawer) shell.drawer.textContent = '答题卡';
  }

  /* ---- 启动 ---- */

  async function load() {
    let rows = [];
    let carts = [];

    try {
      [rows, carts] = await Promise.all([db.all('wrong'), db.all('cartridges')]);
    } catch (err) {
      console.error('[wrong] 读库失败', err);
      if (!state.alive) return;
      const fail = node('section', 'wrong-empty');
      fail.append(node('p', 'empty-label', '读不到错题'));
      fail.append(node('p', 'pending-text', '本机存储打不开，检查浏览器是否禁用了 IndexedDB。'));
      listSlot.replaceChildren(fail);
      head.replaceChildren(node('h1', 'page-title', '错题本'), node('p', 'page-meta', '存储不可用'));
      filterRow.replaceChildren();
      moreSlot.replaceChildren();
      return;
    }

    if (!state.alive) return;

    state.carts = new Map(
      (Array.isArray(carts) ? carts : [])
        .filter((record) => record && typeof record.id === 'string')
        .map((record) => [record.id, record])
    );

    state.rows = (Array.isArray(rows) ? rows : [])
      .filter((row) => row && typeof row.key === 'string' && row.key !== '')
      .sort((a, b) => num(b.lastAt) - num(a.lastAt)
        || String(a.key).localeCompare(String(b.key)));

    paintRail();
    paintMain();
    paintSheet();
    paintStatus();
  }

  if (shell.railList) shell.railList.addEventListener('click', onRailClick);

  load().catch((err) => {
    console.error('[wrong] 启动失败', err);
    if (!state.alive) return;
    el.replaceChildren(node('p', 'pending-text', '错题本打不开，看控制台。'));
  });

  return function cleanup() {
    state.alive = false;
    window.clearTimeout(state.toastTimer);

    if (shell.railList) shell.railList.removeEventListener('click', onRailClick);
    if (shell.railList) shell.railList.replaceChildren();
    if (shell.railHead) shell.railHead.textContent = before.railHead || '卡带 · 0';
    if (shell.rail) shell.rail.className = before.railClass || 'rail';

    if (sheetCard.parentNode) sheetCard.remove();

    document.body.classList.remove('wrong-mode');
    if (shell.status) shell.status.textContent = before.status || '就绪';
    if (shell.hint) shell.hint.textContent = before.hint || '';
    if (shell.drawer) shell.drawer.textContent = before.drawer || '答题卡 0/0';
    if (shell.toast) shell.toast.hidden = true;
  };
}

export default wrongView;
