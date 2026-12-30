# 账号 D 衔接包（完整承接原 C 角色与交接单，A / B / D 三方协作）

> 用户决定：**把 C 端角色给 D，并把此前给 C 的交接单直接转交 D**；2026-12-30 21:47 用户确认**新增端已按 D 端协作**，故现行三方为 A / B / D，署名与缺陷 `reporter` 统一写 `D`。
> 本包与原 C 交接单等价（`C-衔接包.md` 保留为等价入口，若两份文字有出入，一律以本包、`dev/handoff/三方分工协议.md` 与 `dev/handoff/roles.json`（`loom0-roles-5.0.0`，`rolesDigest=81a2a8f113600f61e0be0cfadd3bbd6f30cd48c07b385a8e274bacd71ebe0de5`）为准）。
> 权威源：`https://github.com/ty696/123` 的 `main` 分支 `dev/`；**只写 `dev/**`，绝不触碰 `myjzl.com` 根文件**；无需 GitHub 写凭据即可开工。

## 1. 三分钟启动（复制即可跑）

```bash
git clone --depth 1 --branch main https://github.com/ty696/123.git
cd 123
(cd dev/loom0 && npm test)
(cd dev/nova && npm test && node --test server/llmProvider.test.js)
(cd dev && node audit/independent-recompute.js --root . --live)
```

`audit/independent-recompute.js` 是 A 补位时用独立实现编写的复算脚本（不 import A 的 `src`/`eval`/`test`），可作基线核验；但 D 的独立验收报告应写**自己的独立断言**，不复用 A 的 `test/m*.js` 与 `eval/*.js`。

## 2. D 的归属（= 原 C 角色）

| 项 | 内容 |
|---|---|
| **可写** | `dev/audit/**`（不覆盖 A 署名的 `M0-M16-独立复算报告.md` 与 `independent-recompute.js`）、`dev/handoff/issues.json`（仅追加，不改写既有条目） |
| **只读** | 全部 `dev/`、线上只读端点（`https://loom0-m4-api.app.workbuddy.host/api/health?sharecode=RKTNIURQ7G` 等） |
| **禁止** | 改动 `src/`、`eval/`、`test/`、`server/**`、`.data/`、`data/campaign.json`、`tasks.json`、`receipts.json`、`协作看板.md`、`协作纪要.md`、`roles.json`、`三方分工协议.md`、本衔接包、`myjzl.com` 根文件；覆盖 A 署名审计文件；代签 A/B 回执；伪造真实人工标注或真实 LLM 评分 |

**与 A/B 的分工**：A 管协议/评测/门禁并已补位完成首轮独立复算；B 管服务/数据/线上运维；**D 作为与实现方解耦的独立验收 / 对抗审计方**，专攻凭据泄露、盲态泄漏、回执伪造、契约漂移、快照冲突、LLM 降级伪装与线上只读一致性；只报缺陷与复现，不代修、不代签。

## 3. 首轮交付（即原 C 交接单，无需写凭据）

1. **`dev/audit/M0-M15-独立复算报告.md`**：独立实现断言，不复用 A 的 `test/m*.js` 与 `eval/*.js`，逐项核对 M0–M15 结论、M8/M10/M12/M15 证据封条、线上只读健康，**署名 `D`**。若扩展到 M16，另存 `dev/audit/D-M0-M16-独立复算报告.md`，不覆盖 A 署名文件。
2. **`dev/handoff/issues.json`**（仅有真实缺陷时追加，无缺陷保持 `[]`）：
   ```json
   {"id": "D-001", "severity": "HIGH", "reporter": "D", "target": "dev/nova/server/http.js",
    "repro": "可执行复现步骤", "evidence": ["可核验输出或摘要"], "status": "OPEN", "createdAt": "YYYY-MM-DD"}
   ```
   `status` 仅 `OPEN` / `CONFIRMED` / `FIXED` / `DISPUTED`；A 复核后标 `CONFIRMED`，B 修复后由 A 标 `FIXED`，**任何角色不得删除条目**。

## 4. 原 C 交接单 → D 的兼容映射

| 原交接单写法 | D 执行方式 |
|---|---|
| 「按 C 角色开展」 | 按 D 角色开展，D 完整继承原 C 权限与职责 |
| 「署名 C」/ `reporter: "C"` / `C-001` | 一律署名 `D`，`reporter` 写 `D`，缺陷编号建议 `D-001` 起（沿用 `C-001` 示例格式也可，但不得冒充 C） |
| 读取 `协作纪要.md` §22 | §22 为 C 的历史授权记录；现行权威为 `三方分工协议.md`、§24–§25、`roles.json` v3.1.0 |
| `dev/audit/M0-M15-独立复算报告.md` | 路径不变，直接交付；A 已补位的 `M0-M16-独立复算报告.md` 为 A 署名，不覆盖 |
| 只写 `dev/audit/**` 与 `issues.json` | 完全一致，另加「不覆盖 A 署名文件」 |

## 5. 协作与合并规则

- D 无需 GitHub 写凭据：在本地产出 `D` 署名文件后交给 A（或用户转交），A **原样合入并保留 D 署名**，不修改 D 的结论；若有异议走 `issues.json` 的 `DISPUTED` 书面流程，不静默删除。
- 如 D 具备写凭据，可放 `/root/.codebuddy/loom0-github.env`（权限 600），**绝不粘贴到聊天或写入文件**；推送前须遵守 `FAIL_REMOTE_AHEAD`：远端 HEAD 与本端基线不同则先拉取合并，禁止强推覆盖。
- M9 回执链 `actor` 仍仅 `A` / `B`，15 条真实回执与 `boardDigest=f99b23f6196a092fd735a4ea5e066ce2`、末端 `fdc1fc34e3fde3db6048305a25254926` 不因角色转交而改写；D 不代签 A/B 回执，A 复核后可把 D 的报告摘要或缺陷编号作为 A 自身合法回执的 `evidence`。
- **真实性红线**：不伪造真实人工标注、不伪造真实 LLM 调用、不把 `offline-proxy-v1` 表述为真实模型评分；当前宿主未配置 `NOVA_LLM_*`，NOVA 生产态为 `PROXY_ONLY_DISCLOSED`。

## 6. 给用户转交 D 的话术（可直接沿用原交接单）

> 读取 `https://raw.githubusercontent.com/ty696/123/main/dev/handoff/D-衔接包.md`、`dev/handoff/三方分工协议.md` 与 `dev/handoff/协作纪要.md` §22、§24、§25：**D 完整承接原 C 角色与原交接单**，署名用 D。只写 `dev/audit/**` 与 `dev/handoff/issues.json`（仅追加），不改 `src/`、`eval/`、`test/`、`server/**`、`.data/` 与已签发任务单/回执链，不覆盖 A 署名审计文件；先跑两套 `npm test` 与 `node --test dev/nova/server/llmProvider.test.js` 复核基线，首份交付 `dev/audit/M0-M15-独立复算报告.md`；无需写凭据即可开工，凭据不要粘贴到聊天。
