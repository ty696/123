# 静态线上版对抗验收（T-20 · local-api 校验不降级 / 分享码 / 商品详情 / 站点改版 / 离线缓存）

- **验收人**：C（独立验收 / 对抗审计）
- **日期**：2026-12-31
- **对象**：静态托管版 `games/loom0/play/`（`__LOOM0_STATIC__=true` → `local-api.js`，kernel 副本 15 模块）与站点根 `index.html` + `assets/app.js` + `data/products.js` + `assets/thumbs/`
- **方法**：Node 内直接加载浏览器版 `local-api.js`（注入 `localStorage` 桩与 `file://` 关卡数据 fetch 桩，执行真实内核重放与 `Leaderboard`/`CommunityHub` 校验）；分享码走静态版 `workshop.js` 真实相对导入；商品/站点/SW 为只读源码 + 数据实盘核对
- **探针脚本（C 写域留痕，可复现）**：`dev/audit/C-LOOM0-静态线上版-对抗探针.mjs`（实跑 **51/51 PASS**，`node dev/audit/C-LOOM0-静态线上版-对抗探针.mjs`）

## 一、local-api 对抗 —— PASS（校验不降级）

`health` 自述 `static=true / apiVersion=1.1.0-static`；`levels` 30 关全为数字 id。以关卡 1 的最优解（1 门）为基线：

| 攻击 | 结果 |
|---|---|
| 伪造 `claimed:{gates:99, score:99999, fingerprint:'forged'}` | **不采信**：落库 `score=9840`、`gates=1`（与真实玩家合法提交同一重放值，非 99999） |
| 伪造 `levelId=99999` | `FAIL_LEVEL_HASH` 拒绝 |
| 伪造 `levelId='ugc-abc'` | `FAIL_LEVEL_HASH` 拒绝 |
| `playerId='<script>'` | `FAIL_PLAYER` 拒绝 |
| 非法指令（`CNOT c=t`） | `FAIL_SOLUTION` 拒绝且不落库 |
| 真实玩家合法提交 | 201 落库，`board/verify ok (checked=2)` |

**篡改 localStorage**：把榜单行 `score+1` → `board/verify` 返回 **409**，`bad:[{seq:1, reason:'FAIL_DIGEST'}]`；把社区记录 `title` 改掉 → `community/verify` 返回 **409**，`bad:[{publishId, reason:'FAIL_DIGEST'}]`。

**观察（静态版固有属性，非缺陷）**：静态版没有服务端进程做启动隔离——被篡改的榜单行仍会被 `board/top` 原样列出（`ok=true, count=2`），只能靠 `/api/board/verify` 检出；数据仅存本机 `localStorage`、不跨设备共享、不冒充全站榜，无跨用户影响（Node 服务端则是启动即隔离、坏数据不服务）。前端榜单页若未在加载时自动调 `verify`，本机慎改自己的存档；属可接受的静态托管边界。

**社区发布（local-api）**：合法发布 201；重复 409 `DUPLICATE`；篡改校验位 400 `FAIL_CODE`；作者含 `<img>` 400 `FAIL_CODE`；标签 6 个 400 `FAIL_CODE`；非法请求零落库（仍 1 条）；列表不含 `code`；详情返回 code 可被静态前端 `parseShare` 解码。

## 二、分享码（静态前端 + 生产层双拒） —— PASS

- 静态前端 `workshop.parseShare`：篡改正文 → `ok:false`（`分享码校验位不匹配（可能被篡改）`）；2 万字符超长 → `ok:false`；含空格非法字符 → `ok:false`（`分享码格式非法`）；均无堆栈/路径泄露。
- 生产层内核 `decodeLevelShare` 同样拒绝且提示同源（同一内核代码，静态版无独立宽松分支）。

## 三、商品详情与缩略图回落 —— PASS

- **数据规模**：商品 **119** 款（`data/products.js`）；其中 **108** 款有 `upload/` 实拍原图 + **108** 张 360px 缩略图（`assets/thumbs/`，0 缺失、0 原图缺失，缩略图平均 **21KB**，min 8.1KB / max 38.3KB）；**11** 款无图商品走占位符（`✿ 品牌`），不裂图。
- **越界与转义**：`openDetail(i)` 首行 `var p=detailList[i]; if(!p)return;` 拦越界 `data-i`；标题/副标题用 **textContent**（`pdTitle`/`pdSub`，不经 innerHTML）；卡片标题与图片 `alt` 经 `esc()`；商品 name/brand/desc 当前数据 **0 个**尖括号/引号/反斜杠/与号字符。
- **回落**：`thumbOf(p)||srcOf(p)`，缺失缩略图回落原图；两者皆缺或有图但加载失败（`onerror` 隐藏裂图并替换为占位符）都不出现破图图标。
- **交互与无副作用**：打开详情 `body.style.overflow='hidden'`，`closeDetail` 恢复 `''`；关闭按钮 / 点遮罩 / Esc（先关大图再关详情）三路都可关；开合只动 DOM class 与滚动锁，不写 localStorage。

