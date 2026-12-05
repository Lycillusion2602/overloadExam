// ============================================================================
// views/shelf.js —— 卡槽
// M0b：仪表条 + 卡仓（左常驻 / 窄屏横滑轨）+ 纯 CSS 卡带 + 真插槽空态。
// 仍然只读不写：不进卷、不判分，那是 M1/M2。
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

/** 卷号：卡带自带就用它，没有就按顺序排 A/B/C… */
function cartVolume(record, index) {
  const data = record.data || {};
  const meta = record.meta || {};
  const own = meta.volume || data.volume || meta.vol || data.vol;
  if (own != null && String(own).trim() !== '') return String(own).trim();
  const letter = String.fromCharCode(65 + (index % 26));
  return index >= 26 ? `${letter}${Math.floor(index / 26)}` : letter;
}

/* --------------------------------------------------------------------------
   卡带：一个壳 + 受光层（::before）+ 贴纸（::after）+ 握把纹 + 三行字
   -------------------------------------------------------------------------- */

function renderCart(record, index) {
  const cart = node('div', 'cart');
  cart.setAttribute('role', 'listitem');

  const grip = node('i', 'cart-grip');
  grip.setAttribute('aria-hidden', 'true');

  const label = node('div', 'cart-label');
  label.append(node('p', 'cart-vol', `CARTRIDGE / 卷 ${cartVolume(record, index)}`));
  label.append(node('p', 'cart-name', cartTitle(record)));

  const questions = countQuestions(record.data);
  const subject = cartSubject(record);
  const meta = [subject, `${questions} 题`].filter(Boolean).join(' · ');
  label.append(node('p', 'cart-meta', meta));

  cart.append(grip, label);
  return cart;
}

/* --------------------------------------------------------------------------
   卡仓（桌面左侧常驻 / 窄屏顶栏下滑轨，同一个 DOM）
   -------------------------------------------------------------------------- */

function renderRack(records) {
  const host = document.getElementById('rack-body');
  if (!host) return;

  if (records.length === 0) {
    host.replaceChildren(node('p', 'rack-empty', '空仓 · 0 张'));
    return;
  }

  host.replaceChildren(...records.map(renderCart));
}

/* --------------------------------------------------------------------------
   仪表条
   -------------------------------------------------------------------------- */

const GAUGE_FIELDS = [
  { key: 'carts', label: '已插卡带' },
  { key: 'total', label: '总题数' },
  { key: 'wrong', label: '错题' },
  { key: 'score', label: '最近分' },
];

function renderGauge() {
  const bar = node('section', 'gauge');
  bar.setAttribute('aria-label', '读数');
  const nums = {};

  for (const field of GAUGE_FIELDS) {
    const cell = node('div', 'gauge-cell');
    const num = node('p', 'gauge-num is-zero', '00');
    cell.append(num);
    cell.append(node('p', 'gauge-label', field.label));
    bar.append(cell);
    nums[field.key] = num;
  }

  return { bar, nums };
}

/** 两位数补齐；0 用灰的，非 0 用墨色 */
function setGauge(numEl, value) {
  if (!numEl) return;
  const count = Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  numEl.textContent = count < 100 ? String(count).padStart(2, '0') : String(count);
  numEl.classList.toggle('is-zero', count === 0);
}

/** 最近一次作答的分数。attempts 的结构 M2 才定，这里只认常见的几个字段。 */
function latestScore(attempts) {
  if (!Array.isArray(attempts) || attempts.length === 0) return 0;

  const stamp = (record) => {
    const raw = record && (record.finishedAt || record.at || record.updatedAt || record.startedAt);
    const value = typeof raw === 'number' ? raw : Date.parse(raw);
    return Number.isFinite(value) ? value : 0;
  };

  const sorted = attempts.slice().sort((a, b) => stamp(a) - stamp(b));
  const last = sorted[sorted.length - 1];
  const raw = last && (last.score != null ? last.score : last.result && last.result.score);
  const score = Number(raw);
  return Number.isFinite(score) ? score : 0;
}

/* --------------------------------------------------------------------------
   空槽 / 有卡 / 失败
   -------------------------------------------------------------------------- */

function renderEmptySlot() {
  const slot = node('div', 'slot');

  const inner = node('div', 'slot-inner');
  const arrow = node('span', 'slot-arrow');
  arrow.setAttribute('aria-hidden', 'true');

  const copy = node('div', 'slot-copy');
  copy.append(node('p', 'slot-code', 'NO CARTRIDGE'));

  const hint = node('p', 'slot-hint');
  hint.append(document.createTextNode('点右上角「插卡」放入一张 '));
  hint.append(node('code', 'mono', '.cart.json'));
  copy.append(hint);

  inner.append(arrow, copy);
  slot.append(inner);
  return slot;
}

function renderCards(records) {
  const grid = node('div', 'slot-grid');
  grid.setAttribute('role', 'list');
  records.forEach((record, index) => grid.append(renderCart(record, index)));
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

function renderHead(title) {
  const head = node('header', 'page-head');
  head.append(node('h1', 'page-title', title));
  const meta = node('p', 'page-meta', '读取中…');
  head.append(meta);
  return { head, meta };
}

/** 屏幕底部的状态条：左槽位状态，右机型号 */
function renderFoot() {
  const foot = node('footer', 'screen-foot');
  const left = node('span', 'screen-foot-l', 'SLOT 01 · EMPTY');
  const right = node('span', 'screen-foot-r', 'OL-51 · READY');
  foot.append(left, right);
  return { foot, left, right };
}

/* --------------------------------------------------------------------------
   视图
   -------------------------------------------------------------------------- */

export function shelfView(el) {
  let alive = true;

  el.replaceChildren();

  const gauge = renderGauge();
  const { head, meta } = renderHead('卡槽');
  const foot = renderFoot();
  const body = node('div', 'slot-body');

  el.append(gauge.bar, head, body, foot.foot);

  db.all('cartridges')
    .then(async (records) => {
      const list = Array.isArray(records) ? records : [];

      // 错题与成绩是旁证：读不到就当 0，不影响卡槽本身
      const [wrongList, attemptList] = await Promise.all([
        db.all('wrong').catch(() => []),
        db.all('attempts').catch(() => []),
      ]);
      if (!alive) return;

      const totalQuestions = list.reduce((sum, record) => sum + countQuestions(record && record.data), 0);

      setGauge(gauge.nums.carts, list.length);
      setGauge(gauge.nums.total, totalQuestions);
      setGauge(gauge.nums.wrong, Array.isArray(wrongList) ? wrongList.length : 0);
      setGauge(gauge.nums.score, latestScore(attemptList));

      meta.textContent = `${list.length} 张卡带 · ${list.length === 0 ? '静止' : '待命'}`;
      foot.left.textContent = list.length === 0
        ? 'SLOT 01 · EMPTY'
        : `SLOT 01 · ${String(list.length).padStart(2, '0')} LOADED`;
      renderRack(list);
      body.replaceChildren(list.length === 0 ? renderEmptySlot() : renderCards(list));
    })
    .catch((err) => {
      if (!alive) return;
      console.error('[shelf] 读取卡带失败', err);
      meta.textContent = '读取失败';
      foot.right.textContent = 'OL-51 · NO STORE';
      renderRack([]);
      body.replaceChildren(renderFailure(err));
    });

  return () => {
    alive = false;
  };
}

export default shelfView;
