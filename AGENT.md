# AGENT.md — 过载 OVERLOAD / 卡带式答题机

> 每次开工先读这份。规则、命令、止损线都在这里。

## 0. 定位一句话

**这是一台答题机，不是一套试卷。** 机子只认「卡带」，不认 Markdown、不认某个科目的题型。
换科目 = 换卡带，机子代码一行不改。

## 1. 红线（违反会出事，不再讨论）

1. **零依赖、零构建。** 前端不引入 npm 包、不用打包器、不用框架。原生 HTML/CSS/JS，改完刷新就生效。
2. **卡带是唯一数据入口。** 题型、答案、评分点全部来自卡带文件；不允许在应用代码里写死任何一道题、任何一个科目名。
3. **卡带格式向后兼容。** `format` 字段是 `overload-cartridge/1`。要改结构就升版本号，旧卡带必须仍能读。
4. **答题数据只存本机。** IndexedDB 里，不上传、不联网（AI 判分是预留扩展，默认关闭）。
5. **不许为了"确认一件事"改产品行为。** 要留证据就加日志或写进 journal。
6. **押题卷的答案是渊婵的复习依据，不是我的创作。** 转录卡带时原样保留答案与解析，发现原卷有错先记 journal，别擅自改。

## 2. 命令

```bash
# 起服务（唯一入口，PWA 与 ES Module 都必须走 http）
node tools/serve.mjs              # 默认 8787，自动打印局域网地址

# 校验一份卡带（结构 + 分数自洽 + 答案合法性）
node tools/validate.mjs cartridges/*.cart.json

# 重新生成内置卡带索引（往 cartridges/ 扔了新卡带就跑一次）
node tools/scan.mjs

# 重新生成 PWA 图标
node tools/make-icons.mjs

# 语法自检（前端没有构建，靠这个兜底）
node --check app/js/*.js
```

Windows 下双击 `启动.bat` 等于 `node tools/serve.mjs` + 开浏览器。

## 3. 目录职责

| 路径 | 是什么 | 谁能改 |
| --- | --- | --- |
| `app/` | 机器本体（UI、判分、存储、PWA） | 技术对话 |
| `cartridges/` | 卡带（数据） | 谁都能加，不许改格式 |
| `tools/` | 服务、校验、索引、图标 | 技术对话 |
| `docs/` | 状态、待办、决策、日志 | **只有 leader 写 STATE/BACKLOG/DECISIONS** |

## 4. 开工顺序

1. 读 `docs/STATE.md` §1 和 §4 —— 现在什么状态、上一件在做什么。
2. 读 `docs/BACKLOG.md` 的 P0 —— 只做 P0。
3. 动手前确认要改的文件在谁的职责内（见上表）。
4. 收工：`node tools/validate.mjs` + `node --check` 跑通 → 写 `docs/journal/YYYY-MM-DD.md`。

## 5. 止损线

- 同一条路试到第 3 次还不行，停手报告，别换花样继续烧。
- 验收标准写下来之前先判「这个动作物理上能不能做」，做不到的当场改标准。
- 一轮最多装一次机（起一次服务、跑一次截图）。要第二次，先问。
- 没写 journal 不算做完。

## 6. 这台机器的坑

- **`file://` 打不开。** ES Module 与 Service Worker 都要求 secure context / http，双击 index.html 会白屏。必须 `node tools/serve.mjs`。
- **手机装 PWA 需要 https 或 localhost。** 局域网 http 只能"打开"，不能"安装"。本机安装不受影响。
- **回收站 API 是坏的。** 删文件用 Node `fs.unlinkSync`，别用 PowerShell `Remove-Item`。
- **Bash 的 PATH 偶尔会坏。** 兜底用 Node 绝对路径：`C:/Users/彬彬/.workbuddy/binaries/node/versions/22.23.4-6/node.exe`。
