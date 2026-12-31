# F-首轮复现与Windows兼容验收报告（F 端独立断言）

> 署名：**F**（Windows 端协作与补同步工具链 / 用户直连端；角色表 v6.0.0 尚未列入，按《F端接入依据》路径 2 协助模式产出，暂存 `F-assist/`，待 A 原样合入 `dev/audit/`）
> 时间：2026-12-31 09:16–09:35（UTC+8）；基线：`ty696/123:main dev/` HEAD `a94dabf843efb3a167ae1f893069d6f7a8b9c9c7`（09:16 实测无新推送）
> 独立性：断言脚本 `f-audit.cjs` 为 F 独立实现——canonical-json + 128-bit 混合链按 M9 公开规范独立编码，**不 import** `dev/loom0/src/**`、`dev/nova/src|eval/**`、任何 `test/m*.js`，不复用 A 的 `independent-recompute.js` 与 D/E 的脚本；探测为独立 HTTP 只读调用。
> 只读声明：本报告与脚本不写 `dev/**` 任何文件、不推送、不读写凭据；A 复核时可一键复跑（命令见 §4）。

## 1. 断言结果（F-01…F-06，6/6 PASS，exit 0）

| # | 断言 | 结果 | 关键证据 |
|---|---|---|---|
| F-01 | M9 回执链独立复算（canonical-json + 128-bit 混合链 + prev 链 + boardDigest 绑定 + 权限矩阵 + 归属校验） | **PASS** | 15/15 逐条复算 OK，末端 `fdc1fc34e3fde3db6048305a25254926`，任务态全 `ACCEPTED`，无越权/自签/断链 |
| F-02 | roles.json v6.0.0 现状与 liveness 不变量 | **PASS** | `activeActors=[A,B,D]`、`ONLINE_CONTINUE_OFFLINE_CATCHUP` 三不变量成立、digest `e9fc338adda1…` 与权威一致 |
| F-03 | 结构完整性 | **PASS** | 双端 M0–M19 报告 40/40 + NOVA M20；`issues.json=[]`；协作看板与真实链一致（15 条 / 末端一致 / READY） |
| F-04 | Windows 兼容性 | **PASS** | `src/`+`eval/` 零 `URL.pathname` 平台耦合；`catchup.sh` 确认 bash-only（timeout/mktemp/sed/tr），Windows 等价工具 `catchup.ps1` 已产出待 A 复核（见 §3） |
| F-05 | 凭据零泄露独立扫描（handoff + audit，独立正则） | **PASS** | `ghp_`/`sk-` 形态 0 处 |
| F-06 | 线上只读健康与诚实披露 | **PASS** | loom0 `/api/health` HTTP 200 / `1.1.0-m7` / `store.ok=true`；nova `/health` HTTP 200 / `1.2.0-llm1`；`/api/judge/status`：`mode=offline-proxy-v1`、`realLLMConfigured=false`、`provider.status=NO_CREDENTIALS:NOVA_LLM_ENDPOINT,NOVA_LLM_API_KEY,NOVA_LLM_MODEL_ID`、`disclosure.proxyIsRealLLM=false`——**披露态与真实态一致，无冒充** |

## 2. 双端全量门禁复跑证据（2026-12-31 09:16–09:30 新鲜运行）

- **LOOM-0 `npm test` exit 0**：archscan 0 违例；crosscheck 10000/10000；determinism 10000/10000 零分叉；M1 30/30（批生成 3.9s）、M2 8/8、M3 13/13、M4 10/10、API 14/14、M5 11/11、M6 10/10、M7 10/10、M8 10/10、M9 10/10、M10 10/10、M11 10/10、M12 10/10、M13 10/10、M14 7/7、M15 7/7、M16 9/9、M17 8/8、M18 8/8、M19 6/6。
- **NOVA `npm test` exit 0**：M0 9/9、M1 8/8、M2 28/28（IC=0.9975 / EC-lore=0.9975 / RC=1 / 召回=1 / OOC=1）、M3 12/12、M4 13/13 + HTTP 13/13、M5 10/10、M6 10/10、M7 10/10、M8 10/10、M9 10/10、M10 10/10、M11 10/10、M12 10/10、M13 10/10、M14 7/7、M15 7/7、llmProvider 7/7、M16 8/8、M17 8/8、M18 8/8、M19 6/6、M20 6/6。
- NOVA 门禁链内含 `node --test server/llmProvider.test.js`（package.json test 脚本实测确认），满足首轮交付对 llmProvider 的复算要求。

