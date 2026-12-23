// ============================================================================
// views/study.js —— 背题 / 速览模式（直出题干、标准答案与解析，支持一键遮罩自测）
// 路由：#/study/:cartId
// ============================================================================

import { db } from '../db.js';
import { questionPoints } from '../cart-rules.mjs';
import { renderMarkdown } from '../md.js';

const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

function formatPoints(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return Number.isInteger(num) ? String(num) : String(Math.round(num * 100) / 100);
}

/** 把填空题 stem 里的 {{}} 替换成答案胶囊（或遮罩占位） */
function renderFillStem(stem, blanks, showAnswer) {
  const frag = renderMarkdown(stem || '');
  const walker = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT);
  const hits = [];
  while (walker.nextNode()) {
    const text = walker.currentNode;
    if (text.nodeValue && text.nodeValue.includes('{{}}')) hits.push(text);
  }
  let idx = 0;
  for (const text of hits) {
    const parts = text.nodeValue.split('{{}}');
    const holder = document.createDocumentFragment();
    parts.forEach((part, i) => {
      if (i > 0) {
        const blank = blanks[idx];
        const accept = blank && Array.isArray(blank.accept) ? blank.accept : [];
        const ans = accept[0] != null ? String(accept[0]) : '—';
        holder.append(node('span', showAnswer ? 'study-blank is-shown' : 'study-blank is-masked',
          showAnswer ? ans : '______'));
        idx += 1;
      }
      if (part) holder.append(document.createTextNode(part));
    });
    text.replaceWith(holder);
  }
  return frag;
}

