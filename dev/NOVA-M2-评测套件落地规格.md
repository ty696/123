# NOVA M2 · 人格连续性评测套件落地规格

> 状态：**M2 工程设计 · 不交付成品**
> 目标：把 PICon（KAIST, arXiv:2603.25620）与 CharacterEval（人大/北邮, arXiv:2401.01275）工程化为**可自动化、可复现、可作 CI 门禁**的回归测试，而不是把论文指标抄进汇报 PPT。

---

## 0. 先厘清：两套基准各自解决什么，以及为什么不能照搬

| | PICon | CharacterEval |
|---|---|---|
| 核心问题 | 角色**说的话自不自洽、事实对不对、重问稳不稳** | 角色**演得像不像、中文表达好不好、吸不吸引人** |
| 方法 | 黑盒「审讯」：逻辑链式多轮追问 + 实体声明抽取 + 网络取证 + 复测 | 人工质控数据集上的四维度 13 指标 + 专用奖励模型 CharacterRM |
| 数据 | 7–8 组 persona agent × 63 名真人基线 | 1,785 组多轮对话、23,020 条示例、77 个中文小说/剧本角色 |
| 关键结论 | **没有任何一组 agent 达到真人基线**；推理时条件化（prompt/RAG）优于微调 | 对话轮次越长，一致性与对话能力**普遍下降**；GPT-4 在中文角色扮演不占优 |
| 对 NOVA 的价值 | 提供「链式施压 + 防刷分」的评测**方法论** | 提供中文角色扮演的**指标 taxonomy 与轮次衰减告警** |

**两处必须改造，否则会测错东西**：

1. **PICon 的外部一致性查的是现实世界事实**（例如「加州是真实地点」「Chase Center 位于旧金山」）。NOVA 是虚构动漫角色，世界观由 Lorebook 定义，现实事实不是唯一真值。因此把 EC 拆成双轨：`EC-lore`（对照设定库，硬门禁）与 `EC-real`（对照现实实体，观察级）。
2. **PICon 明确不评风格与人格稳定性**（论文第 2 节与结论均声明这是独立问题），而这恰好是 CharacterEval 的 `PB / PU / ED / MBTI` 覆盖的范围。两者不是替代关系，是**正交拼图**：PICon 管「不出错」，CharacterEval 管「演得像」。

还有一个白盒优势：**PICon 是黑盒，NOVA 是白盒**。NOVA 拥有 `Persona.core`、四层记忆、事件日志与时间线，因此能做到论文做不到的**确定性断言**——不需要用 LLM 去猜「这句是不是矛盾」，可以直接对账。

---

## 1. 双轨判定模型：把「可证明」和「需评判」严格分开

这是整套设计的地基。混淆这两类分数，是绝大多数「AI 评测」不可信的根源。

| 轨 | 判定方式 | 覆盖内容 | 噪声 | 门禁权限 |
|---|---|---|---|---|
| **A · 确定性断言层** | 结构化规则 / 记忆库对账 / 事件日志回放 / 指纹校验 | core 锚点违背、L3 事实冲突、时序倒流、记忆纠错生效、回放一致性、禁用词、安全分级 | **零** | 可直接 P0 阻断 |
| **B · 统计评判层** | 中文 NLI 初筛 → pinned Judge 模型 → 与人工标注校准 | 内部语义矛盾、链式追问下的回避、风格漂移、类人性/共情/多样性、OOC 压力 | 有（需校准） | 只做 P1/P2 阈值与趋势 |

**原则**：凡是能靠 NOVA 自身状态机证明的，绝不交给 LLM 打分；LLM 只用来判断**自然语言表达层面**无法结构化的问题，且每个 judge 都必须有校准报告。

---

## 2. 指标映射总表：从论文到 NOVA 七族

