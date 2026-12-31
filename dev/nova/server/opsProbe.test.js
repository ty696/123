/* B 端线上只读探针脱敏与真实态断言测试 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ENDPOINTS, SITE, redactProbe,
  evaluateHome, parseProductCatalog, thumbnailOf, evaluateProducts, evaluatePlay, evaluateSw
} from './opsProbe.js';

test('只读端点白名单仅含健康与代理状态', () => {
  assert.equal(ENDPOINTS.length, 3);
  for (const ep of ENDPOINTS) {
    assert.match(ep.path, /^\/(api\/health|health|api\/judge\/status)\?sharecode=/);
    assert.equal(ep.host.endsWith('.app.workbuddy.host'), true);
  }
});

test('脱敏器移除 apiKey/token 与 Bearer 明文', () => {
  const out = redactProbe({
    ok: true, apiKey: 'sk-secretvalue123456', token: 'abc',
    judgeProvider: { status: 'NO_CREDENTIALS', endpoint: 'https://example.invalid' },
    note: 'Bearer sk-secretvalue123456'
  });
  assert.equal(out.apiKey, undefined);
  assert.equal(out.token, undefined);
  assert.equal(out.note, '[REDACTED]');
  assert.equal(out.judgeProvider.status, 'NO_CREDENTIALS');
});

test('代理态真实披露断言', () => {
  const probe = redactProbe({ ok: true, judgeMode: 'offline-proxy-v1', realLLMConfigured: false });
  assert.equal(probe.judgeMode, 'offline-proxy-v1');
  assert.equal(probe.realLLMConfigured, false);
});

test('站点探测清单只含 myjzl.com 只读路径', () => {
  assert.equal(SITE.origin, 'https://myjzl.com');
  assert.equal(SITE.checks.length, 4);
  for (const c of SITE.checks) {
    assert.match(c.path, /^\/(|data\/products\.js|games\/loom0\/play\/|games\/loom0\/play\/sw\.js)$/);
  }
});

test('首页判定：缺商品脚本/详情弹窗/公众号链接任一即失败', () => {
  const good = '<title>君子兰</title><a href="games/loom0/play/">试玩</a>' +
    '<script src="data/products.js"></script><script src="assets/app.js"></script>' +
    '<div id="pDetail"></div><div id="pLightbox"></div>' +
    'https://mp.weixin.qq.com/s/AAA https://mp.weixin.qq.com/s/BBB ' +
    'https://mp.weixin.qq.com/s/CCC https://mp.weixin.qq.com/s/DDD';
  const ok = evaluateHome(good);
  assert.equal(ok.ok, true);
  assert.equal(ok.evidence.wxArticleLinks, 4);
  assert.equal(ok.evidence.detailModal, true);

  assert.equal(evaluateHome(good.replace('data/products.js', 'data/none.js')).ok, false);
  assert.equal(evaluateHome(good.replace('pDetail', 'detailX')).ok, false);
  assert.equal(evaluateHome(good.replace(/https:\/\/mp\.weixin\.qq\.com\/s\/DDD/, '')).ok, false);
  assert.equal(evaluateHome(good.replace(/<a href="games\/loom0\/play\/">/, '<a>')).ok, false);
});

test('商品目录解析与缩略图派生', () => {
  const js = '/* 注释 */ window.PRODUCTS = [{"name":"甲","brand":"A","img":"upload/01.jpg"},{"name":"乙","brand":"A","img":"upload/02.jpg"},{"name":"丙","brand":"B","img":""}];';
  const cat = parseProductCatalog(js);
  assert.equal(cat.count, 3);
  assert.equal(cat.brands, 2);
  assert.equal(cat.withImg, 2);
  assert.equal(cat.firstImg, 'upload/01.jpg');
  assert.equal(thumbnailOf(cat.firstImg), 'assets/thumbs/01.jpg');
  assert.equal(thumbnailOf('upload/../secret.jpg'), '');
  assert.equal(thumbnailOf(''), '');
  assert.equal(parseProductCatalog('window.PRODUCTS = [oops'), null);

  const small = evaluateProducts('window.PRODUCTS = [{"name":"甲","brand":"A","img":"upload/01.jpg"}]');
  assert.equal(small.ok, false);
  assert.equal(small.evidence.parsed, true);
  assert.equal(small.evidence.count, 1);
  assert.equal(evaluateProducts('not a catalog').ok, false);
});

test('游玩页与 SW 判定：静态版标记与缓存版本必备', () => {
  const play = '<title>LOOM-0 · 量子织机</title><script>window.__LOOM0_STATIC__ = true;</script><script type="module" src="./app.js"></script>';
  assert.equal(evaluatePlay(play).ok, true);
  assert.equal(evaluatePlay(play.replace('__LOOM0_STATIC__', '')).ok, false);
  assert.equal(evaluatePlay(play.replace('./app.js', './main.js')).ok, false);

  const sw = "const CACHE_VERSION = 'loom0-play-static-v1';\nconst PRECACHE = ['./app.js', '../kernel/level.js'];";
  const s = evaluateSw(sw);
  assert.equal(s.ok, true);
  assert.equal(s.evidence.cacheVersion, 'loom0-play-static-v1');
  assert.equal(evaluateSw("const CACHE_VERSION = 'other-cache';").ok, false);
  assert.equal(evaluateSw("const CACHE_VERSION = 'loom0-play-static-v2'; const P = ['./app.js'];").ok, false);
});
