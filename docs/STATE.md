# STATE — 现在是什么样

## 1. 一句话状态

M0 基座已验收并提交（`12f32cc`）：能起服务、能渲染机壳、控制台干净。
但**外观被否**，下一件是 M0b——按 `docs/design/ui-direction.md` 重做视觉。

## 2. 能力状态

| 能力 | 状态 | 关键数据 |
| --- | --- | --- |
| 卡带规范 v1 | 已定稿 | 7 种题型：single / multi / fill / judge / short / codefill / codewrite |
| 卡带生成提示词 | 已定稿 | 自含式，含字段表 + 自检清单，可直接丢给任意 AI |
| M0 基座 | **已验收** | 服务 8787；路由 5 路；db 四 store；375/1440 无横向溢出；console 零报错 |
| 视觉（ui-direction v2） | **待重做** | 工业卡带机；卡带纯 CSS；仪表条 + 卡仓双栏 |
| 主机其余模块 | 未开始 | M1 卡带层 → M2 作答 → M3 判分 → M4 错题 → M5 PWA |
| 三份押题卷卡带 | 未开始 | 卷A/B/C，素材在 `C:\Users\彬彬\Desktop\exam\单片机\模拟卷` |

## 3. 没验完

- M0 的验收是自动探针 + 三档截图，**没在渊婵本人浏览器里手工点过**。
- headless 下 `--virtual-time-budget` 会截到白屏（IndexedDB 还没 resolve），
  验收必须用 CDP 探针，别用一次性 screenshot 参数。

## 4. 正在做

M0b 外观重做：按 `docs/design/ui-direction.md` 改 CSS 与 shelf 结构，提示词已备。

## 5. 等拍板才做

- 模块是否按 M0→M1→M2→M3→M4→M5 串行（建议串行；M6 卡带转录可并行）。
- AI 判分接哪家（已定：先留扩展位，不做）。

## 6. 已决定不做（别再提）

- **Electron 打包 exe**：选了 PWA，体积与依赖都不划算。
- **平台内实时解析 .md**：格式一漂就塌，评分点与知识点标签无处安放。改由提示词生成卡带。
- **题库云端同步 / 账号系统**：个人复习工具，不需要。
- **leader 对话写实现代码**：只做文档、拆活、给提示词、核代码、提交。越界过一次，不再犯。

## 7. 这台机器的坑

- `file://` 打不开（ESM + SW 都要 http），必须 `node tools/serve.mjs`。
- 手机装 PWA 需 https 或 localhost；局域网 http 只能打开不能安装。
- 回收站 API 坏，删文件用 Node `fs.unlinkSync`。
- Bash PATH 偶尔坏，兜底 Node 绝对路径。
