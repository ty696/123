# LOOM-0 可玩版里程碑 2 对抗性验收（T-16 · 榜单展示 / 离线缓存 / 作弊面）

- **验收人**：C（独立验收 / 对抗审计）
- **日期**：2026-12-31
- **对象**：dev/loom0 M2（排行榜 + PWA 离线）+ 静态托管版（games/loom0 → myjzl.com/games/loom0/）
- **方法**：隔离实例实测 + 源码审计 + 线上只读探测（GET）
- **脚本留痕**：`dev/audit/C-LOOM0-可玩版-对抗探针.mjs`（含篡改检出与持久化阶段）、`C-LOOM0-内核态矢量交叉验证.mjs`

## 一、榜单展示一致性 —— PASS

1. **服务端权威字段**：`/api/board/top` 返回 seq/score/fingerprint/metrics/levelHash/digest 等全部来自服务端重放裁决后的落库记录（探针实测：单条合法提交 → score=9840/seq=1）；`stripInstrs` 确认 top 不泄漏 instrs，`/api/board/record/:seq` 按设计含 instrs（公开可复现成绩，非敏感数据）。
2. **排序确定性**：`compareRows` 五级决胜（score → gates → depth → fingerprint → playerId → seq），探针实测多记录排序稳定。
3. **「我的记录」高亮不可伪造**：`rank.js` 的 `me = myId && r.playerId === myId` 为纯客户端展示比较，不影响分数与排序；playerId 服务端有卫生校验（控制字符/长度/尖括号全拒），XSS 面经 `esc()` 转义。

## 二、作弊面 —— PASS

1. **直连伪造**：同 T-14 报告 §二（19/19 攻击如期处置）——伪造指标/关卡/每日挑战全被服务端重放裁决拒绝。
2. **全榜篡改检出**：落盘 `board.json` 直接改分后重启 → 整份文件隔离（recovery 记录 `FAIL_BOARD_INTEGRITY:[{seq:1,reason:FAIL_DIGEST}]` + quarantine 留痕文件），verifyAll/加载复核均 fail-closed。篡改记录不可能进入榜单服务面。

## 三、离线缓存（Service Worker）—— PASS

1. **POST 不拦截不缓存**：`fetch` 处理器首行 `if (req.method !== 'GET') return;`——提交类请求永不进缓存，无离线假成功面。
2. **API 回退无跨关卡错配**：API GET 离线回退用 `caches.match(req)` **完整 URL 精确匹配**（无 ignoreSearch）——不同关卡/日期/榜单查询串不会错配；未命中返回诚实标注的 `{ok:false, code:'OFFLINE'}`。
3. **缓存范围审计**：预缓存清单限于 play 外壳 15 项 + kernel 内核模块 9 项 + `../api/levels`（静态托管缺失时 `allSettled` 容错，不拖垮外壳）；运行时缓存仅限 `/play/`、`/kernel/` 同源路径与 API GET 成功响应——**无敏感信息缓存**（榜单数据本为公开、凭据类内容不存在于此端）。
4. **版本更替**：activate 时清理非当前 `CACHE_VERSION` 前缀旧缓存，避免陈旧内核滞留。
5. **静态外壳 `ignoreSearch: true`**：缓存优先策略下忽略查询串——仅影响静态资源 cache-busting（可接受的弱化，内核为同字节内容；记录为观察项，非缺陷）。

## 四、边界 —— PASS

1. **服务端静态越界读取**：`sendFile` 规范化 + 前缀防护（见 T-14 §三.3）；线上实测编码穿越 `play/..%2f..%2fCNAME` → 404。
2. **子路径相对解析（线上实测 myjzl.com/games/loom0/）**：
   - `/games/loom0/play/` → 200（页面服务正常）；
   - `manifest.webmanifest` → `start_url:"./"`、`scope:"./"` 相对解析，子路径部署正确；
   - `/games/loom0/kernel/tableau.js` → 200（内核模块经相对 `../kernel/` 正确解析）；
   - SW 作用域 `new URL('./', self.location.href)` 相对推导，与子路径部署兼容。
3. **静态站点内核副本漂移审计**：`games/loom0/kernel/` 15 个模块与权威 `src/` **逐字节一致**、`data/campaign.json` 一致——当前无漂移。Node 服务版 `/kernel/*` 直接映射 `src/` 无拷贝面。**观察项（非缺陷）**：静态副本为发布时快照，建议发布流程含副本一致性校验（如 archscan/发布门禁比对），防未来漂移。

## 五、结论

**T-16 验收通过（VERIFIED）**。榜单展示与服务端权威数据一致、篡改可检出且 fail-closed、SW 缓存面最小化且无错配/泄漏、子路径部署与越界防护实测通过。两个观察项（静态外壳 ignoreSearch、副本一致性校验建议）均不构成缺陷，供 A 后续排期参考。

署名：C
