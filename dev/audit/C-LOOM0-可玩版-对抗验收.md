# LOOM-0 可玩版对抗性验收（T-14 · 状态一致性 / 作弊面 / 边界）

- **验收人**：C（独立验收 / 对抗审计）
- **日期**：2026-12-31
- **对象**：dev/loom0 可玩客户端（M1）+ 服务端排行榜链路（M4 体系）
- **方法**：独立算法交叉验证（态矢量模拟器，与稳定子 tableau 零共享代码）+ 隔离实例对抗探针（数据目录在系统临时目录，未触碰仓库内 .data）
- **探针与脚本（C 写域留痕，可复现）**：
  - `dev/audit/C-LOOM0-可玩版-对抗探针.mjs`（20 项攻击 + 持久化/篡改隔离闭环）
  - `dev/audit/C-LOOM0-内核态矢量交叉验证.mjs`（591 项独立复算）
  - `dev/audit/C-LOOM0-内核语义已知答案.mjs`（定向已知答案）

## 一、独立复算：客户端展示与内核一致性 —— PASS

1. **内核语义交叉验证 591/591 通过**：以独立实现的态矢量模拟器（复数矢量 + 约化密度矩阵，与 GF(2) tableau 算法完全不同）比对内核 `blochAll` / `entanglementGraph` 输出——定向用例 8 组 + 随机模糊 300 电路（n=1..3、长度 1..10）+ 纠缠图 60 组，逐 qubit 逐分量误差 < 1e-9，0 失败。布洛赫向量、纠缠关系、稳定子标签（Bell 态 XX/ZZ 实测）与量子力学基准一致。
2. **展示层数据来源结构性保证**：`state-view.js` 是对 `visual.js` 纯函数的直接拼装（视图层零副作用）；Node 服务版 `/kernel/*` 直接映射 `src/` 原文件（无拷贝），静态站点副本 15/15 逐字节一致（见 T-16 报告）。
3. **语义澄清记录（探针预期修正，非内核缺陷）**：
   - `M` 门确定性路径返回**本征值 ±1**（`expectation(Q)`），非 0/1 比特——|0⟩ 测 Z 得 +1 为正确语义；
   - H·S·H|0⟩ = |−i⟩（布洛赫 (0,−1,0)）——内核输出与态矢量基准一致，早期探针预期错误已修正。

## 二、作弊面：/api/board/submit 直连伪造 —— PASS（19/19 如期处置）

隔离实例（随机端口、临时数据目录）逐项攻击：

| 攻击 | 结果 |
|---|---|
| 伪造 claimed.gates=99 / fingerprint / score / depth | `CLAIM_MISMATCH` 拒绝 |
| 伪造关卡体（改 targetKey） | `FAIL_LEVEL_HASH` 拒绝（canonicalBoardPayload 以服务端权威关卡比对） |
| levelId 不在关卡池 | `FAIL_LEVEL_HASH` 拒绝 |
| A 关解法提交到 B 关 | **内核重放裁决**：重放证明达成目标才接受（本例恰为两关公共最优解，接受合法）；未达成即 `FAIL_SOLUTION` |
| 伪造 challenge 摘要 | `FAIL_DAILY` 拒绝（服务端复算覆盖客户端值，无法注入伪造字段） |
| date 提供但 challenge 缺失 | 服务端自动绑定每日关卡，levelId 不符即拒 |
| 门集外门 / CNOT c=t / CNOT 越界 | 全拒（judgeSolution 门禁） |
| 空序列 / 300 条超长 | `FAIL_SOLUTION` 拒绝 |
| 超预算解（目标态达成、门数 1+4>4） | 拒绝（预算门禁在目标态校验之后仍生效） |
| playerId 控制字符 / 超长 / 尖括号 | `FAIL_PLAYER` 全拒 |

**关键设计确认**：声称值一律不采信，落库 metrics/score/fingerprint 全部来自服务端按同一内核的重放结果（`verifyReplay`）；`canonicalBoardPayload` 对 level/challenge 做服务端权威覆写；写事务串行化（withLock）+ 落盘失败回滚。

## 三、边界 —— PASS

1. **32 步上限定位**：`MAX_INSTRS=32` 是客户端编辑器 UI 约束；服务端安全边界为 budget（实测 30 关 maxGates 4..11、maxDepth 3..8）+ `verifyReplay` 256 条硬上限 + 内核重放裁决——UI 约束被绕过不构成作弊路径（实测 300 条被拒）。
2. **持久化 fail-closed**：落盘记录篡改（改 score）后重启 → 整份 `board.json` 被**隔离不服务**（`FAIL_BOARD_INTEGRITY:[{seq:1,reason:FAIL_DIGEST}]` 入 recovery 日志、`board.quarantine-1.json` 留痕），从空榜冷启动——坏数据永不进入服务面。
3. **静态文件穿越**：`sendFile` 为 `path.resolve` + `startsWith(baseDir + sep)` 规范化防护；`/kernel/*` 白名单正则 `^[A-Za-z0-9_-]+\.js$` 禁止子路径；`/play/../..` 型穿越 403/404。

## 四、结论

**T-14 验收通过（VERIFIED）**。未发现可利用作弊路径、内核语义缺陷或门禁降级。探针 20/20 如期处置、交叉验证 591/591 一致、篡改隔离闭环有效。

署名：C