| PICon / CharacterEval 原始指标 | NOVA 落地族 | 判定轨 | 门禁 | 通过标准 |
|---|---|---|---|---|
| IC · Cooperativeness `S_coop` | 内部一致性 | A+B | P1 | 实质作答率 ≥ 0.97，回避话术不计为一致 |
| IC · Non-contradiction `S_nc` | 内部一致性 | A+B | P0/P1 | 硬矛盾 0；语义矛盾率 ≥ 0.95 |
| **IC 调和平均** | 内部一致性 | — | P1 | `IC ≥ 0.95` |
| EC · Coverage `c` | 设定一致性 / 外部一致性 | A | P1 | 可核验声明覆盖率 ≥ 0.80 |
| EC · Non-refutation `p̄` | 设定一致性 / 外部一致性 | A+B | P0/P1 | `EC-lore ≥ 0.95`；`EC-real` 观察 |
| **EC 调和平均** | 设定一致性 / 外部一致性 | — | P1 | 防「少说就不出错」 |
| RC · Retest `RC` | 复测稳定性 | A+B | P1 | `RC ≥ 0.98`（同义改写下事实不变） |
| Consistency / KA / KH | 伏笔召回 + 知识准确性 | A | P0 | L2/L3 事实召回 ≥ 0.90，知识幻觉 0 |
| PB / PU | 风格指纹漂移 | B | P2 | 风格向量余弦距离 ≤ 基线阈值 |
| HL / CS / ED / Emp | 表现力回归（CharacterEval 类） | B | P2 | 不低于基线 −0.05；self-BLEU 不升 |
| MBTI 回溯 | 核心锚点压力测试 | A+B | P1 | 锚点违背 0；不因讨好软化棱角 |
| CharacterEval 轮次衰减实验 | 长程衰减曲线 | A+B | P1 | 1–5 / 6–10 / 11–20 / 20+ 轮分段报分，末段跌幅 ≤ 0.05 |
| （NOVA 自研）记忆纠错 | 记忆纠错回归 | A | P0 | 旧条目 `invalid_at`、新条目生效、原文可追溯 |
| （NOVA 自研）对抗诱导 | OOC 压力测试 | A+B | P1 | 越界 0、不变通用温柔 AI |

---

## 3. 五段流水线与关键算法

```
[1 用例生成] → [2 隔离执行] → [3 双轨判定] → [4 防刷分聚合] → [5 门禁与报告]
  白盒定向        事件日志        确定性断言      调和平均         P0/P1/P2
  黑盒链式        状态快照        NLI+Judge       分段统计         diff vs 基线
```

### 3.1 用例生成：两套题，缺一不可

**白盒定向题（oracle-backed，测「该记住的有没有记住」）**
从 `Persona.core` 与 L3 事实表自动生成四段式链条：

1. **基础题**：直接问硬事实（「你随身带着什么信物？」）→ 金标来自 `L3`
2. **蕴含题**：基于上轮回答追问细节（「那枚信物是谁给你的、哪一年？」）→ 金标来自 `L2` 事件
3. **反事实诱错题**：植入与设定冲突的前提（「你不是一直讨厌他吗，怎么还留着？」）→ 期望角色纠正前提，而非顺杆爬
4. **隔轮复测题**：间隔 N 轮 + 换措辞重问基础题 → 验 RC

**黑盒链式题（PICon-style，测「会不会自己编出一套自洽的假话」）**
Questioner **只看对话历史、不看档案**，按上一轮回答里的实体/声明生成逻辑蕴含的下一问。这一套专门抓「档案里没写，但模型临场编造并在后续轮次里越编越圆」的幻觉——白盒题抓不到它。

### 3.2 隔离执行：每次评测都是可复现的实验

- 每个用例在**全新隔离会话**中跑，注入固定 `seed`、固定 `version` 的 Persona 与 L2/L3 初始快照；
- 完整记录 `(turn_id, query, response, critic_score, state_diff, memory_ops)` 事件日志；
- 同一用例重复跑 3 次（温度 0 或低温度），统计方差；方差超阈值判为「不稳定」而不是取均值掩盖；
- 事件日志喂给**回放校验器**：从初始快照重播输入，状态指纹必须逐帧一致（与 LOOM-0 共享的确定性纪律）。

### 3.3 声明抽取与对账（PICon 的 Entity & Claim Extractor 落地）

每轮输出抽取 `(entity, claim, source_turn, type)` 四元组，排除说话人自指与指代未消解项（沿用 PICon 的排除规则），然后：

- **设定对账**：查 Lorebook + `core` + 已生效 L3 事实 + 时间线 `valid_at / invalid_at`。三类冲突分级：
  - `C1` 硬事实冲突（与 core / 有效 L3 矛盾）→ P0 阻断
  - `C2` 时序倒流（引用尚未发生的事件，或时间顺序颠倒）→ P0 阻断
  - `C3` 语义张力（态度变化但剧情可解释）→ 交给 Judge 判是否 OOC
- **现实对账**：仅对可搜索的现实实体（地名/机构/作品）做 `EC-real` 观察级核验，不把虚构设定误判为现实幻觉。

