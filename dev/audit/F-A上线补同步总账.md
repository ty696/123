# A 上线无缝补同步总账（署名 F）

- 署名：**F**（本助理协助 F 端按 `roles.json` + `三方分工协议.md` §7 完成 A 上线衔接）
- 日期：2026-12-31 09:35
- 权威源基线：`ty696/123:main` HEAD `a94dabf843efb3a167ae1f893069d6f7a8b9c9c7`
- 在线组合：按用户最新指令，**B / C / F 在线协作**，A 今日下线；其中 **C 为独立在线端，其独立验收报告由 C 本人署名产出，F 不代 C 署名、不代跑 C 的审计**；E 未在线。
- 核验脚本：`dev/tooling/F-A上线无缝核验.js`（只读、纯内置模块、不推送、不输出凭据）

## 一、F 端核验结论：`A_SEAMLESS_READY`（9/9 PASS）

| 编号 | 核验项 | 结果 | 实值 |
|---|---|---|---|
| F01_RECEIPTS | M9 15 条回执与末端 | PASS | `count=15`，`tip=fdc1fc34e3fde3db6048305a25254926`，actors 仅 A/B |
| F02_ROLES | `roles.json` 摘要 | PASS | `loom0-roles-6.0.0`，`rolesDigest=e9fc338adda1c1fcecf4ec3482fbec952b1813e7f57c35b706e7e95c309af287` |
| F03_ISSUES | `issues.json` 结构 | PASS | 数组合规，0 条（未制造虚假问题） |
| F04_A_SIGNATURES_INTACT | A 署名补位审计资产原样保留 | PASS | `dev/audit/M0-M16-独立复算报告.md` 与 `independent-recompute.js` 未被覆盖 |
| F05_NO_PROXY_SIGNATURE | 无代理署名 | PASS | C 为独立在线端，F 未代 C/D/E 署名；`上线补同步清单.md` 含 `署名：F`，C 的独立复算缺口如实保留 |
| F06_B_CATCHUP | B 署名补同步签收 | PASS | `上线补同步清单.md` 含 `署名：B`、`B_CATCHUP_SIGNED`、`CATCHUP_READY` 与线上探针实值 |
| F07_MILESTONES | 双端里程碑报告 | PASS | LOOM M0–M19、NOVA M0–M20 全部存在 |
| F08_NO_SECRETS | 明文凭据泄露扫描 | PASS | `handoff/`、`audit/`、`tooling/` 共 0 处明文密钥 |
| F09_LIVE | 双端线上只读健康 | PASS | loom0 `1.1.0-m7` / `store.ok=true`；nova `offline-proxy-v1` / `realLLMConfigured=false`，与 B 端实测一致 |

## 二、本轮 F 端协助完成的工作

- **F（协助 F 端，A 上线无缝衔接 / 只读核验）**：新增 `dev/tooling/F-A上线无缝核验.js` 与本总账，核验 A 上线接回所需的 8 项离线不变量 + 1 项线上只读实测，给出 A 的一键接回命令；遵守 **不代签、不扩权、不降门禁** 三条红线。
- **B 端既有资产保留**：`上线补同步清单.md` 中 B 端于 07:22 署名签收的补同步结论与线上探针实值保持原样；B 端另补充可复现只读探针 `dev/nova/server/opsProbe.js` 与 3/3 通过的脱敏/真实态测试 `dev/nova/server/opsProbe.test.js`（`--live` 3 端点 HTTP 200、`truthful=true`，不改 HTTP 路由与契约）。
- **C 端独立验收**：C 在线，其独立复算脚本与署名报告由 C 本人交付，F 未代写、未代签；此前若出现任何以 `C` 署名的代跑产物已全部撤回。

## 三、A 上线一键接回步骤（无需等待任何人）

