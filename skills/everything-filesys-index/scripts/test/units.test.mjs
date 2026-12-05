// 单位换算与精度回归。
// 核心断言：**逐项舍入会把大量小条目的体积整体抹掉**，且不报任何错。
// 修换算逻辑前先看这里。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toGB, toKB } from '../lib/query.mjs';

test('toGB 处理 Everything 的真实格式（整数 KB + 千分位）', () => {
  // 实测 Everything 的 HTTP 响应长这样：不是 "222.21 GB"，而是 "1,147,476,032 KB"
  assert.equal(toGB('1,147,476,032 KB'), 1094.3184204101562);
  assert.equal(toGB('138,825,492 KB'), 132.39430618286133);
  assert.equal(toGB('512 KB'), 512 / 1048576);
});

test('toGB 同时接受小数形态（旧实现会把小数取错数字）', () => {
  // 历史实现只匹配整数部分："222.21 GB" 被读成 21 GB、"2.5 GB" 被读成 5 GB
  assert.equal(toGB('222.21 GB'), 222.21);
  assert.equal(toGB('2.5 GB'), 2.5);
  assert.equal(toGB('658.02 GB'), 658.02);
  assert.equal(toGB('1,024.00 MB'), 1);
  assert.equal(toGB('1 GB'), 1);
  assert.equal(toGB('1,073,741,824 B'), 1);
});

test('toGB 对无法识别的文本返回 0 而不是 NaN', () => {
  assert.equal(toGB(''), 0);
  assert.equal(toGB(undefined), 0);
  assert.equal(toGB('n/a'), 0);
});

test('toKB 是 toGB 的整数 KB 口径', () => {
  assert.equal(toKB('1 GB'), 1048576);
  assert.equal(toKB('1,024.00 MB'), 1048576);
  assert.equal(toKB('512 KB'), 512);
  assert.equal(toKB('1,147,476,032 KB'), 1147476032);
});

test('精度陷阱：逐项 toFixed(2) 会把 21,893 个小文件的体积整体抹掉', () => {
  // 真实事故形状：绝大多数条目不足 5 MB，逐项舍入后全变 0.00
  const items = [];
  for (let i = 0; i < 21893; i++) items.push('4.9 MB');

  const raw = items.reduce((s, t) => s + toGB(t), 0);
  const roundedPerItem = items.reduce((s, t) => s + Number(toGB(t).toFixed(2)), 0);

  assert.ok(raw > 100, `原始求和应当远大于 100 GB，实际 ${raw}`);
  assert.equal(roundedPerItem, 0);
  assert.ok(
    raw - roundedPerItem > 13,
    `逐项舍入的损失应当超过 13 GB，实际只丢了 ${(raw - roundedPerItem).toFixed(2)} GB`
  );
});

test('正确做法：先汇总后舍入', () => {
  const values = [14.64, 0.004, 0.003, 0.002];
  assert.equal(Number(values.reduce((s, v) => s + v, 0).toFixed(2)), 14.65);
  assert.notEqual(Number(values.reduce((s, v) => s + Number(v.toFixed(2)), 0).toFixed(2)), 14.65);
});
