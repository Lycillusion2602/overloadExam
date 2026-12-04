// ============================================================================
// views/shelf.js —— 卡槽
// M0 只做两件事：没卡带时渲染空卡槽；有卡带时渲染占位卡（不进卷，那是 M1）。
// ============================================================================

import { db } from '../db.js';

/** 小工具：造元素，文本一律走 textContent，卡带里有什么都不怕 */
function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text != null) element.textContent = text;
  return element;
}

/** 题量：只数结构，不做任何业务判断 */
function countQuestions(data) {
  const sections = data && Array.isArray(data.sections) ? data.sections : [];
  let total = 0;
  for (const section of sections) {
    const questions = section && Array.isArray(section.questions) ? section.questions : [];
    total += questions.length;
  }
  return total;
}

function cartTitle(record) {
  const data = record.data || {};
  const meta = record.meta || {};
  return data.title || meta.title || record.id || '未命名卡带';
}

function cartSubject(record) {
  const data = record.data || {};
  const meta = record.meta || {};
  return data.subject || meta.subject || '';
}

function renderHead(title) {
  const head = node('header', 'page-head');
  head.append(node('h1', 'page-title', title));
  const meta = node('p', 'page-meta', '读取中…');
  head.append(meta);
  return { head, meta };
}

function renderEmptySlot() {
  const box = node('div', 'slot-empty');
  box.append(node('p', 'slot-main', '未插入卡带'));

  const sub = node('p', 'slot-sub');
  sub.append(document.createTextNode('按右上角「插卡」导入 '));
  sub.append(node('code', 'mono', '.cart.json'));
  box.append(sub);

  return box;
}

function renderCards(records) {
  const grid = node('div', 'slot-grid');

  for (const record of records) {
    const card = node('article', 'cart-card');
    card.append(node('h2', 'cart-title', cartTitle(record)));

    const subject = cartSubject(record);
    if (subject) card.append(node('p', 'cart-sub', subject));

    const questions = countQuestions(record.data);
    card.append(node('p', 'cart-foot', `${questions} 题`));

    grid.append(card);
  }

  return grid;
}

function renderFailure(err) {
  const box = node('section', 'pending');
  box.append(node('p', 'pending-label', '存储读取失败'));
  const detail = err && err.name
    ? `${err.name}：${err.message}`
    : '读不到本机卡带库，请检查浏览器是否禁用了 IndexedDB。';
  box.append(node('p', 'pending-text', detail));
  return box;
}

export function shelfView(el) {
  let alive = true;

  el.replaceChildren();

  const { head, meta } = renderHead('卡槽');
  const body = node('div', 'slot-body');

  el.append(head, body);

  db.all('cartridges')
    .then((records) => {
      if (!alive) return;
      const list = Array.isArray(records) ? records : [];

      meta.textContent = `${list.length} 张卡带 · ${list.length === 0 ? '静止' : '待命'}`;
      body.replaceChildren(list.length === 0 ? renderEmptySlot() : renderCards(list));
    })
    .catch((err) => {
      if (!alive) return;
      console.error('[shelf] 读取卡带失败', err);
      meta.textContent = '读取失败';
      body.replaceChildren(renderFailure(err));
    });

  return () => {
    alive = false;
  };
}

export default shelfView;
