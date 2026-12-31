/* C-LOOM0 静态线上版对抗探针（T-20）：local-api 不降级 / 分享码 / 商品详情 / 站点 / 离线缓存
 * 方法：Node 内直接加载浏览器版 local-api.js（注入 localStorage 与 file:// 关卡数据 fetch 桩），
 *       以真实内核重放验证；商品/站点/缓存为只读源码与数据审计。不写仓库文件、不连外网。
 * 复现：node dev/audit/C-LOOM0-静态线上版-对抗探针.mjs
 */
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import vm from 'node:vm';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..');
const PLAY = join(REPO, 'games', 'loom0', 'play');
const KERNEL = join(REPO, 'games', 'loom0', 'kernel');

let pass = 0, fail = 0;
const t = (name, cond, detail = '') => {
  if (cond) pass++; else fail++;
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' | ' + detail : ''));
};
const noLeak = (msg) => !/\n\s+at |node:internal|file:|[A-Za-z]:\\/.test(String(msg));

/* ── 浏览器环境桩：localStorage + file:// 取 campaign.json ── */
const mem = new Map();
globalThis.localStorage = {
  getItem: (k) => (mem.has(k) ? mem.get(k) : null),
  setItem: (k, v) => { mem.set(k, String(v)); },
  removeItem: (k) => { mem.delete(k); },
  clear: () => { mem.clear(); }
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, opts) => {
  const u = String(url);
  if (u.startsWith('file:')) {
    const p = fileURLToPath(u);
    return new Response(readFileSync(p), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return realFetch(url, opts);
};

const { localApi } = await import(new URL('../../games/loom0/play/local-api.js', import.meta.url).href);
const { decodeLevelShare, createCustomLevel, encodeLevelShare } = await import(new URL('../loom0/src/editor.js', import.meta.url).href);
const { exactBFS } = await import(new URL('../loom0/src/solver.js', import.meta.url).href);
const { hash128 } = await import(new URL('../loom0/src/fingerprint.js', import.meta.url).href);
const { levelHash } = await import(new URL('../loom0/src/level.js', import.meta.url).href);
const workshop = await import(new URL('../../games/loom0/play/workshop.js', import.meta.url).href);

const BOARD_KEY = 'loom0.static.board.v1';
const COMMUNITY_KEY = 'loom0.static.community.v1';
const jget = (p) => localApi(p);
const jpost = (p, body) => localApi(p, { method: 'POST', body });
const ls = (k) => JSON.parse(localStorage.getItem(k) || '[]');
const setLs = (k, v) => localStorage.setItem(k, JSON.stringify(v));

console.log('[一] local-api 伪造成绩 / 关卡 / 玩家（内核实跑）');
const health = await jget('health');
t('health 自述为静态版（static=true，apiVersion 1.1.0-static）', health.ok && health.data.static === true && health.data.apiVersion === '1.1.0-static', 'apiVersion=' + health.data.apiVersion);
const levels = await jget('levels');
t('关卡池 30 关且全部为数字 id', levels.ok && levels.data.total === 30 && levels.data.items.every(l => Number.isInteger(l.id)));

const lv1 = (await jget('levels/1')).data.level;
const sol = exactBFS({ n: lv1.n, targetKey: lv1.targetKey, gateSet: [...lv1.gateSet], maxDepth: 14 });
t('关卡 1 可求最优解（基线）', !!sol.solution, 'gates=' + (sol.solution ? sol.solution.length : '-'));
const instrs = sol.solution;

const badLv = await jpost('board/submit', { playerId: 'c-audit', levelId: 99999, instrs });
t('伪造 levelId=99999 → FAIL_LEVEL_HASH', badLv.ok === false && badLv.data.code === 'FAIL_LEVEL_HASH', 'code=' + badLv.data.code);
const badPid = await jpost('board/submit', { playerId: '<script>', levelId: 1, instrs });
t('playerId 含尖括号 → FAIL_PLAYER', badPid.ok === false && badPid.data.code === 'FAIL_PLAYER', 'code=' + badPid.data.code);
const ugcSubmit = await jpost('board/submit', { playerId: 'c-audit', levelId: 'ugc-abc', instrs });
t('UGC 伪 levelId 提交榜单 → FAIL_LEVEL_HASH', ugcSubmit.ok === false && ugcSubmit.data.code === 'FAIL_LEVEL_HASH');
const badIns = await jpost('board/submit', { playerId: 'c-audit', levelId: 1, instrs: [{ g: 'CNOT', c: 0, t: 0 }] });
t('非法指令（CNOT 同位）→ FAIL_SOLUTION 且不落库', badIns.ok === false && badIns.data.code === 'FAIL_SOLUTION' && ls(BOARD_KEY).length === 0, 'code=' + badIns.data.code);

const claim = await jpost('board/submit', { playerId: 'c-claim', levelId: 1, instrs, claimed: { gates: 99, score: 99999, fingerprint: 'forged' } });
const rc = claim.data && claim.data.record || {};
t('伪造 claimed 指标 → 不采信：落库分数/门数来自重放（score≠99999，gates=真实门数）',
  claim.ok === true && rc.score !== 99999 && rc.score > 0 && rc.metrics && rc.metrics.gates === instrs.length,
  `score=${rc.score} gates=${rc.metrics && rc.metrics.gates}`);
const good = await jpost('board/submit', { playerId: 'c-audit', levelId: 1, instrs });
const rg = good.data && good.data.record || {};
t('真实玩家合法提交 → 201 且落库（score 与伪造声明者完全同一重放值）', good.http === 201 && good.ok && rg.score === rc.score && ls(BOARD_KEY).length === 2, `score=${rg.score} seq=${rg.seq} rows=${ls(BOARD_KEY).length}`);
const v1 = await jget('board/verify');
t('合法落库后 board/verify ok（checked=2）', v1.ok === true && v1.data.checked === 2);

console.log('\n[二] 篡改 localStorage → verifyAll 必须检出 FAIL_DIGEST');
{
  const rows = ls(BOARD_KEY);
  rows[0].score += 1;
  setLs(BOARD_KEY, rows);
  const vb = await jget('board/verify');
  const badReason = vb.data.bad && vb.data.bad[0] && vb.data.bad[0].reason;
  t('篡改榜单 score → board/verify 409 + FAIL_DIGEST', vb.http === 409 && vb.ok === false && badReason === 'FAIL_DIGEST', 'bad=' + JSON.stringify(vb.data.bad));
  const top = await jget('board/top');
  console.log('   [观察] 篡改后 board/top 响应：ok=' + top.ok + ' count=' + top.data.count + '（静态版无服务端隔离进程，依赖 verify 检出；节点服务端则启动即隔离）');
}
localStorage.removeItem(BOARD_KEY);

console.log('\n[三] 社区发布（local-api）与记录篡改');
const level = createCustomLevel({
  n: 2, gateSet: ['H', 'S', 'CNOT'],
  referenceInstrs: [{ g: 'H', q: 0 }, { g: 'CNOT', c: 0, t: 1 }, { g: 'S', q: 1 }],
  slack: { gates: 1, coherence: 1, depth: 1 }, name: '静态对抗测试关', seed: 'ugc'
});
const code = encodeLevelShare(level);
const [body, tag] = code.split('.');

const pub = await jpost('community/publish', { code, author: '验收员C', title: '静态对抗测试关', tags: ['入门'] });
t('合法发布 → 201 落库', pub.http === 201 && pub.ok && ls(COMMUNITY_KEY).length === 1, 'publishId=' + pub.data?.record?.publishId);
const dup = await jpost('community/publish', { code, author: '验收员C', title: '静态对抗测试关', tags: ['入门'] });
t('重复发布 → 409 DUPLICATE', dup.http === 409 && (dup.data.code === 'DUPLICATE' || dup.data.reason === 'DUPLICATE'), 'code=' + dup.data.code);
const badCode = await jpost('community/publish', { code: body + '.' + '0'.repeat(12), author: 'x', title: 't' });
t('篡改校验位发布 → 400 FAIL_CODE', badCode.http === 400 && badCode.data.reason === 'FAIL_CODE', 'detail=' + badCode.data.detail);
const badAuthor = await jpost('community/publish', { code, author: '<img>', title: 't' });
t('作者含尖括号 → 400 FAIL_CODE', badAuthor.http === 400 && badAuthor.data.reason === 'FAIL_CODE', 'detail=' + badAuthor.data.detail);
const badTag = await jpost('community/publish', { code, author: 'a', title: 't', tags: ['1', '2', '3', '4', '5', '6'] });
t('标签超限 → 400 FAIL_CODE', badTag.http === 400 && badTag.data.reason === 'FAIL_CODE', 'detail=' + badTag.data.detail);
t('非法发布均未入库（仍 1 条）', ls(COMMUNITY_KEY).length === 1);

const list = await jget('community?limit=20');
t('社区列表不含 code 字段', list.ok && list.data.items.every(it => !('code' in it)));
const rec = await jget('community/' + encodeURIComponent(pub.data.record.publishId));
t('按 publishId 取回的 code 可被静态前端 parseShare 解码', rec.ok && workshop.parseShare(rec.data.record.code).ok === true);

{
  const rows = ls(COMMUNITY_KEY);
  rows[0].title = '被篡改标题';
  setLs(COMMUNITY_KEY, rows);
  const vc = await jget('community/verify');
  const r = vc.data.bad && vc.data.bad[0] && vc.data.bad[0].reason;
  t('篡改社区记录标题 → community/verify 409 + FAIL_DIGEST', vc.http === 409 && vc.ok === false && r === 'FAIL_DIGEST', 'bad=' + JSON.stringify(vc.data.bad));
}
localStorage.removeItem(COMMUNITY_KEY);

console.log('\n[四] 分享码篡改在静态前端与生产层都必须拒绝（无堆栈）');
const tampered = body.slice(0, 8) + (body[8] === 'A' ? 'B' : 'A') + body.slice(9) + '.' + tag;
const p1 = workshop.parseShare(tampered);
t('静态前端 parseShare 篡改正文 → ok=false 无堆栈', p1.ok === false && noLeak(p1.error), 'error=' + p1.error);
const p2 = workshop.parseShare('A'.repeat(20000) + '.' + tag);
t('静态前端 parseShare 2 万字符超长 → ok=false 无堆栈', p2.ok === false && noLeak(p2.error));
const p3 = workshop.parseShare('bad code with 空格!!');
t('静态前端 parseShare 非法字符 → ok=false 无堆栈', p3.ok === false && noLeak(p3.error), 'error=' + p3.error);
const p4 = (() => { try { return decodeLevelShare(tampered); } catch (e) { return String(e.message); } })();
t('生产层内核 decodeLevelShare 同样拒绝且无堆栈', typeof p4 === 'string' && noLeak(p4), p4);

console.log('\n[五] 站点商品详情与缩略图回落');
const html = readFileSync(join(REPO, 'index.html'), 'utf8');
const appJs = readFileSync(join(REPO, 'assets', 'app.js'), 'utf8');
const prodCtx = { window: {} };
vm.runInNewContext(readFileSync(join(REPO, 'data', 'products.js'), 'utf8'), prodCtx);
const products = prodCtx.window.PRODUCTS;
t('商品数 119（老站目录完整迁移）', Array.isArray(products) && products.length === 119, 'count=' + (products && products.length));
t('商品 name/brand/desc 无尖括号/引号/反斜杠等特殊字符（当前数据）',
  products.every(p => !/[<>"'&\\]/.test((p.name || '') + (p.brand || '') + (p.desc || ''))));
const withImg = products.filter(p => /^upload\/[^/?#]+$/.test(p.img || ''));
const noImg = products.filter(p => !p.img);
t('108 款有实拍图 + 11 款无图（渲染占位符不裂图）', withImg.length === 108 && noImg.length === 11, `img=${withImg.length} noimg=${noImg.length}`);
const missThumb = withImg.filter(p => !existsSync(join(REPO, 'assets', 'thumbs', p.img.split('/').pop())));
const missOrig = withImg.filter(p => !existsSync(join(REPO, p.img)));
t('108 张 360px 缩略图与 108 张原图全部存在（0 缺失）', missThumb.length === 0 && missOrig.length === 0, `missThumb=${missThumb.length} missOrig=${missOrig.length}`);
const thumbSizes = withImg.map(p => statSync(join(REPO, 'assets', 'thumbs', p.img.split('/').pop())).size);
const avg = Math.round(thumbSizes.reduce((a, b) => a + b, 0) / thumbSizes.length);
console.log(`   [数据] 缩略图平均 ${Math.round(avg / 1024)}KB（min ${Math.min(...thumbSizes)}B / max ${Math.max(...thumbSizes)}B），共 ${readdirSync(join(REPO, 'assets', 'thumbs')).length} 个文件`);

t('卡片缩略图缺失回落原图，均缺则占位符（thumbOf||srcOf，!src → span.ph）',
  /var src=thumbOf\(p\)\|\|srcOf\(p\);/.test(appJs) && /if\(!src\)return '<span class="ph">/.test(appJs));
t('图片加载失败 onerror 隐藏裂图并换占位符', appJs.includes('onerror="this.style.display=') && appJs.includes('this.parentNode.innerHTML=') && appJs.includes('&quot;ph&quot;'));
t('详情弹窗越界索引被拦（openDetail: var p=detailList[i]; if(!p)return）', /function openDetail\(i\)\{\s*var p=detailList\[i\];\s*if\(!p\)return;/.test(appJs));
t('详情标题/副标题用 textContent（非 innerHTML）防注入', /pdTitle'\)\.textContent=p\.name/.test(appJs) && /pdSub'\)\.textContent=/.test(appJs));
t('卡片标题/名称经 esc() 转义', /class="p-title">'\+esc\(p\.name\)/.test(appJs) && /alt="'\+esc\(p\.name\)/.test(appJs));
t('弹窗打开锁滚动、关闭恢复（body.style.overflow hidden → 空）', /openDetail[\s\S]*?document\.body\.style\.overflow='hidden'/.test(appJs) && /closeDetail[\s\S]*?document\.body\.style\.overflow=''/.test(appJs));
t('Esc / 遮罩 / 关闭按钮均可关闭详情（无持久化副作用）', appJs.includes("if(e.key!=='Escape')return;") && appJs.includes("modal.addEventListener('click',function(e){if(e.target===modal)closeDetail()})") && appJs.includes("$('pdClose').onclick=closeDetail") && appJs.includes("if(modal&&modal.classList.contains('show'))closeDetail();"));
console.log('   [观察] imgHTML 的 onerror 内联串里品牌名经 esc() 后进入 HTML 属性再被还原成 JS 字符串：当前商品数据无引号/尖括号故安全；若未来数据含 \' 会破坏该内联脚本，建议改为事件委托（非当前缺陷）。');
console.log('   [观察] renderChips 品牌/分类 chip 未做 esc()：当前商品数据无特殊字符故安全，属卫生观察项。');

console.log('\n[六] 站点：旧小游戏下线 / 相对路径 / 无密钥与 eval');
const oldFiles = ['3D 联机枪战.html', 'game2.html', '卡牌.html', '星际大战升级版.html', '枪战（可联机）.html', '逃离政治老师.html'];
t('旧版 6 个游戏页面均已从站点移除', oldFiles.every(f => !existsSync(join(REPO, f))));
t('index.html 不再引用任何旧游戏入口（仅指向 games/loom0/play/）',
  !/game2\.html|联机枪战|星际大战|逃离政治老师|卡牌\.html/.test(html) && (html.match(/games\/loom0\/play\//g) || []).length >= 5,
  'loom0 refs=' + (html.match(/games\/loom0\/play\//g) || []).length);
t('LOOM-0 入口与图标为相对路径（子路径/根域皆可）', html.includes('href="games/loom0/play/"') && html.includes('href="games/loom0/play/icons/icon-192.png"'));
t('根 index.html 仅引用相对静态资源（assets/、data/）', /href="assets\/style\.css"/.test(html) && /src="data\/products\.js"/.test(html) && /src="assets\/app\.js"/.test(html));
t('站点脚本无 eval / new Function 动态执行', !/\beval\s*\(|new Function\s*\(/.test(appJs) && !/\beval\s*\(|new Function\s*\(/.test(readFileSync(join(REPO, 'assets', 'ai-chat.js'), 'utf8')) && !/\beval\s*\(|new Function\s*\(/.test(html));
t('仓库内无硬编码密钥（sk-/AKIA/私有 token 样式）', !/sk-[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{20,}/.test(html + appJs + readFileSync(join(REPO, 'assets', 'ai-chat.js'), 'utf8')));
t('API Key 输入框仅为用户本地配置（仅存 localStorage jzl_ai_cfg_v2，非内置密钥）',
  html.includes('id="cfgKey" type="password"') && appJs.includes("removeItem('jzl_ai_cfg_v2')") && readFileSync(join(REPO, 'assets', 'ai-chat.js'), 'utf8').includes("KEY_CFG='jzl_ai_cfg_v2'") && !/key\s*[:=]\s*['"][A-Za-z0-9_-]{16,}/.test(html + appJs));
t('站点无内部路径/主机凭据泄露（/root、.codebuddy、内网 IP）', !/\/root\/|\.codebuddy|192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+:\d+/.test(html + appJs));
const playIndex = readFileSync(join(PLAY, 'index.html'), 'utf8');
t('静态 play 外壳显式置 __LOOM0_STATIC__=true（api.js 走 local-api）', playIndex.includes('window.__LOOM0_STATIC__ = true') && readFileSync(join(PLAY, 'api.js'), 'utf8').includes('__LOOM0_STATIC__'));
t('play 外壳资源全部相对路径（子路径部署正确）', !/(src|href)="\/(?![\/])/.test(playIndex), 'absolute root refs=' + (playIndex.match(/(src|href)="\/(?![\/])/g) || []).length);

console.log('\n[七] 离线缓存（SW 静态版）');
const swStatic = readFileSync(join(PLAY, 'sw.js'), 'utf8');
const swNode = readFileSync(join(REPO, 'dev', 'loom0', 'server', 'static', 'play', 'sw.js'), 'utf8');
t('静态版缓存版本独立：loom0-play-static-v1（Node 版 loom0-play-v4）',
  swStatic.includes("CACHE_VERSION = 'loom0-play-static-v1'") && swNode.includes("CACHE_VERSION = 'loom0-play-v4'"));
t('SW 首行拦截非 GET → 不缓存 POST（发布/提交不进缓存）', swStatic.includes("if (req.method !== 'GET') return;"));
t('SW 仅处理同源请求（不跨作用域）', swStatic.includes('url.origin !== self.location.origin'));
t('API GET 回退用 caches.match(req) 完整 URL 精确匹配（不跨查询串错配）', swStatic.includes('const hit = await caches.match(req).catch(() => null);'));
t('静态外壳缓存优先允许 ignoreSearch（仅无查询串资源，属已记录观察项）', swStatic.includes("caches.match(req, { ignoreSearch: true })"));
t('运行时缓存白名单限定 /play/、/kernel/ 与 api GET（不缓存任意响应）',
  swStatic.includes("url.pathname.indexOf('/play/') !== -1 || url.pathname.indexOf('/kernel/') !== -1") && swStatic.includes("url.pathname.indexOf('/api/') !== -1"));

console.log(`\n== 汇总：PASS ${pass} / FAIL ${fail} ==`);
process.exit(fail ? 1 : 0);
