# LOOM-0 可玩版里程碑 3 对抗性验收（T-18 · 分享码篡改 / UGC 边界 / 社区接口 / 子路径）

- **验收人**：C（独立验收 / 对抗审计）
- **日期**：2026-12-31
- **对象**：dev/loom0 玩家工坊（M3：造关 / 分享码 / 发布 / 社区 / 试玩）+ 静态托管版 `games/loom0/play/workshop.js` 与 `games/loom0/kernel/editor.js`
- **方法**：隔离实例实跑（数据目录在系统临时目录，未触碰仓库 `.data`）+ 静态版模块在 Node 内直接加载（`games/loom0/play/workshop.js` 真实相对导入 `../kernel/editor.js`）+ 只读源码审计
- **探针脚本（C 写域留痕，可复现）**：`dev/audit/C-LOOM0-里程碑3-对抗探针.mjs`（实跑 **60/60 PASS**，`node dev/audit/C-LOOM0-里程碑3-对抗探针.mjs`）

## 一、分享码对抗 —— PASS（拒绝，错误提示不泄露堆栈/路径）

以合法分享码（249 字符、2 比特、参考解 `H:0 → CNOT:0→1 → S:1`、par=3）为基线，逐项篡改：

| 篡改 | 结果 |
|---|---|
| 改校验位 | `分享码校验位不匹配（可能被篡改）` |
| 改正文（未重算校验位） | 同上，拒绝 |
| 尾部附加非法字符 `%` / 正文掺空格 | 拒绝 |
| 版本号 v=2（重算校验位） | `分享码版本不支持` |
| 规则版本 rv 伪造（重算校验位） | `规则版本不匹配` |
| 参考解含门集外门 `T` | `非法压缩门: T:0` |
| 参考解 CNOT 同位 `C:0:0` | `非法 CNOT` |
| 参考解比特越界 `H:9` | `非法单比特门` |
| 比特数 n=1 / n=9（重算校验位） | `解码关卡未通过校验: n 越界` |
| 预算 maxGates=-3（重算校验位） | `解码关卡未通过校验: maxGates 非法` |
| 门集为空（重算校验位） | `解码关卡未通过校验: 缺少 gateSet` |

全部 4+ 类错误提示均不含 `at ` 堆栈、`file:`、盘符路径或 `node:internal`。静态版前端 `parseShare` 对篡改码与 5 万字符超长码均返回 `ok:false` 且无堆栈、不崩溃。

## 二、发布接口对抗（`/api/community/publish`，隔离实例） —— PASS

| 攻击 | 结果 |
|---|---|
| 合法发布（作者/标题/标签合规） | **201**，落库 `publishId=ugc-<12hex>` |
| 重复发布同一分享码+元数据 | **409** `DUPLICATE` |
| 篡改校验位 / 过短码 / 含 `<>` 非法字符 / 3000 字符超长码 / 版本号伪造 | 全 **400** `FAIL_CODE`（detail 分别为校验位不匹配 / 长度越界 / 含非法字符 / 长度越界 / 版本不支持） |
| 作者含尖括号 / 控制字符 / 超 24 字 / 纯空白 | 全 **400** `FAIL_CODE`（`作者 非法或超长`） |
| 标题超 40 字 / 含尖括号 | 全 **400** `FAIL_CODE`（`标题 非法或超长`） |
| 标签 >5 个 / 单标签超 12 字 / 含尖括号 / 非数组 | 全 **400** `FAIL_CODE`（`标签数量超限` 或 `标签 非法或超长`） |

- **非法发布零落库**：上述全部被拒请求之后，`/api/community?limit=50` 总数仍为 1，`/api/community/verify` → `ok:true, checked:1`。
- **列表最小暴露**：`/api/community` 条目不含 `code` 字段（`publishId` 详情接口才返回 code，供试玩解码，符合设计）。
- **限流**：`writeLimit=2` 实例中前 2 次写入放行（201 / 409），第 3 次 **429** `RATE_LIMITED` 且 `Retry-After: 60`，被限流请求不产生新记录（仍 1 条）。

## 三、UGC 边界 —— PASS

