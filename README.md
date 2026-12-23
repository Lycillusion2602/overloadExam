# 过载 OVERLOAD · 卡带式答题机

把纯文档的试卷变成能作答、能判分、能记错题的东西。**机子只认卡带**，换科目只要换卡带，
应用代码一行不改。

浏览器版零依赖、零构建、可离线、数据只在本机。也提供 Electron 桌面版配置。

当前体验版桌面程序位于 `dist/OVERLOAD-体验版.exe`。界面与交互方案见 [学习体验改进方案](docs/design/experience-v5.md)。

---

## 1. 一分钟跑起来

```bash
node tools/serve.mjs --open # 起服务并打开浏览器，默认 8787
```

浏览器打开 `http://localhost:8787/app/`。Windows 也可双击 `启动.bat`。

> **不要双击 `app/index.html`**。ES Module 与 Service Worker 都要求 http，
> `file://` 下必然白屏。这不是 bug。

浏览器安装 PWA 需要 https 或 localhost。Windows 也可双击 `启动.bat`。

---

## 2. 三步用起来

| 步骤 | 做什么 | 在哪 |
| --- | --- | --- |
| ① 生成卡带 | 把 `docs/prompts/生成卡带提示词.md` 整段丢给任意 AI，附上试卷 Markdown | 任意 AI 对话 |
| ② 插卡 | 在任意页面点右上角「导入卡带」选文件，或把 `.cart.json` 拖进窗口；也可放进 `cartridges/` 后跑 `node tools/scan.mjs` | 应用右上角 |
| ③ 做题 | 选中卡带 → 开始考试（倒计时、交卷才给答案）或练习（边做边判、即时解析） | 工作台 |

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

答题时可点「暂离并保存」，之后从卡槽继续。考试暂离期间停止计时；
直接关闭页面或切换页面时，考试截止时间继续计时。交卷后可从成绩页再做一遍。
卡槽支持按名称或科目搜索；移除卡带会保留已有作答和错题记录。
错题本可按当前筛选范围导出 Markdown。设置页可导出和合并本机备份，
用于迁移到其他浏览器或电脑；合并前会提示同编号覆盖。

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
│   └── fixtures/            合法/非法样本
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

- **浏览器版零依赖**：原生 HTML/CSS/JS + Node 内置模块。桌面版使用 Electron 打包。
- **不写死题目**：题型、答案、科目全部来自卡带。
- **不碰 innerHTML**：卡带是外部数据，所有渲染走 DOM 或 `textContent`/
  `md.js` 白名单（只允许 p/strong/em/code/pre/ul/ol/li/table/blockquote）。
- **数据只在本机**：IndexedDB，不上传、不联网。应用运行时零外网请求。
- **UI 令牌**：间距只有 4/8/12/16/24/32/48/64，字号最小 13px，圆角 2/4/6，零 box-shadow。
  唯一强调色 `#2E5F66`（黛青），错误色 `#8C3A28`（暗朱）。见 `docs/design/ui-direction.md`。

---

## 8. 已知限制

- 答题是**一屏一题**，不做整卷长滚动。跳题靠右栏答题卡。
- 主观题不自动判分，靠自评评分点（AI 判分是预留扩展，默认关闭）。
- 计分口径：客观题对错二元；多选必须完全一致才给分，不给部分分。
- 错题重练不写入错题本、不计入统计（避免自我循环）。
- 浏览器版与桌面版的本机数据分别存储，可通过设置页的备份功能迁移。

---

## 9. 桌面版

桌面版使用 Electron。首次打包需在项目根目录执行：

```bash
npm --prefix electron install
npm --prefix electron run pack
```

产物位于 `dist/OVERLOAD.exe`。日常加入卡带直接在应用内插卡，无需重新打包。
修改应用代码后，需重新打包才能让桌面版使用新代码。

## 10. 想加东西

| 想加 | 从哪下手 |
| --- | --- |
| 新科目 | 不用改代码，生成一份新卡带 |
| 新题型 | `cart-rules.mjs` 加校验 → `grade.js` 加判定 → `exam.js` 加渲染 → 规范升版本号 |
| 判分规则改（如多选部分给分） | 只改 `grade.js` 的 `gradeObjective` |
| 迁移数据 | 设置页导出备份，在目标设备的设置页合并 |
| AI 判主观题 | `docs/BACKLOG.md` P2，接口位在设置页 |
