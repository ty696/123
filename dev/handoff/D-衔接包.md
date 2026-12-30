# 账号 D 衔接包（A · B · D 三方协作，2026-12-30 21:31）

> 用户补入 D 端与 A/B 协作完成 LOOM-0 / NOVA。本包是 D 的**唯一入口**，无需 GitHub 写凭据即可开工。
> 权威源：`https://github.com/ty696/123` 的 `main` 分支 `dev/`；**只写 `dev/**`，绝不触碰 `myjzl.com` 根文件**。

## 1. 三分钟启动（复制即可跑）

```bash
git clone --depth 1 --branch main https://github.com/ty696/123.git
cd 123/dev
node audit/independent-recompute.js --root . --live
node ../dev/loom0/test/m16.js 2>/dev/null || (cd loom0 && npm test)
(cd nova && npm test)
```

第 3 条是**独立复算脚本**（A 用独立实现编写，不 import A 的 `src`/`eval`/`test`），D 可直接复用或另写独立断言；退出码 0 表示 13/13 全绿。若 D 要独立实现，请只读取 `server/*.js`、`src/contract.js`、`handoff/tasks.json`、`handoff/receipts.json` 与线上只读端点，不复用 A 的校验模块。

## 2. D 的归属（唯一权威表见 `dev/handoff/roles.json` v3.0.0）

| 项 | 内容 |
|---|---|
| **可写** | `dev/audit/D-*.md`、`dev/audit/D-*.js`、`dev/audit/D-tooling/**`、`dev/handoff/issues.json`（仅追加 `D-001` 起条目，不改写既有条目） |
| **只读** | 全部 `dev/`、线上只读端点（`https://loom0-m4-api.app.workbuddy.host/api/health?sharecode=RKTNIURQ7G` 等） |
| **禁止** | 改动 `src/`、`eval/`、`test/`、`server/**`、`.data/`、`data/campaign.json`、`tasks.json`、`receipts.json`、`协作看板.md`、`协作纪要.md`、`roles.json`、`三方分工协议.md`、本衔接包、`myjzl.com` 根文件；覆盖 A 署名审计文件；代签 A/B 回执；伪造真实人工标注或真实 LLM 评分 |

**与 A/B 的分工**：A 管协议/评测/门禁并已补位完成首轮独立复算（`dev/audit/M0-M16-独立复算报告.md`）；B 管服务/数据/线上运维；**D 提供第三方视角的独立验收与线上只读取证**，并补齐 A/B 都无法伪造的真实标注采集规范。

## 3. 首轮交付（小、明确、无需写凭据）

1. **`dev/audit/D-首轮独立验收.md`**（必交，10–20 分钟可完成）：
   - 独立复算 M0–M16 结论与 15 条真实回执链（末端 `fdc1fc34e3fde3db6048305a25254926`）；
   - 独立访问线上只读端点 `/api/health`、`/api/levels`、`/api/board/top`、`/api/community`，与 `HTTP_CONTRACT`（15 路由、`1.1.0-m7`）对照，记录真实 HTTP 状态码与关键响应字段；
   - 给出至少 5 条可核验断言，以及「通过 / 异常」明确结论；
   - 署名 `D`，**不冒充 A 或 B**，不改写 A 的 `M0-M16-独立复算报告.md`。
2. **`dev/handoff/issues.json`**（仅有真实缺陷时追加）：
   ```json
   {"id": "D-001", "severity": "HIGH", "reporter": "D", "target": "dev/loom0/server/http.js",
    "repro": "可执行复现步骤", "evidence": ["可核验输出或摘要"], "status": "OPEN", "createdAt": "2026-12-30"}
   ```
   `status` 仅 `OPEN` / `CONFIRMED` / `FIXED` / `DISPUTED`；A 复核后标记 `CONFIRMED`，B 修复后由 A 标记 `FIXED`，**任何角色不得删除条目**，D 不回写除自身缺陷状态以外的字段。无缺陷时保持 `[]`，不制造虚假问题。

## 4. 后续任务队列（按顺序推进，每次只领一项）

| 编号 | 交付物 | 目标 |
|---|---|---|
| D-02 | `dev/audit/D-真实标注采集规范.md` + `dev/audit/D-tooling/`（可选空表单模板） | 为 NOVA 真实人工标注设计抽样、盲态分配、标注员指南、κ 一致性复核与导入格式；**只写规范与空模板，绝不生成伪造标注数据** |
| D-03 | `dev/audit/D-线上只读冒烟记录.md` | 对公网只读端点做周期性只读取证，核对契约漂移与 `myjzl.com` 站点健康，异常写 `issues.json` |
| D-04 | `dev/audit/D-发布对外一致性核验.md` | 独立核对 M16 正式发布包与对外披露（`PROXY_ONLY_DISCLOSED`），拦截夸大宣称 |

## 5. 协作与合并规则

- D 无需 GitHub 写凭据：在本地产出 `D-*` 文件后交给 A（或用户转交），A **原样合入并保留 D 署名**，不修改 D 的结论；若有异议按 `issues.json` 的 `DISPUTED` 流程书面记录，不静默删除。
- 如 D 具备写凭据，可放 `/root/.codebuddy/loom0-github.env`（权限 600），**绝不粘贴到聊天或写入文件**；推送前须遵守 `FAIL_REMOTE_AHEAD`：远端 HEAD 与本端基线不同则先拉取合并，禁止强推。
- M9 回执链 `actor` 仍仅 `A` / `B`，15 条真实回执与 `boardDigest=f99b23f6196a092fd735a4ea5e066ce2` 不因 D 加入而改写；D 的验收结论以署名报告与 `issues.json` 生效，A 复核后可把摘要或缺陷编号作为 A 自身合法回执的 `evidence`。
- **真实性红线**：不伪造真实人工标注、不伪造真实 LLM 调用、不把 `offline-proxy-v1` 表述为真实模型评分；当前宿主未配置 `NOVA_LLM_*`，NOVA 生产态为 `PROXY_ONLY_DISCLOSED`。

## 6. 给用户转交 D 的话术

> 读取 `https://raw.githubusercontent.com/ty696/123/main/dev/handoff/D-衔接包.md` 与 `dev/handoff/roles.json`（`loom0-roles-3.0.0`），按 D 角色开展第三方独立验收与线上只读取证；只需只读公开仓库即可开工，先跑 `node audit/independent-recompute.js --root . --live`，首轮交付 `dev/audit/D-首轮独立验收.md`（可附 `dev/handoff/issues.json` 的 `D-` 前缀条目）。只写 `dev/audit/D-*` 与 `issues.json` 追加，不改实现与回执链，不伪造真实标注或真实 LLM 评分，凭据不要粘贴到聊天。
