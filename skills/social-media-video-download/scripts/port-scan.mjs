#!/usr/bin/env node
/**
 * 端口探测：找空闲的本地调试端口（抖音/百度浏览器路线共用）。
 *
 * 坑（2026-12-02 实测踩到）：旧实现写成
 *     srv.once("error", () => resolveP(tryPort(p + 1)))
 * 而 tryPort 不是 async、返回 undefined——端口被占时不是「换下一个端口」，
 * 而是把 undefined 当端口返回。Chrome 拿到 --remote-debugging-port=undefined
 * 会静默不开调试端口，最终表现为「30 秒未就绪」，报错指向错误方向。
 *
 * 两种用法：
 *   import { findFreePort } from "./port-scan.mjs"   —— 被下载脚本调用
 *   node scripts/port-scan.mjs                       —— 自测（占端口后验证会顺延）
 */

import { createServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * 从 start 起找第一个空闲端口；maxTries 个都没空则抛明确错误。
 * 每个端口独立判定（占用就继续试下一个），不依赖递归回调的返回值。
 */
export async function findFreePort(start, maxTries = 50) {
  const from = Number.isFinite(Number(start)) ? Number(start) : 9777;
  for (let p = from; p < from + maxTries; p++) {
    const free = await new Promise((res) => {
      const srv = createServer();
      srv.once("error", () => {
        try { srv.close(); } catch { /* 未进入监听状态 */ }
        res(false);
      });
      srv.once("listening", () => srv.close(() => res(true)));
      srv.listen(p, "127.0.0.1");
    });
    if (free) return p;
  }
  throw new Error(
    `端口 ${from}~${from + maxTries - 1} 都被占用，请设 DOUYIN_DEBUG_PORT / BAIDU_DEBUG_PORT 换一个起始端口`
  );
}

// ---------- 自测 ----------
async function selfTest() {
  const results = [];
  // 1) 起始端口空闲 → 就用它
  const p1 = await findFreePort(19971);
  results.push({ case: "空闲端口直接使用", got: p1, ok: p1 === 19971 });

  // 2) 起始端口被占 → 必须顺延到下一个可用端口（这是旧实现踩坑的场景）
  const blocker = createServer();
  const occupied = await new Promise((res) => {
    blocker.once("error", () => res(-1));
    blocker.listen(19973, "127.0.0.1", () => res(19973));
  });
  if (occupied < 0) {
    results.push({ case: "占用端口顺延", got: "占用测试端口失败", ok: false });
  } else {
    const p2 = await findFreePort(occupied);
    results.push({
      case: "占用端口顺延",
      got: p2,
      ok: typeof p2 === "number" && p2 > occupied,
    });
    await new Promise((res) => blocker.close(res));
  }

  // 3) 端口耗尽 → 必须抛明确错误（而不是返回 undefined）
  //    必须先占住端口再试，否则「只试 1 个端口」会成功返回，测不出耗尽分支
  const blocker2 = createServer();
  const occupied2 = await new Promise((res) => {
    blocker2.once("error", () => res(-1));
    blocker2.listen(19975, "127.0.0.1", () => res(19975));
  });
  let errMsg = null;
  if (occupied2 < 0) {
    errMsg = "占用测试端口失败";
  } else {
    try {
      await findFreePort(occupied2, 1);
    } catch (e) {
      errMsg = e.message;
    }
    await new Promise((res) => blocker2.close(res));
  }
  results.push({
    case: "端口耗尽报明确错误",
    got: errMsg,
    ok: Boolean(errMsg && errMsg.includes("都被占用")),
  });

  let failed = 0;
  for (const r of results) {
    if (!r.ok) failed++;
    console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.case} → ${JSON.stringify(r.got)}`);
  }
  console.log(failed ? `\n${failed} 个用例失败` : "\n全部通过");
  process.exit(failed ? 1 : 0);
}

// 仅在直接执行时跑自测（被 import 时不跑）。
// 注意：不能用 import.meta.url === `file://${argv[1]}` 判断——Windows 下
// file URL 在 Windows 上是三斜杠（形如 file:///加盘符路径），拼出来的是两斜杠，
// 永远不相等，自测会静默不跑（看着像通过，其实什么都没测）。
if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  selfTest();
}
