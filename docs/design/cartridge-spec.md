# 卡带规范 v1（`overload-cartridge/1`）

这是**唯一契约**。主机不认任何别的格式；AI 生成卡带、人工录题、校验器、导入器，
都以本文为准。改结构必须升版本号，旧卡带要能继续读。

---

## 1. 心智模型

一张卡带 = 一场考试的全部数据：题面、选项、答案、解析、评分点、知识点标签。
主机负责渲染、计时、判分、记账。**卡带里不许出现任何 HTML 或脚本**，只放文本与数据。

## 2. 顶层字段

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `format` | string | ✅ | 必须是 `"overload-cartridge/1"` |
| `id` | string | ✅ | 全局唯一，小写字母/数字/连字符，如 `mcu-a`。导入时同 id 覆盖旧卡带 |
| `title` | string | ✅ | 卡带名，如 `卷 A · 基础覆盖` |
| `subject` | string | ✅ | 科目，如 `单片机原理及接口技术` |
| `duration` | number | ✅ | 建议答题时长（分钟），考试模式倒计时用 |
| `totalScore` | number | ✅ | 满分。校验器会核对与题目分数之和是否一致（允许 ±1 误差） |
| `date` | string | | `YYYY-MM-DD` |
| `note` | string | | 一句话说明，显示在卡带标签与卡槽 |
| `tags` | string[] | | 卡带级标签，如 `["期末","押题"]` |
| `sections` | Section[] | ✅ | 至少 1 个大题 |

## 3. Section（大题）

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | ✅ | 大题内唯一 |
| `type` | string | ✅ | `single` / `multi` / `fill` / `judge` / `short` / `codefill` / `codewrite` |
| `title` | string | ✅ | 如 `一、选择题` |
| `desc` | string | | 如 `每题 1 分，共 15 分` |
| `questions` | Question[] | ✅ | |

## 4. Question（题目）

通用字段：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `id` | string | ✅ | 全卷唯一，建议 `a-1-3`（卷-大题-题号） |
| `stem` | string | ✅ | 题干，**支持轻量 Markdown**（见 §6） |
| `points` | number | ✅ | 本题分值。fill 题型可省略，由各空分值相加 |
| `tags` | string[] | ✅ | **知识点标签，至少 1 个**。错题归堆全靠它，别写"综合""其他"这种废标签 |
| `explain` | string | | 解析，支持 Markdown。练习模式即时显示，考试模式交卷后显示 |
| `note` | string | | 题干下方的补充说明（如"评分放宽"） |

### 4.1 `single` 单选

```json
{ "id": "a-1-1", "stem": "……常被称为（　　）", "options": ["微处理器", "微控制器", "运算器", "存储器"], "answer": "B", "points": 1, "tags": ["单片机结构"], "explain": "……" }
```

- `options`：**不带** `A.` 前缀，按 A/B/C/D 顺序给。
- `answer`：选项字母，大写。

### 4.2 `multi` 多选

同上，`answer` 为字母数组：`"answer": ["A", "C"]`。

### 4.3 `fill` 填空

题干里用 `{{}}` 占位，占位数量必须等于 `blanks` 长度：

```json
{
  "id": "a-2-1",
  "stem": "单片机是将 CPU、{{}}、{{}}、定时器/计数器以及中断系统集成在一块芯片上的微型计算机。",
  "blanks": [
    { "accept": ["存储器", "存储器（RAM/ROM）", "RAM和ROM"], "tags": ["单片机结构"] },
    { "accept": ["I/O接口", "IO接口", "输入输出接口"], "tags": ["单片机结构"] }
  ],
  "tags": ["单片机结构"]
}
```

- `accept`：**可接受答案列表**，命中任一即得分。写宽一点，别只写一个标准答案。
- 每空默认 1 分；需要不同权重时给该空加 `points`。

### 4.4 `judge` 判断

```json
{ "id": "a-3-1", "stem": "单片机本质上就是一种 CPU。", "answer": false, "points": 1, "tags": ["单片机结构"], "explain": "……" }
```

