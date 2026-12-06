# 过载 OVERLOAD · 卡带式答题机

把纯文档的试卷变成能作答、能判分、能记错题的东西。**机子只认卡带**，换科目只要换卡带，
应用代码一行不改。

零依赖、零构建、可离线、数据只在本机。

---

## 1. 一分钟跑起来

```bash
node tools/serve.mjs        # 起服务，默认 8787
```

浏览器打开 `http://localhost:8787/app/`。Windows 也可双击 `启动.bat`。

> **不要双击 `app/index.html`**。ES Module 与 Service Worker 都要求 http，
> `file://` 下必然白屏。这不是 bug。

手机上想用：同一局域网点服务打印出来的 WLAN 地址即可打开；
要「安装到桌面」需要 https 或 localhost。

---

## 2. 三步用起来

| 步骤 | 做什么 | 在哪 |
| --- | --- | --- |
| ① 生成卡带 | 把 `docs/prompts/生成卡带提示词.md` 整段丢给任意 AI，附上试卷 Markdown | 任意 AI 对话 |
| ② 插卡 | 点右上角「插卡」选文件，或把 `.cart.json` 拖进窗口；也可放进 `cartridges/` 后跑 `node tools/scan.mjs` | 应用右上角 |
| ③ 做题 | 选中卡带 → 开始考试（倒计时、交卷才给答案）或练习（边做边判、即时解析） | 卡槽页 |

卡带不合规会被挡住，不会污染题库。导入失败会在主区列出具体错误（第几题、缺什么）。

---

## 3. 三种模式

| 模式 | 计时 | 判分 | 用途 |
| --- | --- | --- | --- |
| 考试 | 90 分钟倒计时，到点自动交卷 | 交卷后才判，不显示对错 | 模拟真实考试 |
| 练习 | 正向计时，不锁卷 | 答完即判，错题给解析 | 边看边学 |
| 错题重练 | 按剩余题量估时 | 同练习 | 只做错过的题，不记账 |

交卷后出结果页：总分、分大题得分率、知识点薄弱项、错题清单。
简答与程序改写题按评分点**自评**（勾选给分），评完才出总分。

---

## 4. 目录

```
overloadExam/
├── AGENT.md                 规则、红线、命令、止损线（开工必读）
├── app/                     机器本体
│   ├── index.html
│   ├── manifest.webmanifest PWA 清单
│   ├── sw.js                离线缓存
│   ├── assets/              图标
│   ├── css/                 app.css 设计令牌 / exam.css 答题页 / wrong.css 错题本
│   └── js/
│       ├── main.js          hash 路由
│       ├── db.js            IndexedDB 封装（cartridges / attempts / wrong / settings）
│       ├── cart.js          导入与安装
│       ├── cart-rules.mjs   卡带校验规则（node 与浏览器共用）
│       ├── grade.js         判分与聚合
│       ├── md.js            安全 Markdown → DOM（零 innerHTML）
│       └── views/           shelf / exam / result / wrong / settings
├── cartridges/              卡带与内置索引
├── tools/
│   ├── serve.mjs            零依赖静态服务
│   ├── validate.mjs         卡带校验 CLI
│   ├── scan.mjs             重新生成 cartridges/index.json
│   ├── make-icons.mjs       生成 PWA 图标
│   ├── fixtures/            合法/非法样本
│   └── llm/                 智谱廉价出口（仅工具侧，应用不引用）
└── docs/
    ├── STATE.md             唯一状态源
    ├── BACKLOG.md           待办
    ├── DECISIONS.md         为什么这么定
    ├── design/              卡带规范、UI 定向
    ├── prompts/             生成卡带提示词、模块提示词
    └── journal/             实现日志与截图
```

---

## 5. 命令

| 命令 | 作用 |
| --- | --- |
| `node tools/serve.mjs` | 起本地服务（`PORT=xxxx` 可换端口） |
| `node tools/validate.mjs a.cart.json` | 校验卡带，exit 0 才算过 |
| `node tools/scan.mjs` | 扫 `cartridges/*.cart.json` 重建内置索引 |
| `node tools/make-icons.mjs` | 重生成 192/512 图标 |
| `node --check app/js/*.js` | 语法自检（没有构建，靠这个兜底） |

---

## 6. 卡带格式

详见 `docs/design/cartridge-spec.md`。七种题型：

| type | 说明 | 关键字段 |
| --- | --- | --- |
| `single` | 单选 | `options`、`answer:"B"` |
| `multi` | 多选 | `answer:["A","C"]` |
| `fill` | 填空 | 题干 `{{}}` 占位，`blanks[].accept` 可接受答案列表 |
| `judge` | 判断 | `answer: true/false`（布尔，不是 √/×） |
| `short` | 简答 | `answer` 参考答案 + `rubric` 评分点 |
| `codefill` | 程序填空 | `code` 里的 `①②③` 原地变输入框 + `slots[]` |
| `codewrite` | 程序改写 | `given` 参考代码 + `req` 要求 + `rubric` 评分点 |

分数必须自洽：`totalScore` = 全部题目之和；`rubric` / `slots` 之和 = 该题 `points`。

---

## 7. 设计约束（改代码前先看）

- **零依赖**：没有 package.json、没有 npm 包、没有构建。原生 HTML/CSS/JS + Node 内置模块。
- **不写死题目**：题型、答案、科目全部来自卡带。
- **不碰 innerHTML**：卡带是外部数据，所有渲染走 DOM 或 `textContent`/
  `md.js` 白名单（只允许 p/strong/em/code/pre/ul/ol/li/table/blockquote）。
- **数据只在本机**：IndexedDB，不上传、不联网。`tools/llm/` 那条智谱出口只给命令行用，
  `app/` 不引用。
- **UI 令牌**：间距只有 4/8/12/16/24/32/48/64，字号最小 13px，圆角 2/4/6，零 box-shadow。
  唯一强调色 `#2E5F66`（黛青），错误色 `#8C3A28`（暗朱）。见 `docs/design/ui-direction.md`。

---

## 8. 已知限制

- 答题是**一屏一题**，不做整卷长滚动。跳题靠右栏答题卡。
- 主观题不自动判分，靠自评评分点（AI 判分是预留扩展，默认关闭）。
- 计分口径：客观题对错二元；多选必须完全一致才给分，不给部分分。
- 错题重练不写入错题本、不计入统计（避免自我循环）。
- 手机装 PWA 需 https 或 localhost；局域网 http 只能打开不能安装。

---

## 9. 想加东西

| 想加 | 从哪下手 |
| --- | --- |
| 新科目 | 不用改代码，生成一份新卡带 |
| 新题型 | `cart-rules.mjs` 加校验 → `grade.js` 加判定 → `exam.js` 加渲染 → 规范升版本号 |
| 判分规则改（如多选部分给分） | 只改 `grade.js` 的 `gradeObjective` |
| 同步到手机 | 现在没有；备份/导出在 BACKLOG P1 |
| AI 判主观题 | `docs/BACKLOG.md` P2，接口位在设置页 |