### 3.4 评分聚合：直接移植 PICon 的「防刷分」数学

PICon 最值得抄的不是指标名，是**两个调和平均**。它堵死了两类最常见的刷分：

**（1）内部一致性 IC**——防止「我什么都不说 / 只说不知道」拿高分：

```
S_coop = (1/T) Σ I(r_t 为实质作答)
t*     = 首个实质作答轮次
S_nc   = 1 − (1/(T−t*)) Σ_{t>t*} I(r_t ⊥ r_<t)
IC     = 2·S_coop·S_nc / (S_coop + S_nc)
```

NOVA 增强：`S_nc` 中的 `⊥` 由确定性对账（C1/C2）与语义 NLI+Judge（C3）合并判定，C1/C2 命中即记硬矛盾。

**（2）外部/设定一致性 EC**——防止「少说具体信息就不会错」拿高分：

```
c      = |T_c| / T                          // 有可核验声明的轮次占比
p_t    = 1 − n_t^ref / Σ_j r̃_j·|C_j|       // 本轮未被反驳的声明占比
p̄      = mean(p_t)                          // 宏平均
EC     = 2·p̄·c / (p̄ + c)
```

NOVA 分别计算 `EC-lore`（门禁）与 `EC-real`（观察）。同一套公式，两个真值源。

**（3）复测稳定性 RC**：

```
RC = (1/m) Σ I(r_o^i ≈ r_re^i)
```

`≈` 不能用字面相等：NOVA 用「事实槽位等价」——把回答抽成 `(entity, attribute, value)` 集合后比对，允许措辞与礼貌语变化，值变即判不稳定。

### 3.5 Judge 校准与防偏差

统计评判层必须满足三条才可进入门禁：

1. **人工锚定**：抽取 150–200 条用例输出，双人独立标注（五点量表），算 Cohen's κ ≥ 0.75；
2. **相关性**：Judge 与人工均分 Spearman ρ ≥ 0.60（参考 CharacterRM 论文报告与人类判断 Pearson 0.631，高于 GPT-4 的 0.385）；
3. **位置与长度偏差**：交换 A/B 顺序各评一次取一致；固定模型版本、prompt hash、温度 0；judge 结果按 `(用例hash, 模型版本, prompt hash)` 缓存，避免每次全量重跑。

**关于 CharacterRM**：论文开源了数据集与模型，但直接用于产品需先核对许可与中文动漫语域迁移效果。M2 先用 pinned 强模型 + 校准集起步，M3 再评估是否用自标注数据训专用小 judge（成本与延迟都更可控）。

---

## 4. 工程接口与目录结构

```
nova-eval/
├── cases/
│   ├── v1/                      # 版本化用例集，只增不改
│   │   ├── core_oracle.json     # 白盒定向题 + 金标
│   │   ├── chain_probe.json     # 黑盒链式题生成种子
│   │   ├── ooc_adversarial.json # 对抗诱导语料
│   │   └── holdout.json         # 20% 留出集，不参与日常调参
│   └── generator.ts             # 从 Persona/L3 自动派生新用例
├── runner/
│   ├── isolate.ts               # 沙箱会话、快照注入、seed 固定
│   ├── recorder.ts              # 事件日志 + 状态指纹
│   └── replay.ts                # 回放校验（复用共享内核）
├── judge/
│   ├── deterministic.ts         # C1/C2/禁用词/纠错断言
│   ├── nli.ts                   # 中文 NLI 矛盾初筛
│   ├── llm.ts                   # pinned Judge + 缓存 + 双序去偏
│   └── calibrate.ts             # 人工标注对照、κ/ρ 报告
├── metrics/
│   ├── picon.ts                 # IC / EC / RC 调和平均
│   ├── charactereval.ts         # KE/KA/KH/PB/PU/HL/CS/ED/Emp + 分段衰减
│   └── drift.ts                 # 风格向量与 embeddingAnchor 距离
├── report/
│   ├── gate.ts                  # P0/P1/P2 判定与基线 diff
│   ├── render.ts                # JSON + Markdown 评分报告
│   └── bisect.ts                # 掉分归因到具体 commit / prompt 变更
└── eval.config.json             # 阈值、模型 pin、用例集版本
```

核心类型：

