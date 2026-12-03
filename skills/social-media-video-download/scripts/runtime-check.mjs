#!/usr/bin/env node
/**
 * 运行时前置检查（共享）：Node 版本与全局 WebSocket。
 *
 * 为什么要显式检查：脚本用 Node 全局 `WebSocket`（v22.0.0 起默认可用，v22.4.0 起
 * 不再是 experimental）。若缺它，错误会发生在 `new WebSocket()` 处，报
 * "WebSocket is not defined" —— 对 Agent 来说看不出是版本问题，容易误判成脚本 bug
 * 而去读源码。这里提前给出明确原因。
 */

export const MIN_NODE_MAJOR = 22;

/**
 * 校验运行时；不满足则打印明确原因并退出（exit 1）。
 * @param {string} label 日志前缀，例如 "[douyin]"
 */
export function requireRuntime(label = "[social-media-video-download]") {
  const major = Number(process.versions.node.split(".")[0]);
  if (major < MIN_NODE_MAJOR) {
    console.error(
      `${label} 需要 Node ≥ ${MIN_NODE_MAJOR}（当前 ${process.version}）：` +
      `脚本使用全局 WebSocket（v22.0.0 起默认可用）。请升级 Node 后重试。`
    );
    process.exit(1);
  }
  if (typeof WebSocket === "undefined") {
    console.error(
      `${label} 当前 Node（${process.version}）没有全局 WebSocket：` +
      `需要 Node ≥ ${MIN_NODE_MAJOR}（v22.0.0 起默认可用）。请升级 Node 后重试。`
    );
    process.exit(1);
  }
}
