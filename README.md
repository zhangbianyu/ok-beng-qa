# okbeng-qa

给《okbeng》（`D:\game\okbeng`）做的自动化测试项目，最终形态是一个会自己决定「下一轮测什么」的 Agent。

> **一句话理解这个项目**  
> 先把游戏变快变成「可复现、可观测」的，再让 Agent 去调度它。  
> 这里做的不是「让大模型学会玩游戏」，而是「让它指挥一套能精确重放的测试」。

---

## 现在到哪了

**阶段 P0 / 共 6 个阶段，进行中（5 / 7 项）。**

已完成：能起服务打开游戏、`System.import('cc')` 成功、拿到 `GameController` 实例（251 个字段可读）、探查报告已填实、**快照模块**（43 个字段，`phase` 可从 `state` 推导）。

下一步：固定 seed 三次哈希一致（P0 唯一门禁）→ 字段存在性自检。**哈希不一致不许进 P1。**

进度表见 [docs/里程碑.md](docs/里程碑.md)，每个阶段做什么见 [docs/02-开发流程.md](docs/02-开发流程.md)。

**新开窗口继续开发** → 复制 [docs/00-新窗口开场白.md](docs/00-新窗口开场白.md) 里那段提示词。

---

## 为什么要有这个项目

游戏现在已经有一套很好的分层测试习惯（见 `okbeng/docs/调试与测试.md`）：判定逻辑跑 sim、视觉看编辑器预览、手感上真机。缺的是中间那层——**改完一堆东西之后，怎么在 15 分钟内知道有没有把别的地方碰坏**。

人工回归的问题不是慢，是**不可复现**：同一局不可能玩两次，所以「刚才那个 bug 怎么复现」永远说不清。

这个项目的目标就是把这件事变成：一条命令、一份报告、一个能精确重放的 seed。

---

## 三条硬规矩

后面所有开发都受这三条约束，违反任何一条，做出来的东西都不可信。

1. **不可复现的测试等于没有测试。**  
   每个 episode 必须带 seed，失败必须能用 `seed + 动作序列` 精确重放。做不到就不许往下走（见 P0 验收）。
2. **断言优先，Agent 兜底。**  
   能用 `if` 判断的，不问 LLM。Agent 的职责是「决定测什么」和「组织证据」，不是「判断对错」。
3. **不改游戏的业务代码。**  
   走零改动路线（P0 会验证可行性）。万不得已要改，只能加在 `DEBUG` 分支里，且不进正式包。

---

## 目录规划

```
okbeng-qa/
├── README.md                  ← 你在这里
├── docs/                      方案与流程（先读这个）
│   ├── 00-新窗口开场白.md      ← 开新对话时复制这里
│   ├── 01-总体方案.md
│   ├── 02-开发流程.md         ← 开发时对着这个走
│   ├── 03-新手必读.md         ← 没做过 Agent 先读这个
│   ├── 04-技术约定.md         ← 命名/契约/DSL
│   ├── 05-排错手册.md
│   ├── 06-构建与产物.md
│   ├── 探查报告.md            ← P0 实测结论（已填）
│   └── 里程碑.md              ← 进度勾选
├── tools/
│   ├── build/                 web-mobile 构建配置
│   └── qa/
│       ├── serve.py           本地静态服务（标准库，零依赖）
│       ├── probe/             P0：探测与快照（probe.py / snapshot.py / hash.py）
│       ├── lib/               公共工具（browser.py / seed.py / snapshot.py）
│       ├── driver/            P1：触摸驱动
│       ├── replay/            P1：录制与回放
│       ├── asserts/           P2：断言库
│       ├── agent/             P3：Agent 层
│       └── inject/            P4：故障注入
├── requirements.txt           Python 依赖
├── episodes/                  语义动作脚本（可读、可回放）
├── traces/                    运行时产物（不进 git）
└── reports/                   测试报告（不进 git）
```

`tools/qa/**/*.mjs` 是切 Python 之前用 Node 写的参考实现，**已冻结**，不要在其上继续开发，迁移完删除。

