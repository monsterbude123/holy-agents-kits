// 查询层回归用例：HTML 解析、命中总数解析、查询串构造。
// 跑法：node --test scripts/test/*.test.mjs
//
// 这些断言来自真实翻车：漏引号静默返回 0 行、批次 total 是字符串、
// 兄弟前缀被一起命中。改解析或查询串构造前先看这里。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parse, parseTotal, parentFrag, pathFrag, parentDir, normPath, toFwd } from '../lib/query.mjs';

const HTML = `
<table class="result">
<tr class="trheader"><td class="name">Name</td></tr>
<tr class="trdata0"><td class="folder"><a href="/C:/Users">Users</a></td><td class="pathdata">C:\\</td><td class="sizedata">1,147,476,032 KB</td><td class="modifieddata">2026/11/15 10:00</td></tr>
<tr class="trdata1"><td class="file"><a href="/C:/Users/x.txt">x.txt</a></td><td class="pathdata">C:\\Users</td><td class="sizedata">1,024 KB</td><td class="modifieddata">2026/11/16 11:00</td></tr>
</table>
<div class="numresults">1 到 2 在 26,314 结果</div>
`;

test('parse 取出 total 与行字段', () => {
  const { total, rows } = parse(HTML);
  assert.equal(total, '1 到 2 在 26,314 结果');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].name, 'Users');
  assert.equal(rows[0].full, 'C:/Users');
  // Everything 的真实体积形态：整数 KB + 千分位（不是 "658.02 GB"）
  assert.equal(rows[0].sizeTxt, '1,147,476,032 KB');
  assert.equal(rows[0].folder, true);
  assert.equal(rows[1].folder, false);
  assert.equal(rows[1].sizeTxt, '1,024 KB');
});

test('parse 对空结果返回空行集', () => {
  const { total, rows } = parse('<div class="numresults">0 个结果</div>');
  assert.equal(total, '0 个结果');
  assert.deepEqual(rows, []);
});

test('parseTotal 认三种形态，取最后一个数字组', () => {
  assert.deepEqual(parseTotal('24,159 个结果'), { raw: '24,159 个结果', count: 24159, truncated: false });
  assert.deepEqual(parseTotal('1 到 400 在 26,314 结果'), {
    raw: '1 到 400 在 26,314 结果',
    count: 26314,
    truncated: true,
  });
  assert.deepEqual(parseTotal('0 个结果'), { raw: '0 个结果', count: 0, truncated: false });
});

test('parseTotal 对没有数字的输入不编造计数', () => {
  assert.deepEqual(parseTotal('?'), { raw: '?', count: null, truncated: false });
});

test('parentFrag：含空格必须加引号，且尾部恰好一个反斜杠', () => {
  assert.equal(parentFrag('C:\\Program Files', 'folder'), 'parent:"C:\\Program Files\\" folder:');
  assert.equal(parentFrag('C:\\Users', 'folder'), 'parent:C:\\Users\\ folder:');
  assert.equal(parentFrag('C:\\Program Files (x86)', 'folder'), 'parent:"C:\\Program Files (x86)\\" folder:');
});

test('parentFrag：盘根归一', () => {
  assert.equal(parentFrag('C:\\', 'folder'), 'parent:C:\\ folder:');
  assert.equal(parentFrag('C:', 'folder'), 'parent:C:\\ folder:');
});

test('pathFrag：同一套引号与尾反斜杠规则', () => {
  assert.equal(pathFrag('C:\\Users', 'folder'), 'path:C:\\Users\\ folder:');
  assert.equal(pathFrag('C:\\Users\\demo\\AppData\\Roaming\\TRAE SOLO CN', 'folder'),
    'path:"C:\\Users\\demo\\AppData\\Roaming\\TRAE SOLO CN\\" folder:');
});

test('尾反斜杠是严格前缀：兄弟目录不会被一起命中', () => {
  // 规范形态剥掉多余分隔符再补一个，绝不出现两个反斜杠
  assert.equal(parentFrag('C:\\Users\\\\', 'folder'), 'parent:C:\\Users\\ folder:');
  assert.ok(!parentFrag('C:\\Users\\\\', 'folder').includes('\\\\'));
});

test('parentDir 逐级上溯，盘根的父仍是盘根', () => {
  assert.equal(parentDir('C:\\Users\\demo'), 'C:\\Users');
  assert.equal(parentDir('C:\\Users'), 'C:\\');
  assert.equal(parentDir('C:\\'), 'C:\\');
});

test('normPath 大小写与尾分隔符不敏感；toFwd 转正斜杠', () => {
  assert.equal(normPath('C:\\Users\\Demo\\'), normPath('c:/users/demo'));
  assert.equal(toFwd('C:\\Users'), 'C:/Users');
});
