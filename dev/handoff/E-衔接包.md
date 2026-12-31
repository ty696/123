# 账号 E 衔接包（在线协作 / 独立核验，任务由 F 协调指派）

> 生效：2026-12-31 12:06 · 用户指令：**A、C、E、F 四端在线工作；A 不在线时由 F 负责指派协调任务**
> 本包为 E 端一页式入口；权威规则以 `dev/handoff/三方分工协议.md` 与 `dev/handoff/roles.json`（`loom0-roles-8.0.0`，`rolesDigest=14ecfe4779d7cd483d18d30d43ec33059e31f099af4ce36b461e50dd22e603ff`）为准。

## 快速对齐

| 项 | 内容 |
|---|---|
| **角色** | E：在线协作 / 独立核验（接受 F 协调指派，A 在线时同时遵循 A 的协议与门禁口径） |
| **可写** | `dev/audit/E-*.md`、`dev/audit/E-*.js`、`dev/tooling/E-*`、`dev/handoff/issues.json`（仅追加 `E-` 前缀条目，不改写既有条目） |
| **只读** | 全部 `dev/`、线上只读端点 |
| **禁止** | `src/`、`eval/`、`test/`、`server/**`、`.data/`、`data/campaign.json`、`tasks.json`、`receipts.json`、`协作纪要.md`、`roles.json`、`三方分工协议.md`、`上线补同步清单.md`、衔接包、`myjzl.com` 根文件；覆盖 A/C/F 署名文件；代签 A/B/C/F 回执；伪造真实人工标注或真实 LLM 评分 |
| **启动命令** | 公开仓库只读：`git clone --depth 1 --branch main https://github.com/ty696/123.git` → `cd 123` → `(cd dev/loom0 && npm test)` → `(cd dev/nova && npm test && node --test server/llmProvider.test.js)` → `(cd dev/nova && node --test server/opsProbe.test.js)` → `(cd dev && node audit/independent-recompute.js --root . --live)` |
| **首轮交付** | `dev/audit/E-首轮协作核验.md`（独立、只读、可复跑，署名 `E`）；若发现缺陷追加 `dev/handoff/issues.json`（`E-001` 起，`reporter: "E"`；无缺陷保持 `[]`，不制造虚假问题） |
| **后续任务** | 由 F 在 `dev/tooling/` 或 `dev/handoff/上线补同步清单.md` 中指派协调；E 只承接符合本人 `writable` 的任务 |
| **回执链** | M9 15 条真实回执、`boardDigest=f99b23f6196a092fd735a4ea5e066ce2`、末端 `fdc1fc34e3fde3db6048305a25254926` 不改写；E 不代签任何角色 |

**真实性红线**：不伪造真实人工标注、不伪造真实 LLM 调用、不把 `offline-proxy-v1` 表述为真实模型评分；当前宿主未配置 `NOVA_LLM_*`，NOVA 生产态为 `PROXY_ONLY_DISCLOSED`；凭据不要粘贴到聊天或写入文件。
