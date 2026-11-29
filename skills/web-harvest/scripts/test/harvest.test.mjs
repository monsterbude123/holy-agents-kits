// web-harvest 纯函数单元测试（node --test）。跑法：node --test skills/web-harvest/scripts/test/
// 覆盖：文件名净化 / meta 解析 / 资产提取（相对路径、&amp; 转义、data: 跳过、按 abs 去重）/
// 离线改写（微信占位删除、通用 data:svg 保留、&amp; 双形态替换、注入物位置）/ 编码嗅探。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { safeName, metaContent, parseWxMeta, extractAssets, rewriteOffline, decodeHtml } from '../harvest.mjs';

const BASE = 'https://mp.weixin.qq.com/s/abc';

test('safeName：去非法字符、结尾点空格、限长', () => {
  assert.equal(safeName('a<b>:c?.txt ', 40), 'a b c .txt'); // 非法字符逐个替换为空格
  assert.equal(safeName('标题.../\\', 40), '标题');
  assert.equal(safeName('x'.repeat(50), 40).length, 40);
  assert.equal(safeName('///', 40), '');
});

test('metaContent：两种属性顺序都能取到 og 标签', () => {
  const h = '<meta property="og:title" content="T1"/><meta content="T2" property="og:description"/>';
  assert.equal(metaContent(h, 'og:title'), 'T1');
  assert.equal(metaContent(h, 'og:description'), 'T2');
  assert.equal(metaContent('<p>none</p>', 'og:title'), null);
});

test('parseWxMeta：createTime 字符串与 ct 时间戳两级兜底', () => {
  const a = parseWxMeta('<div id="js_content"></div><span id="js_name">黑柿Ai</span><script>var createTime = \'2024-06-05 18:00\';</script>');
  assert.equal(a.author, '黑柿Ai');
  assert.equal(a.publishTime, '2024-06-05 18:00');
  const b = parseWxMeta('<script>var ct = "1700000000";</script>');
  assert.ok(b.publishTime && b.publishTime.startsWith('2023-11'));
});

test('extractAssets：相对路径绝对化、&amp; 解码下载、按 abs 去重、data: 跳过', () => {
  const h = '<img src="/a.png"><img src="https://mp.weixin.qq.com/a.png">'
    + '<img data-src="https://mmbiz.qpic.cn/b?wx_fmt=jpeg&amp;tp=webp" src="data:image/svg+xml,ph">'
    + '<img src="data:image/gif;base64,xx"><img src="javascript:void(0)">';
  const got = extractAssets(h, BASE);
  const abs = got.map((x) => x.abs);
  assert.equal(abs.filter((u) => u.endsWith('/a.png')).length, 1); // 相对/绝对同图（同源）去重
  assert.ok(abs.every((u) => /^https?:/.test(u)));
  const b = got.find((x) => x.abs.includes('mmbiz'));
  assert.ok(b.abs.includes('tp=webp') && !b.abs.includes('&amp;')); // 下载地址已解码
  assert.ok(b.raw.includes('&amp;')); // raw 保留原样供改写匹配
});

test('rewriteOffline：微信删占位 src、通用保留 data:src；双形态替换；注入位置正确', () => {
  const wxHtml = '<html><head><title>t</title></head><body>'
    + '<img class="rich_pages" src="data:image/svg+xml,ph" data-src="https://mmbiz.qpic.cn/b?wx_fmt=jpeg&amp;tp=webp">'
    + '</body></html>';
  const wx = rewriteOffline(wxHtml, [['https://mmbiz.qpic.cn/b?wx_fmt=jpeg&amp;tp=webp', 'assets/img-001.jpg']], true);
  assert.ok(!wx.includes('src="data:image')); // 微信占位被删
  assert.ok(wx.includes('data-src="assets/img-001.jpg"')); // raw 形态已替换
  assert.ok(wx.includes('#js_content{visibility:visible') && wx.includes('content="no-referrer"'));
  assert.ok(wx.indexOf('</head>') > wx.indexOf('no-referrer')); // 注入在 </head> 之前
  assert.ok(wx.indexOf('img[data-src]') < wx.indexOf('</body>')); // 脚本注入在 </body> 之前

  const genHtml = '<html><head></head><body><img src="data:image/svg+xml,icon"><img src="https://x.cn/i.png"></body></html>';
  const gen = rewriteOffline(genHtml, [['https://x.cn/i.png', 'assets/img-001.png']], false);
  assert.ok(gen.includes('src="data:image/svg+xml,icon"')); // 通用页内联 svg 是真图，不删
  assert.ok(!gen.includes('visibility:visible')); // 通用页不注入微信样式
});

test('decodeHtml：utf8 直通；gbk 可解码时正确转码', () => {
  assert.equal(decodeHtml(Buffer.from('中文', 'utf8'), 'text/html; charset=utf-8'), '中文');
  let gbkOk = false;
  try { new TextDecoder('gbk'); gbkOk = true; } catch { /* 无 ICU 构建则跳过该断言 */ }
  if (gbkOk) {
    const bytes = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]); // "中文" 的 GBK 编码
    assert.equal(decodeHtml(bytes, 'text/html; charset=gbk'), '中文');
  }
});
