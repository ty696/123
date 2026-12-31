# 账号 F 衔接包（Windows 端协作与补同步工具链 / 用户直连端，五方协作）

> 状态：已由 F 端代行 A 治理职责于 2026-12-31 生效（`loom0-roles-7.0.0`，待 A 回归复核）；本包为 F 的唯一入口，署名与缺陷 `reporter` 统一写 `F`。
> 权威源：`https://github.com/ty696/123` 的 `main` 分支 `dev/`；**只写 `dev/**`，绝不触碰 `myjzl.com` 根文件**；无需 GitHub 写凭据即可开工。

## 1. 三分钟启动

Linux/macOS 或 Git Bash：
```bash
git clone --depth 1 --branch main https://github.com/ty696/123.git && cd 123/dev
(cd loom0 && npm test) && (cd ../nova && npm test && node --test server/llmProvider.test.js)
node audit/independent-recompute.js --root . --live
bash handoff/catchup.sh --root . && node handoff/verify-all.js --root . --gates-pass
```
Windows（无 WSL，PowerShell 5.1+）：
```powershell
git clone --depth 1 --branch main https://github.com/ty696/123.git; cd 123\dev
Push-Location loom0; npm test; Pop-Location
Push-Location nova;  npm test; node --test server/llmProvider.test.js; Pop-Location
node audit\independent-recompute.js --root . --live
powershell.exe -NoProfile -ExecutionPolicy Bypass -File handoff\catchup.ps1 -Root .
node handoff\verify-all.js --root . --gates-pass
```
> `--gates-pass` / 无参核验仅在四项测试全绿后显式传入；脚本未签名时的执行策略处理见 catchup.ps1 文件头。

## 2. F 的归属

| 项 | 内容 |
|---|---|
| 可写 | `dev/tooling/**`（与 E 共建）；`dev/audit/F-*.md`、`dev/audit/F-*.js`（仅 F 署名，不覆盖 A/D/E 署名文件）；`issues.json`（仅追加 `F-` 条目）；`上线补同步清单.md`（仅署名追加 F 段）；`dev/handoff/F-衔接包.md`（自身入口） |
| 只读 | 全部 `dev/`、线上只读端点 |
| 禁止 | 改 `src/`、`eval/`、`test/`、`server/**`、`.data/`、`data/campaign.json`、已签发任务单/回执链/看板/纪要/角色表/协议/其他 `*衔接包.md`、`myjzl.com` 根文件；覆盖 A/D/E 署名审计文件；代签 A/B/D/E；伪造真实人工标注或真实 LLM 评分；明文输出或落盘凭据 |

**分工**：A 管协议/评测/门禁；B 管服务/数据/线上运维；D 管独立验收/对抗审计；E 管可复现性与跨平台验收；**F 专攻 Windows 原生工具链、补同步等价实现与用户直连协作**，只报缺陷与复现、产出只读工具，不代修、不代签。

## 3. F 的首轮交付

1. **`dev/audit/F-首轮复现与Windows兼容验收.md`**（署名 F，≥5 条可核验断言，不复用 A 的 test/eval 与 D/E 脚本）：
   - 双端 `npm test` 全绿复算（记录耗时与退出码）；
   - `catchup.ps1 -Root .` 与 `catchup.sh` 判定等价性（同输入同结论；无 bash 环境时以 A/E 端的 bash 输出为准做离线比对）；
   - M9 15 条回执链末端 `fdc1fc34…`、roles 摘要（以现行 roles.json 复算值为准）、`issues.json` 结构核验；
   - `verify-all.js` V01–V10 与总账状态如实转述（不代签 D 缺口）；
   - 线上只读健康：`loom0-m4-api /api/health?sharecode=RKTNIURQ7G`、`nova-m4-api /health?sharecode=RMX2UNZ4LN` 与 `/api/judge/status`（NOVA 须如实记录 `offline-proxy-v1` / `realLLMConfigured=false`）。
2. **`dev/tooling/`**：维护 `catchup.ps1`（已产出待复核）及后续跨平台自检工具；纯只读。
3. **`issues.json`**：仅有真实缺陷时追加 `F-` 条目；无缺陷保持 `[]`。

## 4. F 上线补同步（协议 §7）

Linux 端 `bash dev/handoff/catchup.sh`；Windows 端 `catchup.ps1`。核验通过后把结论**署名 F 追加**到 `上线补同步清单.md`（不改写历史段落），确认 M9 回执链、`roles.json`、`issues.json` 与 A/D/E 署名文件未被覆盖，再进入正常协作。

## 5. 协作与合并规则

- F 无需写凭据：产出 F 署名文件后交 A（或用户转交）原样合入；有异议走 `issues.json` `DISPUTED` 流程。
- `FAIL_REMOTE_AHEAD` 保留：远端领先先拉取合并再推送，禁止强推；M9 回执链不因 F 改写。
- 真实性红线：当前宿主未配置 `NOVA_LLM_*`，NOVA 生产态 `PROXY_ONLY_DISCLOSED` / `offline-proxy-v1`；F 不代填凭据、不升级披露等级。

## 6. 给用户转交 F 的话术（可直接发送）

> 读取 `dev/handoff/三方分工协议.md`（§7、§8）、`dev/handoff/roles.json` 与 `dev/handoff/F-衔接包.md`：F 作为 Windows 端协作与补同步工具链端加入五方协作，署名 `F`。只写 `dev/tooling/**`、`dev/audit/F-*.md|F-*.js`、`issues.json`（仅追加 `F-`）、`上线补同步清单.md`（仅追加 F 段）与自身衔接包；先跑双端 `npm test`、独立复算与 `catchup.ps1`（Windows）/`catchup.sh`（bash）复核基线，首份交付 `dev/audit/F-首轮复现与Windows兼容验收.md`；无需写凭据，凭据绝不进聊天或仓库。