`answer` 必须是布尔值，不是 `"√"` / `"×"`。题干里不要再写 `（　　）`。

### 4.5 `short` 简答

```json
{
  "id": "a-4-1",
  "stem": "简述单片机响应中断的条件。",
  "points": 5,
  "tags": ["中断系统"],
  "answer": "① **EA = 1**……（Markdown）",
  "rubric": [
    { "text": "EA = 1", "points": 1 },
    { "text": "对应中断源允许位为 1", "points": 1 }
  ]
}
```

- `answer`：参考答案全文。
- `rubric`：评分点，**分数之和应等于 `points`**。用户按点勾选自评。

### 4.6 `codefill` 程序填空

```json
{
  "id": "a-5-1",
  "stem": "下面的程序……请在 ①②③ 处填入正确内容。",
  "code": "void main(void)\n{\n    for(i = ① ; ② ; ③ )\n    …",
  "givenTitle": "待补全程序",
  "slots": [
    { "mark": "①", "accept": ["0"], "points": 3, "explain": "下标从 0 开始" },
    { "mark": "②", "accept": ["i<8", "i < 8", "8>i"], "points": 3 },
    { "mark": "③", "accept": ["i++", "i=i+1", "++i", "i+=1"], "points": 3 }
  ],
  "points": 9,
  "tags": ["程序分析"]
}
```

- 代码里的 `①②③` 会被原地替换成输入框。
- `where: "after"` 的空**不在代码里**，会列在代码下方（配 `prompt` 说明问什么）：

```json
{ "mark": "④", "where": "after", "prompt": "若把 delay(2) 改成 delay(200)，现象会是", "accept": ["闪烁"], "points": 2.5 }
```

- 比较时忽略所有空白与大小写，`0xB1` 与 `0xb1` 等价。**别依赖这个做等价**，该写进 `accept` 就写。

### 4.7 `codewrite` 程序改写

```json
{
  "id": "a-5-3",
  "stem": "请参照上述程序的写法，改写为……",
  "given": "#include <reg51.h>\n…",
  "givenTitle": "已调试通过的程序",
  "req": ["从 P1.0 到 P1.7 依次点亮", "到 P1.7 后折返", "程序完整可独立运行"],
  "answer": "**写法一**……（Markdown，可含代码块）",
  "rubric": [
    { "text": "保留原有结构（头文件、delay、while(1)）", "points": 3 },
    { "text": "能产生往返效果", "points": 8 }
  ],
  "points": 15,
  "tags": ["综合编程"]
}
```

- `req`：要求清单，逐条渲染。
- 用户答案存在 `attempts` 里，纯文本，不执行、不编译。
- 自评按 `rubric` 勾选。

## 5. 分数自洽规则（校验器会查）

1. `totalScore` ≈ 所有题目 `points` 之和（±1）。
2. `short` / `codewrite` 的 `rubric` 分数之和 = 该题 `points`。
3. `codefill` 的 `points` = 所有 `slots[].points` 之和。
4. `fill` 的 `points` = 所有 `blanks[].points` 之和（未写则按每空 1 分）。
5. `single` / `judge` 的 `points` 默认 1。

## 6. 文本里的轻量 Markdown（只支持这些）

`**粗体**`、`` `代码` ``、`| 表格 |`、`- 列表`、`1. 列表`、`> 引用`、```` ``` ```` 代码块、
`###` 三级标题。**不支持** HTML、图片、链接、嵌套列表。表格每行列数必须一致。

## 7. 命名与标签约定

- 标签用短名词，控制在 **12 个以内**，全卷复用。单片机建议：
  `单片机结构` `存储器结构` `机器周期` `并行口` `中断系统` `中断优先级`
  `定时器方式` `定时器初值` `串行口` `波特率` `数码管` `按键消抖` `C51语法` `程序分析` `综合编程`
- 不要出现「综合」「基础」「其他」这种无法定位的标签，它们会让错题归堆失效。