1. **不进入主线榜**：发布 UGC 后 `/api/board/top` 仍 `count=0`；以 UGC `levelId` 直接提交 `/api/board/submit` → **400 `FAIL_LEVEL_HASH`**。
2. **不进入主线关卡池**：`/api/levels` 30 关且全部数字 id，不含 `ugc-*`。
3. **客户端不计进度/星数/不写榜**：`app.js` 结算分支 `cur.custom` → `saved = null`（不调 `recordClear`）；UGC 结算弹窗渲染「自制关卡（UGC）不计入主线进度、星数与排行榜」且不渲染「写入排行榜」按钮；UGC 入口（试玩分享码/社区试玩）统一走 `startLevel(level, null, true)`。
4. **社区试玩不能绕过分享码校验**：`playCommunity` 取回记录后必走 `playShareCode(code)` → 内核 `parseShare/decodeLevelShare` 重新解码复核，篡改码会明确报错并停在工坊页。
5. **持久化与篡改**：重启后社区记录仍在且 `verify ok`；直接把 `community.json` 标题改掉后重启 → 整份记录被隔离（`recovery` 记 `FAIL_COMMUNITY_INTEGRITY:[{publishId, reason:FAIL_DIGEST}]`，生成 `community.quarantine-1.json`），坏记录不进入服务面（`total=0`、`verify ok`），与榜单 fail-closed 口径一致。

## 四、子路径与离线缓存 —— PASS

- 静态版 `games/loom0/play/workshop.js` 以相对路径 `../kernel/editor.js` 导入，`games/loom0/kernel/editor.js` 在位并可在 Node 直接按相对 URL 加载成功（`/games/loom0/play/` 子路径解析正确）。
- 静态 SW：`CACHE_VERSION='loom0-play-static-v1'`（与 Node 版 `loom0-play-v4` 独立）；`fetch` 首行 `if (req.method !== 'GET') return;`（不缓存 POST 发布/提交响应）；仅处理同源请求；作用域 `new URL('./', self.location.href)` 相对推导；预缓存 **31 项**（含 `workshop.js` / `local-api.js` / `../data/campaign.json`）；旧缓存按 `loom0-play-` 前缀 + 当前版本清理。

## 五、语义澄清与观察项（非缺陷，供 A 排期参考）

1. **分享码校验位是无密钥校验和，不是签名**：`hash128` 公开可重算，因此「改正文但不重算 → 必拒」成立；而**重算校验位后**等价于作者重新签发一关，内核仍强制版本/规则版本/门合法性/CNOT 约束/n 范围/门集非空等结构校验，但以下字段无上界：
   - `budget.maxGates` 可被重算签发为 `1e9`，也可低于参考解 par（如 1）；`gateSet` 可声明未在参考解中出现的门（如 `T`）；
   - 参考解可超客户端 `MAX_REF=24`（实测 400 道门可解码；客户端工坊 UI 上限 24，`community` 发布只限 code 总长 ≤2048）；
   - 关卡名可含 HTML（如 `<img onerror=…>`）；但发布路径 `validateSubmission` 对 `title/author/tags` 做 `cleanText`（拒 `<>`/控制字符/超长），`level.name` 不直接入库展示，前端渲染均经 `esc()`。
   - **风险评估**：UGC 不进入主线关卡池、主线榜、星数与进度，分享码只影响作者/试玩者本机，无可利用越权面；建议 A 可在服务端 `validateSubmission` 增补预算上限/参考解长度上限作为加固（纯加固项，不阻塞验收）。
2. **Node 侧限流与静态侧差异**：静态版 `local-api` 无 429 限流（无服务端，写入仅本机 localStorage，无跨用户影响）；Node 发布接口限流为每 IP 每分钟滑动窗口。
3. **控制台/服务日志**：未发现分享码/发布错误细节外泄堆栈到 HTTP 响应（响应均为 `{ok:false, reason, detail}` 单行中文提示）。

## 六、结论

**T-18 验收通过（VERIFIED）**。分享码篡改/版本/预算/参考解越界等攻击在内核与发布接口两层均被拒绝且无堆栈泄露；发布接口对非法作者/标题/标签/重复/限流按 409/429/400 如期处置且零脏写入；UGC 与主线榜/关卡池/星数完全隔离，社区落盘篡改 fail-closed；静态子路径导入与 SW 缓存边界符合设计。上述观察项均不构成缺陷。

署名：C

## 七、C 端独立复核记录（2026-12-31 19:37，第二 C 会话）

另一 C 会话在本机拉取 ebb6c53 后独立复现：探针 `C-LOOM0-里程碑3-对抗探针.mjs` 实跑 **60/60 PASS**（汇总行逐项核验，exit 0），与本报告结论一致。coordinator verify T-18 → VERIFIED。复核通过，认可关闭。
