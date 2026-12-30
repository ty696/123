# 账号 C 衔接包（新 C 端 · A / B / C 三方协作，2026-12-30 21:37）

> 用户已启动**新 C 端**，恢复 A / B / C 三方协作开发。本包与原 `D-衔接包.md` 等价，是新 C 的唯一入口。
> 权威规则：`dev/handoff/三方分工协议.md` 与 `dev/handoff/roles.json`（`loom0-roles-4.0.0`，`rolesDigest=10191f8d5ad84d01cfc210869324f2d46c941faa34e552ba19cb7b54d2e25cc8`）。
> 权威源：`https://github.com/ty696/123` 的 `main` 分支 `dev/`；**只写 `dev/**`，绝不触碰 `myjzl.com` 根文件**；无需 GitHub 写凭据即可开工。

## 1. 三分钟启动（复制即可跑）

```bash
git clone --depth 1 --branch main https://github.com/ty696/123.git
cd 123
(cd dev/loom0 && npm test)
(cd dev/nova && npm test && node --test server/llmProvider.test.js)
(cd dev && node audit/independent-recompute.js --root . --live)
```

`audit/independent-recompute.js` 是 A 在旧 C 零产出后补位编写的独立复算脚本，可作基线核验；但 C 的独立验收报告应写**自己的独立断言**，不复用 A 的 `test/m*.js` 与 `eval/*.js`。

## 2. C 的归属（独立验收 / 对抗审计）

| 项 | 内容 |
|---|---|
| **可写** | `dev/audit/**`（不覆盖 A 署名的 `M0-M16-独立复算报告.md` 与 `independent-recompute.js`）、`dev/handoff/issues.json`（仅追加，不改写既有条目） |
| **只读** | 全部 `dev/`、线上只读端点（`https://loom0-m4-api.app.workbuddy.host/api/health?sharecode=RKTNIURQ7G` 等） |
| **禁止** | 改动 `src/`、`eval/`、`test/`、`server/**`、`.data/`、`data/campaign.json`、`tasks.json`、`receipts.json`、`协作看板.md`、`协作纪要.md`、`roles.json`、`三方分工协议.md`、本衔接包与 `D-衔接包.md`、`myjzl.com` 根文件；覆盖 A 署名审计文件；代签 A/B 回执；伪造真实人工标注或真实 LLM 评分 |

**与 A/B 的分工**：A 管协议/评测/门禁并已补位首轮独立复算；B 管服务/数据/线上运维；**C 作为与实现方解耦的独立验收 / 对抗审计方**，专攻凭据泄露、盲态泄漏、回执伪造、契约漂移、快照冲突、LLM 降级伪装与线上只读一致性；只报缺陷与复现，不代修、不代签。

## 3. 首轮交付（与原交接单一致，无需写凭据）

1. **`dev/audit/M0-M15-独立复算报告.md`**：独立实现断言，不复用 A 的 `test/m*.js` 与 `eval/*.js`，逐项核对 M0–M15 结论、M8/M10/M12/M15 证据封条、线上只读健康，**署名 `C`（新 C 端）**。若扩展到 M16，另存 `dev/audit/C-M0-M16-独立复算报告.md`，不覆盖 A 署名文件。
2. **`dev/handoff/issues.json`**（仅有真实缺陷时追加，无缺陷保持 `[]`）：
   ```json
   {"id": "C-001", "severity": "HIGH", "reporter": "C", "target": "dev/nova/server/http.js",
    "repro": "可执行复现步骤", "evidence": ["可核验输出或摘要"], "status": "OPEN", "createdAt": "YYYY-MM-DD"}
   ```
   `status` 仅 `OPEN` / `CONFIRMED` / `FIXED` / `DISPUTED`；A 复核后标 `CONFIRMED`，B 修复后由 A 标 `FIXED`，**任何角色不得删除条目**。

## 4. 历史角色衔接（避免混淆）

- 首个账号 C（20:55 授权）零产出，已标 `RETIRED_NO_OUTPUT`；A 补位交付 `dev/audit/M0-M16-独立复算报告.md`（13/13 全绿）。
- 随后用户将原 C 角色与交接单给 D，形成 `D-衔接包.md`；现用户启动**新 C 端**并要求 A/B/C 三方协作，D 方案整体转交新 C（标 `HANDOFF_TRANSFERRED_TO_NEW_C`）。
- 因此 `D-衔接包.md` 与 `C-衔接包.md` 内容等价；**新 C 署名 `C`，不冒充旧 C、D 或 A**。旧 `协作纪要.md` §22 为历史授权，现行权威为 `roles.json` v4.0.0 与本协议 §1–§6、§24–§27。

## 5. 协作与合并规则

- C 无需 GitHub 写凭据：在本地产出 `dev/audit/**` 报告后交给 A（或用户转交），A **原样合入并保留 C 署名**，不修改 C 的结论；有异议走 `issues.json` 的 `DISPUTED` 书面流程，不静默删除。
- 如 C 具备写凭据，可放 `/root/.codebuddy/loom0-github.env`（权限 600），**绝不粘贴到聊天或写入文件**；推送前须遵守 `FAIL_REMOTE_AHEAD`：远端 HEAD 与本端基线不同则先拉取合并，禁止强推覆盖。
- M9 回执链 `actor` 仍仅 `A` / `B`，15 条真实回执与 `boardDigest=f99b23f6196a092fd735a4ea5e066ce2`、末端 `fdc1fc34e3fde3db6048305a25254926` 不因角色重启而改写；C 不代签 A/B 回执，A 复核后可把 C 的报告摘要或缺陷编号作为 A 自身合法回执的 `evidence`。
- **真实性红线**：不伪造真实人工标注、不伪造真实 LLM 调用、不把 `offline-proxy-v1` 表述为真实模型评分；当前宿主未配置 `NOVA_LLM_*`，NOVA 生产态为 `PROXY_ONLY_DISCLOSED`。

## 6. 给用户转交新 C 的话术

> 读取 `https://raw.githubusercontent.com/ty696/123/main/dev/handoff/C-衔接包.md`、`dev/handoff/三方分工协议.md` 与 `dev/handoff/协作纪要.md` §22、§24–§27：**你是新 C 端，与 A/B 三方协作，完整承接独立验收 / 对抗审计角色**，署名 `C`。只写 `dev/audit/**` 与 `dev/handoff/issues.json`（仅追加），不改 `src/`、`eval/`、`test/`、`server/**`、`.data/` 与已签发任务单/回执链，不覆盖 A 署名审计文件；先跑两套 `npm test` 与 `node --test dev/nova/server/llmProvider.test.js` 复核基线，首份交付 `dev/audit/M0-M15-独立复算报告.md`；无需写凭据即可开工，凭据不要粘贴到聊天。
