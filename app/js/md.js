// ============================================================================
// md.js —— 卡带文本的安全 Markdown → DOM
//
// 卡带的 stem / answer / explain 是**外部数据**：本文件一次 HTML 字符串注入都不用，
// 全部 build 节点，文本走 createTextNode（`<` `>` `&` 天然就是文本）。
// 链接、图片、裸 HTML 一律当纯文本输出，不解析、不还原。
//
// 支持（规范 §6 / 提示词 §二）：
//   段落、**粗体**、`行内代码`、``` 代码块 ```、- 无序列表、1. 有序列表、
//   | 表格 |（含分隔行）、> 引用、### 三级标题、段落内换行
// 白名单标签只有：
//   p strong em code pre ul ol li table thead tbody tr th td blockquote h4 br
//
// 导出：renderMarkdown(text, {inline=false}) → DocumentFragment
// ============================================================================

const RE_FENCE = /^\s*```/;
const RE_HEADING = /^\s{0,3}(#{1,6})\s+(.*)$/;
const RE_QUOTE = /^\s*>\s?(.*)$/;
const RE_UL = /^\s*[-*+]\s+(.*)$/;
const RE_OL = /^\s*\d+[.)]\s+(.*)$/;

function isBlank(line) {
  return String(line).trim() === '';
}

/** `| a | b |` → ['a','b']；首尾的空段扔掉 */
function splitRow(line) {
  let text = String(line).trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  return text.split('|').map((cell) => cell.trim());
}

/** 表格分隔行：每个格子都是 --- / :--- / ---: / :---: */
function isTableSeparator(line) {
  if (typeof line !== 'string' || !line.includes('-')) return false;
  const cells = splitRow(line);
  if (cells.length === 0) return false;
  return cells.every((cell) => /^:?-+:?$/.test(cell));
}

/**
 * 行内解析：只认 **粗体** 与 `行内代码`，其余全部是文本节点。
 * 用一次扫描保证顺序，代码块里的 ** 不会被当成粗体。
 */
function inlineNodes(text) {
  const nodes = [];
  const source = String(text);
  const re = /(\*\*[^*\n]+\*\*|`[^`\n]+`)/g;
  let last = 0;
  let match = re.exec(source);

  while (match) {
    if (match.index > last) {
      nodes.push(document.createTextNode(source.slice(last, match.index)));
    }

    const token = match[0];
    if (token.startsWith('**')) {
      const strong = document.createElement('strong');
      strong.append(document.createTextNode(token.slice(2, -2)));
      nodes.push(strong);
    } else {
      const code = document.createElement('code');
      code.append(document.createTextNode(token.slice(1, -1)));
      nodes.push(code);
    }

    last = match.index + token.length;
    match = re.exec(source);
  }

  if (last < source.length) {
    nodes.push(document.createTextNode(source.slice(last)));
  }

  return nodes;
}

/** 多行合成一个段落：段内换行 → <br> */
function paragraphNodes(lines) {
  const p = document.createElement('p');
  lines.forEach((line, index) => {
    if (index > 0) p.append(document.createElement('br'));
    p.append(...inlineNodes(line));
  });
  return p;
}

/** 这一行会不会开启一个新块（段落收集时用来断句） */
function startsBlock(lines, index) {
  const line = lines[index];
  if (isBlank(line)) return true;
  if (RE_FENCE.test(line)) return true;
  if (RE_HEADING.test(line)) return true;
  if (RE_QUOTE.test(line)) return true;
  if (RE_UL.test(line)) return true;
  if (RE_OL.test(line)) return true;
  if (String(line).trim().startsWith('|')
    && index + 1 < lines.length
    && isTableSeparator(lines[index + 1])) return true;
  return false;
}

