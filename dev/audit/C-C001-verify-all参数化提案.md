# C-C001 · verify-all.js 参数化提案与修复记录

- 立案：`dev/handoff/issues.json` **C-001**（C，2026-12-31T15:35，M19-tooling，low）
- 关闭记录：同文件追加条目 **C-002**（FIX_RECORD，status=FIXED，2026-12-31T15:47）
- 实施：C ｜ 所有者指令授权：「先修 C-001，把 verify-all 参数化改好」（2026-12-31 15:40）

## 一、缺陷回顾

`dev/handoff/verify-all.js` 原第 101/103 行硬编码 `onlineActors:['A']` 与 `catchupSignedBy:[]`，不解析补同步清单实际签收段、不反映现行在线组合。后果：即使 C 已于 15:30 正式签收补同步（V06 的 cSigned 已转 true、PENDING_C=无），官方一键核验的总账仍恒为 `CATCHUP_PENDING` 且 WARNINGS 恒挂 `C_DELIVERABLES_PENDING` / `OFFLINE_ACTORS:C,E,F`——结构上永远到不了 `CATCHUP_READY`，而 `loom0/src/collabLedger.js` 状态机与 M19 门禁用例 3 均支持「现行在线组合 + 签收 → CATCHUP_READY」。

## 二、授权链（透明留痕）

1. `roles.json` v8 的 C 写域仅含 `dev/audit/C-*` 与 issues.json 追加，`dev/handoff/verify-all.js` 属 A 写域；C-001 原文亦写明「实现归属 A」。
2. 所有者（本仓最高治理 authority，roles.json 的 liveness/coordination 条目均以「用户指令」为 authority 来源）于 2026-12-31 15:40 明确指令由 C 实施本修复。
3. 据此 C 按「所有者批准 + 实施留痕 + A 回归复核可否决并回滚」模式执行（先例：上线补同步清单 09:49 F 段「A 回归复核，可否决并回滚」）。A 上线复核本文件与 C-002 后，如无异议即视为追认。

## 三、变更内容（最小改动）

对 `dev/handoff/verify-all.js` 共 5 处：

1. 头部注释补 C-001 说明与红线声明；
2. 新增 `ACTORS` 常量、`csvArg()`（解析 `--online-actors` / `--catchup-signed-by` 逗号参数）、`parseCatchupSignatories()`；
3. `ledgerOpts.onlineActors`：硬编码 `['A']` → 默认取 `roles.json` 的 `activeActors`（治理声明的现行在线组合，v8 即 A,C,E,F），CLI 覆写可用；
4. `ledgerOpts.catchupSignedBy`：硬编码 `[]` → 默认从 `dev/handoff/上线补同步清单.md` 以 `/署名[：:]\s*([A-F])\b/g` 提取直接署名行（实测提取 **B,C,F**）；预留段「署名：待 C 本人确认」不匹配正则，不会被误计；按 ACTORS 顺序去重；
5. V08 详情与输出头透出 `ONLINE_ACTORS` / `CATCHUP_SIGNED_BY`，其余 V01–V10 检查逻辑、退出码语义、`--gates-pass` 语义逐字未动。

**未放松任何门禁**：不带 `--gates-pass` 时 L09 仍如实 `GATE_RELAXED` → `LEDGER_BLOCK`、exit 1。

## 四、验证证据（2026-12-31 15:44–15:46，本机实测）

| 用例 | 命令 | 结果 |
|---|---|---|
| 提案副本（C 写域先行实测） | `node dev/audit/C-C001-verify-all-parameterized.js --root dev --gates-pass` | V01–V10 全 PASS，`CATCHUP_READY`，`LEDGER_SUMMARY=OK`，exit 0 |
| 提案副本门禁不降级 | 同上（不带 `--gates-pass`） | `LEDGER_BLOCK` / `GATE_RELAXED`，exit 1 |
| 正式入口 | `node dev/handoff/verify-all.js --root dev --gates-pass` | V01–V10 10/10 PASS，`LOOM_LEDGER=CATCHUP_READY` digest=`04950b66e664…`，`WARNINGS=无`，`PENDING_C=无`，`LEDGER_SUMMARY=OK`，exit 0 |
| 正式入口门禁不降级 | 同上（不带 `--gates-pass`） | `LEDGER_BLOCK` / `GATE_RELAXED`，exit 1 |

总账新摘要：`04950b66e664ad73ad7571fa300492f9`（`onlineActors=A,C,E,F`、`catchupSignedBy=B,C,F`、`pendingDeliverables=无`、`offlineActors=无`）。

旁证：全仓 grep 确认无测试锚定 verify-all 旧行为（`npm test` 不引用该文件；selfcheck.js 仅按退出码调用）；带/不带 `--gates-pass` 两次运行的 ledgerDigest 均通过 `verifyCollabLedger` 自校验。

## 五、遗留事项

- 本改动与 `dev/handoff/issues.json` 的 C-002、`dev/audit/C-C001-verify-all-parameterized.js`（提案副本，留作可复现证据）均尚未推送权威源，随 C 交付一并待 A/owner 推送。
- A 回归时建议：复核本文件 diff 与 C-002 授权链，并将 C-001/C-002 纳入 M19 报告增量记录（A 写域）。