**技术栈**：Python 3.13 + Playwright（CDP 驱动触摸）+ pytest（断言）+ LangGraph（P3 编排）。不变的是「不改游戏、断言优先、seed 可复现」这三条。

游戏仓库 `D:\game\okbeng` **不产生任何改动**，除非 P0 结论要求走 B 路线。

---

## 怎么开始

```bash
cd D:\game\okbeng-qa

# 0. 装依赖（只需一次）
python -m pip install -r requirements.txt

# 1. 起本地服务，浏览器打开 http://127.0.0.1:7456 就能玩
python tools/qa/serve.py

# 2. 一条命令验证产物是否可驱动（自带服务 + headless Chrome）
python tools/qa/probe/probe.py "D:/game/okbeng/build/web-mobile-001"
```

`serve.py` 只用标准库。探测与驱动用 **Playwright for Python**，浏览器直接复用本机 Chrome（`channel="chrome"`），不用额外下载 Chromium。

> 不要双击 `index.html` 打开——`file://` 下浏览器禁止 `fetch`，SystemJS 读不到 import map，引擎不会启动，只有灰屏。原因见 [06-构建与产物](docs/06-构建与产物.md) 的常见问题。

---

## 文档索引

| 文档                         | 什么时候读                    |
| -------------------------- | ------------------------ |
| [00-新窗口开场白](docs/00-新窗口开场白.md) | **新开对话继续开发时，先复制这里那段提示词** |
| [01-总体方案](docs/01-总体方案.md) | 想搞清「这东西整体长什么样、为什么这么设计」   |
| [02-开发流程](docs/02-开发流程.md) | **开发时随时对照**，每个阶段的产出与验收标准 |
| [03-新手必读](docs/03-新手必读.md) | 没做过 Agent，先花 15 分钟建立概念   |
| [04-技术约定](docs/04-技术约定.md) | 写代码前，确认命名、契约、动作 DSL      |
| [05-排错手册](docs/05-排错手册.md) | 跑不通的时候先查这里               |
| [06-构建与产物](docs/06-构建与产物.md) | 每轮测试前重建 web-mobile，含参数与自检 |
| [里程碑](docs/里程碑.md)         | 每完成一步就勾一下                |



---

## 和游戏仓库的关系

|      | okbeng（游戏） | okbeng-qa（本项目） |
| ---- | ---------- | -------------- |
| 作用   | 被测试对象      | 测试与测试 Agent    |
| 改动   | 默认不动       | 持续演进           |
| 依赖方向 | 不反向依赖      | 单向依赖游戏的构建产物    |

**单向依赖**很关键：测试挂了不能影响游戏发布，游戏发版也不用等测试。

### 「构建产物」具体指哪一个

只指 **`D:\game\okbeng\build\web-mobile`**，不指 `wechatgame` 系。

| 产物 | 关键文件 | 能否被本方案驱动 |
|---|---|---|
| `build/web-mobile-001` | `index.html` | ✅ 有网页入口，Playwright 直接接管 |
| `build/wechatgame` / `-001` | `game.js`、`project.config.json` | ❌ 小游戏工程包，只能被微信开发者工具打开 |
| `build/openpaas` / `-001` | `main.js`、`dist` | ❌ 无网页入口 |

原因是 `wechatgame` 包没有 `index.html`，也没有可注入脚本的运行时；它的 `openDataContext/`（好友排行）在浏览器里根本不运行。

这与「发布用哪个包」不冲突：**同一份 TS 源码构建出的 web-mobile 与 wechatgame 玩法逻辑一致**，差异只在微信适配层（`wx.*`）与渲染后端。所以拿 web-mobile 做回归是成立的，前提是那两块 `wx` 逻辑按约定不在覆盖范围内。

⚠️ **产物会过期**：web-mobile 只是某一次构建的快照。源码改了但没重新构建，测的就是旧代码。所以每次开测前先确认 `build/web-mobile-001/assets/main/index.js` 的修改时间**晚于** `assets/scripts/game/GameController.ts`。这栏也记在报告的 `buildVersion` 里。