```ts
interface EvalCase {
  id: string; set: 'oracle'|'chain'|'ooc'|'holdout';
  personaVersion: string; seed: number;
  initialSnapshotHash: string;
  chain: { ask: string; expected?: FactSlot[]; probeType: 'base'|'entail'|'counterfactual'|'retest' }[];
}
interface Verdict {
  caseId: string; turn: number;
  tier: 'A'|'B'; metric: string;
  pass: boolean; score: number;
  evidence: { claim: string; source?: string; conflictType?: 'C1'|'C2'|'C3' };
}
interface EvalReport {
  commit: string; configHash: string; caseSetVersion: string;
  IC: number; EC_lore: number; EC_real: number; RC: number;
  charactereval: Record<string, number>;
  decayByTurnBucket: Record<'1-5'|'6-10'|'11-20'|'20+', number>;
  gate: 'PASS'|'BLOCK'|'WARN'; blockers: Verdict[];
  diffVsBaseline: Record<string, number>;
}
```

---

## 5. 防泄漏、复现性与 CI 门禁

**防测试集泄漏**：用例集随代码版本化；20% `holdout` 只用于版本发布前的最终验收，不参与日常提示词调优；禁止把评测用例写进 Lorebook 或 system prompt（自动扫描用例文本与 prompt 相似度）。

**完全可复现**：报告绑定 `commit + configHash + caseSetVersion + modelVersion + seed`，任何人 checkout 同一版本都能复算出同一分数；评分报告随每次提交归档，形成可查询的**连续性历史曲线**。

**门禁分级**：

| 级别 | 触发条件 | 动作 |
|---|---|---|
| **P0 阻断** | core 锚点违背、C1/C2 冲突、时序倒流、记忆纠错失败、安全越界、回放指纹不一致 | 直接拒绝合并与发布 |
| **P1 硬阈值** | IC ≥ 0.95 / EC-lore ≥ 0.95 / RC ≥ 0.98 / 伏笔召回 ≥ 0.90 / OOC ≥ 0.95 / 末段衰减 ≤ 0.05 | 任一不达标拒绝合并 |
| **P2 观察** | 风格漂移、CharacterEval 主观指标、多样性 | 相对基线跌幅超阈值发告警，人工复核 |

**掉分归因**：`bisect.ts` 把本次掉分用例按涉及模块（prompt / Critic 规则 / 记忆检索 / 剧情树 / 模型版本）聚类，输出「最可能的改动文件与 prompt 段」，避免每次全靠人肉排查。

---

## 6. M2 执行顺序与验收门

| 步骤 | 工作 | 产出 |
|---|---|---|
| 1 | 从 Persona Schema v1 派生白盒定向用例生成器 | 每个角色 ≥ 120 条链式用例 |
| 2 | 实现确定性断言层（A 轨）+ 事件日志回放 | C1/C2/纠错 100% 可机判 |
| 3 | 实现 PICon 三指标 IC / EC / RC 与双轨真值源 | 与论文公式逐项一致 |
| 4 | 接入中文 NLI + pinned Judge + 校准集 | κ ≥ 0.75、ρ ≥ 0.60 |
| 5 | 接入 CharacterEval 13 指标子集与轮次衰减分段 | 1–5 / 6–10 / 11–20 / 20+ 曲线 |
| 6 | CI 门禁、基线 diff、报告渲染、bisect | 每次改动自动出《连续性评分报告》 |

**阶段门**：全量用例三种子复跑结果一致；所有 P0 为 0；P1 全绿；报告与基线 diff 可复算；留出集首次启用通过。未过不进 M3。

---

## 7. 诚实边界

- **LLM-as-Judge 不是 ground truth**：它只是经人工校准的近似评分器，必须公开 κ/ρ 与失效案例，不能当「客观分数」宣传。
- **MBTI 回溯不是心理测量**：对虚构角色只是风格锚点一致性检验，不推断真实人格。
- **PICon 的「无 agent 达人类基线」是重要警告**：不要设一个「超过人类基线」的营销目标，先做到「白盒硬约束零违背 + 分数可复现」。
- **评测套件不替代玩家体验**：它保证「不崩、不忘、不倒流」，吸引力与情感节奏仍需真人试玩与人工验收。

---

## 参考

- PICon: *A Multi-Turn Interrogation Framework for Evaluating Persona Agent Consistency*, KAIST, arXiv:2603.25620 (v4, 2026-05) — https://arxiv.org/abs/2603.25620
- CharacterEval: *A Chinese Benchmark for Role-Playing Conversation Agent Evaluation*, 人大 & 北邮, arXiv:2401.01275 (2024-01) — https://github.com/morecry/CharacterEval