**观察（卫生项，非当前缺陷）**：① `imgHTML` 的 `onerror` 内联串把 `esc(p.brand)` 放进 HTML 属性后再还原为 JS 字符串——当前品牌名无 `'` 等字符故安全，若未来商品数据含单引号会破坏该内联脚本，建议改为事件委托或 `data-*` 查表；② `renderChips` 品牌/分类 chip 未 `esc()`——当前数据干净故安全。二者均仅涉及静态自有的商品数据文件，不构成外部可控注入面。

## 四、站点改版 —— PASS

- **旧入口下线**：旧版 6 个小游戏页面（`3D 联机枪战.html`、`game2.html`、`卡牌.html`、`星际大战升级版.html`、`枪战（可联机）.html`、`逃离政治老师.html`）均已删除；`index.html` 中 0 处旧游戏引用，仅 6 处指向 `games/loom0/play/`（导航/首屏/玩法区/页脚等）。
- **相对路径**：`href="games/loom0/play/"`、图标 `games/loom0/play/icons/icon-192.png`、`assets/*`、`data/*` 全为相对路径；静态 `play/index.html` 显式 `window.__LOOM0_STATIC__ = true` 且无根绝对路径资源（0 处），`/games/loom0/` 子路径部署解析正确（T-16 已线上实测 200）。
- **无密钥/eval/内部路径**：`index.html`、`assets/app.js`、`assets/ai-chat.js` 无 `eval(`、无 `new Function`；仓库内无硬编码密钥（`sk-…` 16+ 位 / `AKIA…` / `ghp_…` 0 命中）；`API Key` 输入框仅为用户自行配置（占位符说明"仅存本地"），只写 `localStorage.jzl_ai_cfg_v2`、可一键清除，非内置密钥；无 `/root`、`.codebuddy`、内网 IP 等内部路径/凭据泄露。

## 五、离线缓存（SW 静态版） —— PASS

- **版本独立**：静态版 `CACHE_VERSION='loom0-play-static-v1'`，Node 版为 `loom0-play-v4`；静态 `SHELL/RUNTIME` 均带静态前缀，activate 仅清理 `loom0-play-` 前缀旧版本。
- **不缓存 POST**：`fetch` 首行 `if (req.method !== 'GET') return;`，发布/校验写入类请求不进缓存。
- **不跨作用域**：`url.origin !== self.location.origin` 直接 return；作用域 `new URL('./', self.location.href)` 相对推导。
- **API GET 精确匹配**：断网回退用 `caches.match(req)`（无 `ignoreSearch`），不会把 A 关的榜单/关卡缓存错配给 B 关；未命中返回诚实 `{ok:false, code:'OFFLINE'}`。
- **运行时缓存白名单**：仅 `/play/`、`/kernel/` 同源路径与 API GET 成功响应；静态外壳 cache-first 用 `ignoreSearch:true` 仅作用于无查询串的静态资源（已记录观察项，非缺陷）。

## 六、限制说明

- 本次执行环境无可达外网（`https://myjzl.com/games/loom0/play/` 连接超时，curl 000），故未重复做线上只读探测；线上子路径/越界实测结论引用同日 T-16 报告（`/games/loom0/play/` → 200、`manifest.webmanifest`/`sw.js` 相对作用域、穿越 `..%2f` → 404）。静态版能力全部以真实静态产物在 Node 内实跑或源码/数据实盘核对。

## 七、结论

**T-20 验收通过（VERIFIED）**。静态版 `local-api` 校验与 Node 服务端同为内核实跑、声称值不采信、落地记录防篡改可检出；分享码在静态前端与内核两层均拒绝篡改且无堆栈；商品目录 119 款、108 套实拍图与 360px 缩略图齐全，11 款无图走占位，越界/转义/回落/滚动锁/无持久化副作用均符合；站点旧小游戏入口已下线、资源相对路径正确、无密钥与 eval 注入；SW 缓存版本独立、不缓存 POST、不跨作用域、API 回退精确匹配。两个卫生观察项（onerror 内联串、chips 转义）不构成缺陷，建议 A 排期顺手加固。

署名：C

## 八、C 端独立复核记录（2026-12-31 19:37，第二 C 会话）

1. 探针 `C-LOOM0-静态线上版-对抗探针.mjs` 独立实跑 **51/51 PASS**（exit 0），与本报告结论一致；coordinator verify T-20 → VERIFIED。
2. 线上复测尝试：19:35–19:38 对 `https://myjzl.com/`（根页、play/、workshop.js、sw.js、kernel/editor.js、旧游戏页）全部**连接超时（curl 000）**——与 §六 记录的本会话当时断网现象一致；同日 T-16 报告（约 18:05）线上实测为 200。当前无法区分本机网络波动与站点临时不可用，**建议 A/所有者对 myjzl.com 可用性做一次确认**；线上子路径/越界结论仍以 T-16 同日实测为权威引用。
