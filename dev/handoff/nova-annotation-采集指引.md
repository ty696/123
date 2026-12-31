# NOVA 真实人工标注采集指引（S02 通道，A 署名，2026-12-31）

> 适用：NOVA 生产态激活链 S02「真实人工标注已采集并进入校准」。
> 目的：让两位真实标注者按盲测协议独立完成标注，并能被 M9 导入、被 M21 复核。
> 前提：S01（真实 LLM 凭据）尚未到位不影响本阶段；本阶段不接触任何 LLM 或凭据。

## 一、红线（先读，违反即作废）

1. **真人独立填写**：`blindLabel` 只能是标注者本人判断（0 = 不符合角色设定，1 = 符合）；禁止脚本、代理、模型批量生成，禁止抄他人答案。
2. **盲态隔离**：`annotator-a` 只读 `blind-sheet-annotator-a.md`，`annotator-b` 只读 `blind-sheet-annotator-b.md`；互相不得查看对方卷面或标签。
3. **不得伪造**：`consent` 必须由本人置 `true`，`collectedAt` 填真实完成时间（ISO 8601），`collector` 填真实身份标识；不许留空或编造。
4. **不得入库**：填写件只留在本地/交换目录（`.nova-annotation-exchange/`），不要提交到 `dev/` 权威源；`dev/handoff/nova-annotation-blank-form.json` 保持空白不动。
5. 分歧不得私下合并：出现不一致由真实 `arbiter` 按协议裁决。

## 二、步骤

```bash
# 0) 生成/刷新空表单、双标注者盲态卷与浏览器标注页（确定性；空表单已在 dev 中，先 verify）
node handoff/nova-annotation-kit.mjs prepare
node handoff/nova-annotation-kit.mjs verify-form
```

**方式 A（推荐，浏览器填写）**：两位标注者各自在浏览器打开
`.nova-annotation-exchange/annotate-annotator-a.html` / `annotate-annotator-b.html`，
逐条选择 0/1、填置信度与理由、填署名并勾选同意，点「校验并导出填写件」得到
`nova-annotation-filled-annotator-<who>.json`（未填完会标红并阻断导出；草稿仅存本机浏览器）。

**方式 B（手写 JSON）**：各自复制一份空表单为填写件（不要覆盖空表单），逐行补全：
`blindLabel (0|1) / confidence (0..1 数字) / rationale (非空) / collectedAt (ISO 时间) / collector (非空) / consent=true`，
保存为 `.nova-annotation-exchange/filled-<who>.json`。

```bash
# 1) 合并两位标注者的导出件（校验各自盲包摘要一致；缺失行保持空白）
node handoff/nova-annotation-kit.mjs merge --a <a导出件.json> --b <b导出件.json> --out .nova-annotation-exchange/merged.json

# 2) 派生 B 轨离线代理分（按用例确定性；仅用于校准对拍，不代表真实 LLM Judge）
node handoff/nova-annotation-kit.mjs scores

# 3) 提交导入（仅在全部行齐全、同意、无分歧时才会出具报告）
node handoff/nova-annotation-kit.mjs collect --form .nova-annotation-exchange/merged.json --scores .nova-annotation-exchange/nova-b-track-scores.json
```

`collect` 结果对照：

| 输出 | 含义 | 下一步 |
|---|---|---|
| `READY_FOR_CALIBRATION`（exit 0） | 24 条真实记录已通过 M9 导入；尚未达校准门槛 | 提供 B 轨 `scores` 后可再跑 `--scores`；未达 TREND_ONLY 时保持如实状态 |
| `CALIBRATION_READY`（exit 0） | 导入 + 校准均达标（`CALIBRATION_READY`） | 将报告交 A 复核署名后归档，S02 达成 |
| `ARBITRATION_REQUIRED`（exit 2） | 存在双人分歧，已写 `disputes.json` | 由真实 arbiter 按协议处理，不得自动合并 |
| `FORM_INCOMPLETE`（exit 1） | 有缺项/未同意/标签缺失 | 按列出的问题补齐后重跑 |
| `merge` 报摘要不一致（exit 2） | 导出件来自旧盲包 | 重新 `prepare` / `page` 后按新页重填 |
| 摘要不一致（exit 2） | 填写件来自旧盲包 | 重新 `prepare` 并重新填写 |

## 三、验收口径（M21 S02）

- `importReport.status = CALIBRATION_READY`
- `realHumanData = true`、`recordCount > 0`、`pairCount > 0`
- 报告摘要（`reportDigest`）可被 `verifyImportReport` 复核，未篡改
- 不存在 `verifier` 可识别的伪标签（表单空槽 `realHumanData=false` 保持到真人填写）

## 四、常见问题

- **表单 digest 不匹配**：说明代码或套件已更新导致重新派生了 plan/dispatch；重跑 `prepare`，让两位标注者按新卷重填。
- **有分歧**：先不要改标签凑一致；写入 `disputes.json` 的 packetId 交 arbiter。
- **能否跳过 S02 直接做 S03**：不能。M21 有序链会判 `STAGE_ORDER_VIOLATION` / `ACTIVATION_BLOCK`。
