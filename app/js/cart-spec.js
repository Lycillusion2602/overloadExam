// ============================================================================
// cart-spec.js —— 内置卡带书写规范与通用 AI 生成提示词（一键复制给任意 AI）
// ============================================================================

export const CARTRIDGE_PROMPT = `你是「OVERLOAD 试卷卡带生成器」。请把下面提供的资料转换成 OVERLOAD 答题机可直接导入的标准 JSON 卡带。

【输出硬规则】
1. 只输出一个 \`\`\`json 代码块，不要任何开场白、解释、总结。
2. 必须是严格合法的 JSON：严禁 // 注释、严禁尾逗号、字符串内换行必须写成 \\n、代码里的双引号必须转义为 \\"。
3. 若下面给的是【已有试卷/题库】：原样保留题目与参考答案，绝不擅自改题或改答案；若给的是【笔记/提纲/PPT】：围绕高频考点命制高质量模拟题并给出准确答案与解析。

【在这里粘贴你的试卷、题库或复习笔记】

━━━━━━━━━━━━━━━━━━━━
一、顶层结构（字段名严禁改动）
━━━━━━━━━━━━━━━━━━━━
{
  "format": "overload-cartridge/1",
  "id": "course-ch1",
  "title": "第 1 章 · 核心考点",
  "subject": "科目名称",
  "duration": 60,
  "totalScore": 100,
  "date": "2026-12-23",
  "note": "一句话说明考查范围或题型侧重",
  "tags": ["期末"],
  "sections": [ ... ]
}
- format：固定为 "overload-cartridge/1"
- id：仅允许小写字母、数字、连字符（如 net-ch4），必须以字母或数字开头，严禁大写字母、下划线或中文
- subject：同一门课的不同卡带请保持 subject 名称完全一致（用于自动建文件夹与同科目随机抽题）
- duration：整数分钟（正整数）
- totalScore：必须与全部题目 points 之和严格相等（先按大题算小计再求和，避免算错）
- sections：至少 1 个大题；每个 section 结构：
  { "id": "s-1", "type": "single", "title": "一、选择题", "desc": "每题 2 分，共 20 分", "questions": [ ... ] }
- section.type 仅限 7 种：single / multi / fill / judge / short / codefill / codewrite

每题通用字段：
  id       全卷唯一（仅小写字母/数字/连字符，如 s-1-1）
  stem     题干，支持轻量 Markdown（**粗体**、\`行内代码\`、\`\`\`代码块\`\`\`、表格、列表；严禁 HTML 标签）
  points   正数（fill 不写时默认按各空 1 分相加）
  tags     非空数组，至少 1 个具体知识点标签（如 ["TCP拥塞控制"]，严禁用「综合」「基础」「其他」）
  explain  解析（20~80 字）：说明「为什么对 + 易错点/干扰项错因」；所有客观题必写

━━━━━━━━━━━━━━━━━━━━
二、七种题型书写规则
━━━━━━━━━━━━━━━━━━━━
1) single（单选）
   - options 为 2~6 个纯文本数组，**严禁自带 "A. " / "A、" 前缀**（应用会自动编号并随机打乱选项顺序）
   - answer 为单个大写字母（如 "B"），必须在 options 范围内
   - 尽量避免写「以上都对」「A和B都正确」这类依赖位置的选项；若原卷如此则原样保留

2) multi（多选）
   - 同 single，answer 为大写字母数组，如 ["A", "C"]

3) fill（填空）
   - 题干用 {{}} 标记每一个空，{{}} 个数必须严格等于 blanks 数组长度
   - blanks 每项：{ "accept": ["标准答案", "常见等价写法1", "等价写法2"], "tags": ["知识点"] }
   - 每个空的 accept 必须非空；尽量补全缩写、中英文、符号等常见等价答案（判分会自动忽略大小写、空格和常见中英文标点）
   - 每空默认 1 分；若非 1 分需在每空写 "points": 2，并在题级写对应总 points

4) judge（判断）
   - 题干为陈述句，末尾不留括号
   - answer 必须是布尔值 true 或 false，**严禁写 "√" / "×" / "对" / "错"**

5) short（简答）
   - 必填 answer（完整参考答案，支持分点 Markdown）与 rubric（评分点数组）
   - rubric 每项：{ "text": "得分要点描述", "points": 2 }，各项 points 之和必须严格等于本题 points

6) codefill（程序填空）
   - 必填 code（程序代码，用 ①②③ 标出空位）与 slots（槽位数组）
   - slots 每项：{ "mark": "①", "accept": ["0"], "points": 2, "explain": "该空解析" }
   - 若有代码外的追问，在该项加 "where": "after", "prompt": "追问内容"
   - slots 各项 points 之和必须严格等于本题 points

7) codewrite（程序改写 / 编程题）
   - 字段：givenTitle（可选）、given（参考代码，可选）、req（要求数组，可选）、answer（参考解答 Markdown）、rubric（评分点数组）
   - rubric 各项 points 之和必须严格等于本题 points

━━━━━━━━━━━━━━━━━━━━
三、最小合规样例（严格参照此结构）
━━━━━━━━━━━━━━━━━━━━
{
  "format": "overload-cartridge/1",
  "id": "demo-sample",
  "title": "示例 · 精简卡带",
  "subject": "计算机网络",
  "duration": 15,
  "totalScore": 10,
  "note": "覆盖单选、填空、判断、简答四类基础题型",
  "tags": ["期末"],
  "sections": [
    {
      "id": "s-1",
      "type": "single",
      "title": "一、选择题",
      "desc": "每题 2 分",
      "questions": [
        {
          "id": "s-1-1",
          "stem": "TCP 协议工作在 OSI 参考模型的（　　）",
          "options": ["网络层", "传输层", "会话层", "应用层"],
          "answer": "B",
          "points": 2,
          "tags": ["体系结构"],
          "explain": "TCP 与 UDP 均位于传输层；IP 位于网络层，HTTP 位于应用层。"
        }
      ]
    },
    {
      "id": "s-2",
      "type": "fill",
      "title": "二、填空题",
      "desc": "每空 1 分",
      "questions": [
        {
          "id": "s-2-1",
          "stem": "IPv4 地址长度为{{}}位，IPv6 地址长度为{{}}位。",
          "blanks": [
            { "accept": ["32", "32位", "32bit"], "tags": ["IP协议"] },
            { "accept": ["128", "128位", "128bit"], "tags": ["IP协议"] }
          ],
          "tags": ["IP协议"],
          "explain": "IPv4 为 32 位（4 字节），IPv6 扩展为 128 位（16 字节）。"
        }
      ]
    },
    {
      "id": "s-3",
      "type": "judge",
      "title": "三、判断题",
      "desc": "每题 1 分",
      "questions": [
        {
          "id": "s-3-1",
          "stem": "UDP 协议在发送数据前需要通过三次握手建立连接。",
          "answer": false,
          "points": 1,
          "tags": ["传输层"],
          "explain": "需要三次握手建立连接的是 TCP，UDP 是无连接协议。"
        }
      ]
    },
    {
      "id": "s-4",
      "type": "short",
      "title": "四、简答题",
      "desc": "本题 5 分",
      "questions": [
        {
          "id": "s-4-1",
          "stem": "简述 TCP 流量控制与拥塞控制的区别。",
          "points": 5,
          "tags": ["TCP控制"],
          "answer": "1. **流量控制**是端到端的点对点控制，防止发送方发得太快导致接收方缓存溢出（滑动窗口 rwnd）。\\n2. **拥塞控制**是全局网络控制，防止过多数据注入网络导致路由器过载（拥塞窗口 cwnd）。",
          "rubric": [
            { "text": "指出流量控制针对接收方缓存（点对点 / rwnd）", "points": 2.5 },
            { "text": "指出拥塞控制针对整个网络负载（全局 / cwnd）", "points": 2.5 }
          ]
        }
      ]
    }
  ]
}

━━━━━━━━━━━━━━━━━━━━
四、输出前逐条自检（不通过则修正后再输出）
━━━━━━━━━━━━━━━━━━━━
□ JSON 严格合法（无 // 注释、无尾逗号、字符串内引号与换行已正确转义）
□ format 为 "overload-cartridge/1"，所有 id 仅含小写字母/数字/连字符且全卷唯一
□ 每题都有非空 tags；所有客观题都有 explain；options 不带 "A." 前缀
□ judge 的 answer 是 true / false 布尔值
□ 每道 fill 的 {{}} 数量 === blanks 数量，每个空 accept 非空
□ codefill 的 points === slots 之和；short / codewrite 的 points === rubric 之和
□ 顶层 totalScore === 全部题目 points 之和（一位不差）

现在直接输出 \`\`\`json 代码块。`;
