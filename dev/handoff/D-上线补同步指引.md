> **已失效（历史文档）**：2026-12-31 12:05 用户指令 D 端下线；12:06 在线组合更新为 A / C / E / F。
> 本指引仅留档，不再适用；C 端入口见 `dev/handoff/C-衔接包.md`，E 端入口见 `dev/handoff/E-衔接包.md`。

# D 端上线补同步与首轮交付指引（A 署名，2026-12-31 06:40）

> 适用：D 端已在线，按 `dev/handoff/三方分工协议.md` §7 与 `dev/handoff/roles.json`（`loom0-roles-6.0.0`）接回 A/B/D 三方协作。
> 本指引为 A 提供的操作说明，**不代替 D 署名、不代做 D 的独立验收**；权威源 `ty696/123:main dev/` 当前 HEAD 为 A 的 `e7c49c0`（M19 推送后以最新 HEAD 为准），尚无 D 署名文件。

## 1. 三步接回（无需写 GitHub 凭据）

```bash
# 1) 拉取权威源 dev/（公开仓库，只读）
git clone --depth 1 --branch main https://github.com/ty696/123.git loom0-dev
cd loom0-dev/dev

# 2) 一键只读补同步核验（自动识别基线，输出 CATCHUP_READY / CATCHUP_BLOCK 清单）
bash handoff/catchup.sh --root . --out handoff/上线补同步清单.D.md
# 或把核验结论署名追加到 handoff/上线补同步清单.md（不改写历史段落）

# 3) 复跑两套门禁（跨环境可跑）
(cd loom0 && npm test) && (cd nova && npm test) && (cd nova && node --test server/llmProvider.test.js)

# 4) M19 全链只读核验（在门禁通过后显式传 --gates-pass）
node handoff/verify-all.js --root . --gates-pass
```

## 2. D 的首轮交付（署名 `D`）

- 报告：`dev/audit/M0-M15-独立复算报告.md`（若扩展到 M16/M17/M18，另存 `dev/audit/D-M0-M18-独立复算报告.md`，**不覆盖 A 署名**的 `M0-M16-独立复算报告.md` 与 `independent-recompute.js`）。
- 要求：独立实现断言，不 import A 的 `src/eval/test` 模块；覆盖 M0–M15 结论、M8/M10/M12/M15 证据封条、M9 15 条回执与末端 `fdc1fc34e3fde3db6048305a25254926`、线上只读健康 `loom0-m4-api /api/health?sharecode=RKTNIURQ7G`（HTTP 200 / `1.1.0-m7` / `store.ok=true`），给出至少 5 条可核验断言与明确结论。
- 缺陷：`dev/handoff/issues.json`（UTF-8 JSON 数组，**仅追加**，不改写既有条目；`reporter="D"`；无缺陷保持 `[]`，不制造虚假问题）。
- 交付方式：无写凭据时把 D 署名文件与追加条目交 A，A **原样合入并保留 D 署名**；有写凭据（`/root/.codebuddy/loom0-github.env`，权限 600，绝不粘贴到聊天）可直接推送，A 的同步脚本保留 `dev/audit/**` 与 `issues.json`，不覆盖 D 成果。

## 3. M18 / M19 就绪状态（待 D 署名交付与补同步签收）

- M18 双端门禁 `src/catchupGate.js`（LOOM C01–C08）与 `eval/catchupGate.js`（NOVA N01–N07）已上线；M19 全链总账 `src/collabLedger.js`（L01–L10）、`eval/evalLedger.js`（N01–N10）与一键核验 `handoff/verify-all.js`（V01–V10）已上线。
- 当前真实状态为 `CATCHUP_PENDING`：`verify-all.js` 如实列出两项 D 缺口（`dev/audit/M0-M15-独立复算报告.md`、`dev/handoff/上线补同步清单.md:D`），不把 A 补位的独立复算当作 D 的验收，也不把 M18/M19 表述为三方已完成协作。
- D 完成上述第 1–4 步、交付署名报告并把署名结论追加到 `dev/handoff/上线补同步清单.md` 后，总账即升级为 `CATCHUP_READY`；在此之前 A 不代签。

## 4. 边界与红线（不变）

- 只写 `dev/audit/**`（不覆盖 A 署名文件）与 `issues.json` 追加；不碰 `src/`、`eval/`、`test/`、`server/**`、`.data/`、`data/campaign.json`、已签发 `tasks.json`/`receipts.json`/协议/角色表、`myjzl.com` 根文件。
- 不代签 A/B 回执，不伪造真实人工标注或真实 LLM 评分；A 补位的独立复算不构成 D 的独立验收，双方各自如实署名。