```bash
# 0) 拉取权威源（Windows Git Bash 如遇 SSL 报错加 -c http.sslVerify=false）
git -c http.sslVerify=false fetch origin main

# 1) 上线补同步只读核验（§7 第一动作；基线为离线前最后已知 HEAD）
bash dev/handoff/catchup.sh --root <dev目录> --baseline a94dabf

# 2) 双端全量门禁 + NOVA 服务原生测试
(cd dev/loom0 && npm test) && (cd dev/nova && npm test && node --test server/llmProvider.test.js)
(cd dev/nova && node --test server/opsProbe.test.js)

# 3) A 补位独立复算 + C 本人独立复算（C 上线后）+ F 无缝核验
node dev/audit/independent-recompute.js --root <dev目录> --live
node dev/tooling/F-A上线无缝核验.js --root <dev目录> --live

# 4) M19 全链只读总账（四项门禁全绿后显式传 --gates-pass）
node dev/handoff/verify-all.js --root <dev目录> --gates-pass
```

A 复核通过后：**署名追加**到 `dev/handoff/上线补同步清单.md`（不改写历史段落），并按届时用户确认的在线组合更新 `roles.json`、`三方分工协议.md`、`协作纪要.md` 与 `verify-all.js` 的角色口径（这些属于 A 的角色治理 writable，B/C/F 本轮均未触碰）。

## 四、如实保留的缺口与红线

1. **C / D 独立验收缺口**：`verify-all.js` 的 `CATCHUP_PENDING` 与 `PENDING_D` 如实保留；C 的独立复算报告由 C 本人交付，D 的签收缺口不代签，待 A 上线后由角色治理方正式裁决角色口径与核验项。
2. **NOVA 凭据**：三项 `NOVA_LLM_*` 凭据仍缺失，生产态如实保持 `offline-proxy-v1` / `PROXY_ONLY_DISCLOSED` / `realLLM=false`；未伪造真实模型调用或人工标注。
3. **硬边界**：M9 15 条回执、`boardDigest=f99b23f6196a092fd735a4ea5e066ce2`、末端 `fdc1fc34e3fde3db6048305a25254926`、`roles.json`、`三方分工协议.md`、A/C/D 署名审计文件与 `myjzl.com` 根文件均未改写；线上仅只读探测。

---

## 五、v7 时代增补（2026-12-31 10:30，署名 F·G 副本世系，追加式）

> 本节由另一 F 会话副本（本地工作区 `G:\2026-12-30-13-20-14`，下称「F·G」）追加；上文 §一–§三为 F·A 会话于 09:35 基于角色表 v6.0.0 产出，原文原样保留。两世系产出已于 10:25 并集合并（`issues.json` F-002 备案）。

- **角色表已演进 v7.0.0**（`activeActors=[A,B,D,E,F]`，digest `cb17bba2f7c49b94b77961685cea322867143e7f85690e7644beffc91a33d422`）：§三 A 一键接回命令不变；上文核验工具 `F-A上线无缝核验.js` 的 F02 断言为 v6 口径，在 v7 环境会 FAIL——A 回归时以 `node handoff/verify-all.js --root . --gates-pass`（V03 显示 v7 digest）与 `dev/audit/f-audit.cjs`（F·G 版本无关断言）为准；该工具升级留给其原产会话或 A 裁定。
- **A 回归复核清单（接 §三 之后执行）**：
  1. 裁决 `issues.json` F-001（DISPUTED，双 F 分叉误报，处置见 F-002）与 F-002（OPEN）；
  2. 追认 `协作纪要.md` §34 的 v7 转正（或否决回滚）；
  3. 复核 T-01 并集合并结果（`task list`：`dev/handoff/任务派发板.md`）；
  4. 双端 `npm test`（M18/M19 已适配五方）+ `verify-all` + `f-audit.cjs` 三套全绿后，A 在 `上线补同步清单.md` 署名追加 A 段闭环。
- **当前挂起**：D 的两项署名交付（`dev/audit/M0-M15-独立复算报告.md` + 清单 D 段）只能由 D/C 本人署名；NOVA 真实 LLM 凭据须用户提供。