function buildTable(lines, start, frag) {
  const header = splitRow(lines[start]);
  const rows = [];
  let index = start + 2;

  while (index < lines.length && String(lines[index]).trim().startsWith('|')) {
    rows.push(splitRow(lines[index]));
    index += 1;
  }

  const table = document.createElement('table');

  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  header.forEach((cell) => {
    const th = document.createElement('th');
    th.append(...inlineNodes(cell));
    headRow.append(th);
  });
  thead.append(headRow);
  table.append(thead);

  if (rows.length > 0) {
    const tbody = document.createElement('tbody');
    rows.forEach((cells) => {
      const tr = document.createElement('tr');
      // 列数一律对齐表头：多的丢掉、少的补空
      for (let column = 0; column < header.length; column += 1) {
        const td = document.createElement('td');
        td.append(...inlineNodes(cells[column] || ''));
        tr.append(td);
      }
      tbody.append(tr);
    });
    table.append(tbody);
  }

  frag.append(table);
  return index;
}

function buildBlocks(lines, frag) {
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];

    if (isBlank(line)) {
      index += 1;
      continue;
    }

    // ``` 代码块：内容原样，不解析行内标记
    if (RE_FENCE.test(line)) {
      const code = [];
      index += 1;
      while (index < lines.length && !RE_FENCE.test(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      index += 1; // 收尾的 ```（可能没有，到 EOF 也算）

      const pre = document.createElement('pre');
      const codeEl = document.createElement('code');
      codeEl.append(document.createTextNode(code.join('\n')));
      pre.append(codeEl);
      frag.append(pre);
      continue;
    }

    // 表格：当前行是 | 开头，下一行是分隔行
    if (String(line).trim().startsWith('|')
      && index + 1 < lines.length
      && isTableSeparator(lines[index + 1])) {
      index = buildTable(lines, index, frag);
      continue;
    }

    const heading = line.match(RE_HEADING);
    if (heading) {
      const h4 = document.createElement('h4');
      h4.append(...inlineNodes(heading[2].trim()));
      frag.append(h4);
      index += 1;
      continue;
    }

    if (RE_QUOTE.test(line)) {
      const body = [];
      while (index < lines.length && RE_QUOTE.test(lines[index])) {
        body.push(lines[index].match(RE_QUOTE)[1]);
        index += 1;
      }
      const quote = document.createElement('blockquote');
      quote.append(paragraphNodes(body));
      frag.append(quote);
      continue;
    }

    if (RE_UL.test(line)) {
      const list = document.createElement('ul');
      while (index < lines.length && RE_UL.test(lines[index])) {
        const li = document.createElement('li');
        li.append(...inlineNodes(lines[index].match(RE_UL)[1].trim()));
        list.append(li);
        index += 1;
      }
      frag.append(list);
      continue;
    }

    if (RE_OL.test(line)) {
      const list = document.createElement('ol');
      while (index < lines.length && RE_OL.test(lines[index])) {
        const li = document.createElement('li');
        li.append(...inlineNodes(lines[index].match(RE_OL)[1].trim()));
        list.append(li);
        index += 1;
      }
      frag.append(list);
      continue;
    }

    // 普通段落：一直收到空行或下一个块开头
    const start = index;
    index += 1;
    while (index < lines.length && !startsBlock(lines, index)) index += 1;
    frag.append(paragraphNodes(lines.slice(start, index)));
  }
}

/**
 * 卡带文本 → DocumentFragment。永远不会产出 script / a / img / 事件属性。
 * @param {string} text
 * @param {{inline?: boolean}} [options] inline=true 时只出行内节点，不包 <p>
 * @returns {DocumentFragment}
 */
export function renderMarkdown(text, options = {}) {
  const frag = document.createDocumentFragment();
  const source = typeof text === 'string' ? text.replace(/\r\n?/g, '\n') : '';

  if (source.trim() === '') return frag;

  if (options.inline) {
    frag.append(...inlineNodes(source.replace(/\n+/g, ' ')));
    return frag;
  }

  buildBlocks(source.split('\n'), frag);
  return frag;
}

export default renderMarkdown;
