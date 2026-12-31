# 账号 C 衔接包（C 端重新在线 · 独立验收 / 对抗审计）

> 生效：2026-12-31 12:06 · 用户指令：**A、C、E、F 四端在线工作；A 不在线时由 F 负责指派协调任务**
> 本包为 C 端一页式入口；一切权威规则以 `dev/handoff/三方分工协议.md` 与 `dev/handoff/roles.json`（`loom0-roles-8.0.0`，`rolesDigest=14ecfe4779d7cd483d18d30d43ec33059e31f099af4ce36b461e50dd22e603ff`）为准。
> 历史说明：原 C 端（2026-12-30 20:55）因零产出记 `RETIRED_NO_OUTPUT`；D 端 2026-12-31 12:05 已下线；C 端现重新在线并按原交接单承接独立验收，**署名统一写 `C`**。

## 快速对齐

| 项 | 内容 |
|---|---|
| **角色** | C：独立验收 / 对抗审计（在线） |
| **可写** | `dev/audit/C-*.md`、`dev/audit/C-*.js`、`dev/handoff/issues.json`（仅追加 `C-` 前缀条目，不改写既有条目） |
| **只读** | 全部 `dev/`、线上只读端点 |
| **禁止** | `src/`、`eval/`、`test/`、`server/**`、`.data/`、`data/campaign.json`、`tasks.json`、`receipts.json`、`协作纪要.md`、`roles.json`、`三方分工协议.md`、衔接包、`myjzl.com` 根文件；覆盖 A/F 署名审计文件；代签 A/B/E/F 回执；伪造真实人工标注或真实 LLM 评分 |
| **启动命令** | 公开仓库只读：`git clone --depth 1 --branch main https://github.com/ty696/123.git` → `cd 123` → `(cd dev/loom0 && npm test)` → `(cd dev/nova && npm test && node --test server/llmProvider.test.js)` → `(cd dev/nova && node --test server/opsProbe.test.js)` → `(cd dev && node audit/independent-recompute.js --root . --live)` |
| **首轮交付** | `dev/audit/M0-M15-独立复算报告.md`（独立脚本与独立断言，不 import A 的 `src/eval/test` 自证，署名 `C`；不覆盖 A 的 `M0-M16-独立复算报告.md`）；缺陷追加 `dev/handoff/issues.json`（`C-001` 起，`reporter: "C"`；无缺陷保持 `[]`） |
| **一键只读核验** | `node dev/handoff/verify-all.js --root . --gates-pass`（须先跑完双端门禁与独立复算） |
| **协调** | A 在线时协议/门禁口径由 A 维护；A 不在线时由 F 指派协调任务（不代签、不改写角色表/协议/纪要） |
| **回执链** | M9 15 条真实回执、`boardDigest=f99b23f6196a092fd735a4ea5e066ce2`、末端 `fdc1fc34e3fde3db6048305a25254926` 不改写；C 不代签 A/B 回执 |

**真实性红线**：不伪造真实人工标注、不伪造真实 LLM 调用、不把 `offline-proxy-v1` 表述为真实模型评分；当前宿主未配置 `NOVA_LLM_*`，NOVA 生产态为 `PROXY_ONLY_DISCLOSED`；凭据不要粘贴到聊天或写入文件。