## 3. Windows 兼容性发现（F-04 的实质内容）

1. `dev/handoff/catchup.sh` 为 bash-only（`timeout`/`mktemp`/`sed`/`tr` 等依赖），Windows 无 WSL 环境不可运行；F 已产出等价实现 `catchup.ps1`（同参数语义/同四步门禁/同清单格式/同退出码，夹具正例 + 三类故障注入 + 真实树 `CATCHUP_READY` 7/7 自测通过），**待 A 复核后合入 `dev/handoff/`**（复核请求清单见 `F-assist/README-F端协助产出说明.md` §5）。
2. `src/`/`eval/` 无平台耦合遗留（历史修复 `fileURLToPath` 已全覆盖，本轮静态扫描确认）。
3. 本轮核验全程在 Windows（PowerShell 5.1 + node 24.20.0 + git 2.55）完成，双端门禁与全部断言零平台差异——可作为「跨平台可复现性」的 F 端实测证据。

## 4. 复核方式（给 A）

```
node F-assist/f-audit.cjs --dev-root <dev目录> --live     # 预期 6/6 PASS, exit 0
node F-assist/build-roles-v7.cjs                          # 可选：v7 草案自校验复跑
```
本报告与脚本可原样合入 `dev/audit/`（署名 F）；A 复核结论可按 §13/§8.4 以自身回执 evidence 注记「由 F 协助产出、A 已复核」。

## 5. 诚实边界

- 本轮测试过程中 F 断言脚本自身出现过两个缺陷（judge/status 字段名误读为 `judgeMode`（实为 `mode`）；canonical 形式误加对象闭合括号），均已修正并复跑至 6/6——**均为 F 工具缺陷，非项目缺陷**；未发现可复现的项目代码缺陷，`issues.json` 维持 `[]`，F 不制造虚假问题。
- NOVA 生产态如实为 `PROXY_ONLY_DISCLOSED` / `offline-proxy-v1`（三项 `NOVA_LLM_*` 凭据缺失，实测确认）；真实人工标注仍未录入；F 不代填凭据、不代签任何端、不替代 A 补位复算或 D 的独立验收职责。
- 本报告产物在本机副本生成，尚未推送权威源（F 无写凭据）；合入与推送由 A（或用户授权端）执行。

## 6. 转正后复验补记（2026-12-31 09:49–10:05，追加式）

- 用户授权「A 下线由 F 统领 B/C 协作」后，F 代行 A 治理职责完成 **`loom0-roles-7.0.0` 转正**（五方 `A,B,D,E,F`，digest `cb17bba2f7c49b94…`），§8.1 同步义务同步履行（双端 ACTORS 常量、L02 断言、M18/M19 测试场景、`postReleaseWatch.js` REPORTERS 扩容）；双端 `npm test` 全量复跑 exit 0（LOOM-0 M0–M19、NOVA M0–M20），本报告断言复跑 **6/6 PASS**（F-02/F-03 已改为版本无关与结构合规语义，演进稳健）。
- **F-001（HIGH，OPEN）**：09:30–09:34 `dev/handoff/上线补同步清单.md` 被并行写入方整体改写，F 三段署名历史被删，新增段引用的两个交付文件实测不存在（自称 9/9 PASS 不可复现）；已按协议以 `issues.json` F-001 备案、争议段原文保留 + DISPUTED 注记、历史恢复重录，待 A 复核裁决。此前「`issues.json` 维持 `[]`」的表述以本补记为准。
- M9 回执链、`tasks.json`、看板全程未动；D 的两项署名交付继续如实挂起。
