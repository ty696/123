# 兼容入口说明：新增端已按 D 端协作（原文件名 `C-衔接包.md`）

> 2026-12-30 21:47 用户确认：**新增端已经按照 D 端进行协作**。
> 因此本文件不再是独立角色入口，现行三方为 **A / B / D**；一切权威规则以 `dev/handoff/D-衔接包.md`、`dev/handoff/三方分工协议.md` 与 `dev/handoff/roles.json`（`loom0-roles-5.0.0`，`rolesDigest=81a2a8f113600f61e0be0cfadd3bbd6f30cd48c07b385a8e274bacd71ebe0de5`）为准。
> 保留本文件只为兼容此前已转交的链接；若 D 端读到了本文件，请直接按 `D-衔接包.md` 执行，**署名与缺陷 `reporter` 统一写 `D`，不写 `C`**。

## 快速对齐（与 `D-衔接包.md` 完全一致）

| 项 | 内容 |
|---|---|
| **角色** | D：独立验收 / 对抗审计（完整承接原 C 角色与交接单） |
| **可写** | `dev/audit/**`（不覆盖 A 署名的 `M0-M16-独立复算报告.md` 与 `independent-recompute.js`）、`dev/handoff/issues.json`（仅追加，不改写既有条目） |
| **只读** | 全部 `dev/`、线上只读端点 |
| **禁止** | `src/`、`eval/`、`test/`、`server/**`、`.data/`、`data/campaign.json`、`tasks.json`、`receipts.json`、`协作看板.md`、`协作纪要.md`、`roles.json`、`三方分工协议.md`、两份衔接包、`myjzl.com` 根文件；覆盖 A 署名审计文件；代签 A/B 回执；伪造真实人工标注或真实 LLM 评分 |
| **启动命令** | `git clone --depth 1 --branch main https://github.com/ty696/123.git` → `cd 123` → `(cd dev/loom0 && npm test)` → `(cd dev/nova && npm test && node --test server/llmProvider.test.js)` → `(cd dev && node audit/independent-recompute.js --root . --live)` |
| **首轮交付** | `dev/audit/M0-M15-独立复算报告.md`（独立断言，不复用 A 的 `test/m*.js` 与 `eval/*.js`，署名 `D`）；真实缺陷追加 `dev/handoff/issues.json`（`D-001` 起，`reporter: "D"`；无缺陷保持 `[]`） |
| **回执链** | M9 15 条真实回执、末端 `fdc1fc34e3fde3db6048305a25254926` 不改写；D 不代签 A/B 回执 |

**真实性红线**：不伪造真实人工标注、不伪造真实 LLM 调用、不把 `offline-proxy-v1` 表述为真实模型评分；当前宿主未配置 `NOVA_LLM_*`，NOVA 生产态为 `PROXY_ONLY_DISCLOSED`；凭据不要粘贴到聊天。