export function studyView(el, params) {
  const cartId = String(params && params.cartId ? params.cartId : '').split('?')[0];
  let alive = true;

  const shell = {
    rail: document.getElementById('rail'),
    railHead: document.getElementById('rail-head'),
    railList: document.getElementById('rail-list'),
    sheet: document.getElementById('sheet'),
    status: document.getElementById('status'),
    hint: document.getElementById('hint'),
    drawer: document.getElementById('drawer-btn'),
  };

  const before = {
    railHead: shell.railHead ? shell.railHead.textContent : '',
    status: shell.status ? shell.status.textContent : '',
    hint: shell.hint ? shell.hint.textContent : '',
    drawer: shell.drawer ? shell.drawer.textContent : '',
  };

  const state = {
    cart: null,
    sections: [],
    entries: [],
    sectionFilter: 'all',
    maskAnswers: false,
    revealed: new Set(),
    query: '',
  };

  document.body.classList.add('study-mode');
  const studySheet = node('section', 'study-sheet');
  if (shell.sheet) shell.sheet.append(studySheet);
  if (shell.drawer) shell.drawer.textContent = '题目索引';

  function setDrawer(open) {
    if (open) document.body.dataset.drawer = 'open';
    else delete document.body.dataset.drawer;
    if (shell.drawer) shell.drawer.setAttribute('aria-expanded', String(Boolean(open)));
  }
  function onDrawerClick() {
    setDrawer(document.body.dataset.drawer !== 'open');
  }
  if (shell.drawer) shell.drawer.addEventListener('click', onDrawerClick);

  function visibleEntries() {
    const q = state.query.trim().toLocaleLowerCase();
    return state.entries.filter((entry) => {
      if (state.sectionFilter !== 'all' && entry.sectionId !== state.sectionFilter) return false;
      if (!q) return true;
      const hay = [
        entry.question.stem || '',
        ...(Array.isArray(entry.question.tags) ? entry.question.tags : []),
        entry.question.explain || '',
      ].join(' ').toLocaleLowerCase();
      return hay.includes(q);
    });
  }

  function paintRail() {
    if (!shell.rail || !shell.railList) return;
    shell.rail.classList.remove('is-empty');
    if (shell.railHead) shell.railHead.textContent = `大题 · ${state.sections.length}`;

    const rows = [];
    const allBtn = node('button', state.sectionFilter === 'all' ? 'sec-row is-current' : 'sec-row');
    allBtn.type = 'button';
    allBtn.append(node('span', 'sec-name', '全部大题'), node('span', 'sec-count', `${state.entries.length} 题`));
    allBtn.addEventListener('click', () => {
      state.sectionFilter = 'all';
      paintAll();
    });
    rows.push(allBtn);

    for (const sec of state.sections) {
      const btn = node('button', state.sectionFilter === sec.id ? 'sec-row is-current' : 'sec-row');
      btn.type = 'button';
      btn.append(node('span', 'sec-name', sec.title), node('span', 'sec-count', `${sec.count} 题`));
      btn.addEventListener('click', () => {
        state.sectionFilter = sec.id;
        paintAll();
      });
      rows.push(btn);
    }

    shell.railList.replaceChildren(...rows);
  }

  function buildStudyCard(entry) {
    const q = entry.question;
    const shown = !state.maskAnswers || state.revealed.has(entry.qid);

    const card = node('article', 'study-card');
    card.id = `study-q-${entry.no}`;

    const head = node('div', 'study-card-head');
    const left = node('div', 'study-card-meta');
    left.append(
      node('span', 'study-no', `#${entry.no}`),
      node('span', 'q-total', `${formatPoints(entry.points)} 分`)
    );
    const tags = Array.isArray(q.tags) ? q.tags.filter(Boolean) : [];
    for (const t of tags) left.append(node('span', 'review-tag', String(t)));
    head.append(left);

    if (state.maskAnswers) {
      const peek = node('button', 'btn btn--secondary btn--compact', shown ? '遮住答案' : '揭晓答案');
      peek.type = 'button';
      peek.addEventListener('click', () => {
        if (state.revealed.has(entry.qid)) state.revealed.delete(entry.qid);
        else state.revealed.add(entry.qid);
        card.replaceWith(buildStudyCard(entry));
      });
      head.append(peek);
    }
    card.append(head);

    // 题干
    const stem = node('div', 'q-stem study-stem');
    if (entry.type === 'fill') {
      stem.append(renderFillStem(q.stem || '', Array.isArray(q.blanks) ? q.blanks : [], shown));
    } else {
      stem.append(renderMarkdown(q.stem || ''));
    }
    card.append(stem);

    // 各题型内容与标准答案
    if ((entry.type === 'single' || entry.type === 'multi') && Array.isArray(q.options)) {
      const rightSet = new Set(
        Array.isArray(q.answer)
          ? q.answer.map((x) => String(x).toUpperCase())
          : (q.answer ? [String(q.answer).toUpperCase()] : [])
      );
      const list = node('ul', 'review-options');
      q.options.forEach((rawOpt, idx) => {
        const key = LETTERS[idx] || String(idx + 1);
        const text = typeof rawOpt === 'string' ? rawOpt : String(rawOpt && rawOpt.text != null ? rawOpt.text : '');
        const isRight = shown && rightSet.has(key);
        const li = node('li', isRight ? 'review-opt is-right' : 'review-opt');
        li.append(node('span', 'review-opt-key', key));
        const body = node('span', 'review-opt-text');
        body.append(renderMarkdown(text, { inline: true }));
        li.append(body);
        if (isRight) li.append(node('span', 'review-opt-badge is-right', '正确答案'));
        list.append(li);
      });
      card.append(list);
    } else if (entry.type === 'judge') {
      const row = node('div', 'study-judge-row');
      if (shown) {
        const ok = q.answer === true;
        row.append(node('span', ok ? 'study-judge-pill is-true' : 'study-judge-pill is-false',
          ok ? '✓ 标准答案：正确' : '✗ 标准答案：错误'));
      } else {
        row.append(node('span', 'study-judge-pill is-masked', '答案已遮罩，点击右上角「揭晓答案」'));
      }
      card.append(row);
    } else if (entry.type === 'codefill') {
      const slots = Array.isArray(q.slots) ? q.slots : [];
      if (q.code) {
        const pre = node('pre', 'q-code');
        let codeText = String(q.code);
        if (shown) {
          for (const slot of slots) {
            if (!slot || !slot.mark || slot.where === 'after') continue;
            const ans = Array.isArray(slot.accept) && slot.accept[0] != null ? slot.accept[0] : '—';
            codeText = codeText.replace(String(slot.mark), `【${slot.mark} ${ans}】`);
          }
        }
        const codeEl = document.createElement('code');
        codeEl.textContent = codeText;
        pre.append(codeEl);
        card.append(pre);
      }
      if (shown && slots.length > 0) {
        const ul = node('ul', 'q-fill-breakdown');
        slots.forEach((slot, idx) => {
          const ans = Array.isArray(slot.accept) && slot.accept[0] != null ? slot.accept[0] : '—';
          const li = node('li', 'q-fill-row is-ok');
          li.append(
            node('span', 'q-fill-label', slot.mark || `空 ${idx + 1}`),
            node('span', 'q-fill-ans', `${slot.prompt ? `${slot.prompt} → ` : ''}${ans}${slot.explain ? `（${slot.explain}）` : ''}`)
          );
          ul.append(li);
        });
        card.append(ul);
      }
    } else if (entry.type === 'short' || entry.type === 'codewrite') {
      if (entry.type === 'codewrite' && typeof q.given === 'string' && q.given.trim()) {
        const pre = node('pre', 'q-code');
        const c = document.createElement('code');
        c.textContent = q.given;
        pre.append(c);
        card.append(pre);
      }
      if (shown) {
        const ref = node('div', 'study-ref');
        ref.append(node('p', 'res-label', '参考答案'));
        const refBody = node('div', 'q-ref-body');
        refBody.append(renderMarkdown(q.answer || '（卡带未提供参考答案）'));
        ref.append(refBody);
        const rubric = Array.isArray(q.rubric) ? q.rubric : [];
        if (rubric.length > 0) {
          ref.append(node('p', 'res-label', '评分要点'));
          const ul = node('ul', 'q-rubric');
          for (const item of rubric) {
            const li = node('li', 'q-rubric-item');
            const t = node('span', 'q-rubric-text');
            t.append(renderMarkdown(String(item && item.text != null ? item.text : ''), { inline: true }));
            li.append(t, node('span', 'q-rubric-points', `${formatPoints(item && item.points)} 分`));
            ul.append(li);
          }
          ref.append(ul);
        }
        card.append(ref);
      }
    }

    // 解析区
    const explain = typeof q.explain === 'string' ? q.explain.trim() : '';
    if (shown && explain) {
      const box = node('div', 'review-explain');
      box.append(node('p', 'res-label', '考点解析'));
      const body = node('div', 'q-ref-body');
      body.append(renderMarkdown(explain));
      box.append(body);
      card.append(box);
    }

    return card;
  }

  function paintMain() {
    const items = visibleEntries();
    const wrap = node('div', 'study-wrap');

    const head = node('header', 'study-header');
    const titleBox = node('div');
    titleBox.append(
      node('p', 'cart-kicker', `背题速览 · ${state.cart.subject || '未分类'}`),
      node('h1', 'page-title', state.cart.title || cartId)
    );
    const controls = node('div', 'study-controls');

    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'rail-search study-search';
    search.placeholder = '筛选题干 / 知识点…';
    search.value = state.query;
    search.addEventListener('input', () => {
      state.query = search.value;
      paintCardsOnly();
    });

    const maskBtn = node('button', state.maskAnswers ? 'btn btn--primary btn--compact' : 'btn btn--secondary btn--compact',
      state.maskAnswers ? '显示全部答案' : '遮住答案自测');
    maskBtn.type = 'button';
    maskBtn.addEventListener('click', () => {
      state.maskAnswers = !state.maskAnswers;
      state.revealed.clear();
      paintMain();
    });

    const backBtn = node('button', 'btn btn--secondary btn--compact', '返回工作台');
    backBtn.type = 'button';
    backBtn.addEventListener('click', () => { location.hash = '#/shelf'; });

    controls.append(search, maskBtn, backBtn);
    head.append(titleBox, controls);

    const listEl = node('div', 'study-list');
    function paintCardsOnly() {
      const cur = visibleEntries();
      if (!cur.length) {
        listEl.replaceChildren(node('div', 'wrong-empty', '没有匹配的题目。'));
        return;
      }
      listEl.replaceChildren(...cur.map(buildStudyCard));
    }
    paintCardsOnly();

    wrap.append(head, listEl);
    el.replaceChildren(wrap);
  }

  function paintSheet() {
    const items = visibleEntries();
    const blocks = [
      node('h2', 'sheet-title', '速览导航'),
      node('p', 'sheet-label', `当前显示 ${items.length} / ${state.entries.length} 题`),
    ];

    const grid = node('div', 'answer-grid');
    for (const entry of items) {
      const cell = node('button', 'answer-cell', String(entry.no));
      cell.type = 'button';
      cell.addEventListener('click', () => {
        setDrawer(false);
        document.getElementById(`study-q-${entry.no}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      grid.append(cell);
    }
    blocks.push(grid, node('div', 'sheet-rule'));

    const goPractice = node('button', 'btn btn--primary btn--block', '切到自由练习');
    goPractice.type = 'button';
    goPractice.addEventListener('click', () => {
      location.hash = `#/exam/${encodeURIComponent(cartId)}?mode=practice`;
    });
    const goExam = node('button', 'btn btn--secondary btn--block', '切到模拟考试');
    goExam.type = 'button';
    goExam.addEventListener('click', () => {
      location.hash = `#/exam/${encodeURIComponent(cartId)}`;
    });
    blocks.push(goPractice, goExam);

    studySheet.replaceChildren(...blocks);
  }

  function paintAll() {
    paintRail();
    paintMain();
    paintSheet();
  }

  async function boot() {
    const record = await db.get('cartridges', cartId);
    if (!alive) return;
    if (!record || !record.data) {
      el.replaceChildren(node('p', 'empty-label', '找不到这张卡带，请返回工作台。'));
      return;
    }
    state.cart = record.data;
    state.sections = [];
    state.entries = [];
    let no = 1;
    for (const section of state.cart.sections || []) {
      const qs = Array.isArray(section.questions) ? section.questions : [];
      state.sections.push({ id: section.id, title: section.title || '未命名大题', count: qs.length });
      for (const q of qs) {
        state.entries.push({
          no,
          qid: q.id,
          sectionId: section.id,
          type: section.type,
          points: questionPoints(q, section.type),
          question: q,
        });
        no += 1;
      }
    }
    if (shell.status) shell.status.textContent = `背题速览 · 共 ${state.entries.length} 题`;
    if (shell.hint) shell.hint.textContent = '支持一键遮罩答案自测 · 点击右侧题号快速定位';
    paintAll();
  }

  el.replaceChildren(node('p', 'empty-label', '加载速览内容…'));
  boot().catch((err) => {
    console.error('[study] 加载失败', err);
    if (alive) el.replaceChildren(node('p', 'empty-label', '速览页打不开，请返回重试。'));
  });

  return function cleanup() {
    alive = false;
    if (shell.drawer) {
      shell.drawer.removeEventListener('click', onDrawerClick);
      shell.drawer.textContent = before.drawer || '答题卡 0/0';
    }
    setDrawer(false);
    studySheet.remove();
    document.body.classList.remove('study-mode');
    if (shell.railHead) shell.railHead.textContent = before.railHead || '卡带 · 0';
    if (shell.status) shell.status.textContent = before.status || '就绪';
    if (shell.hint) shell.hint.textContent = before.hint || '';
  };
}

export default studyView;
