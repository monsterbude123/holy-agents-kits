// reuse-check: node:fs
// 理由：零依赖 Node 驱动 —— 只用 node:fs 读入参、平台 fetch 打 shim 的 HTTP 入口；
//       本机既有驱动收编入仓（仓内无同类件），不引第三方依赖。
// jev 批量证据核验驱动（直接打 shim 的 HTTP 入口，绕开 jev-mcp 工具层）
// 用法：node jev-verify-batch.mjs <claims.json>
// claims.json: [{ "id": "...", "claim": "要核验的声明", "evidence": "证据文本（含 file:line 与原文）" }]
// 输出：每条 { id, verdict: supports|contradicts|says_nothing, probabilities, confidence }
const SHIM = process.env.JEV_SHIM_URL || "http://127.0.0.1:8917";

const CRITERIA = {
  supports: "the evidence directly confirms the claim as stated",
  contradicts: "the evidence directly refutes the claim as stated",
  says_nothing: "the evidence is silent on the claim (neither confirms nor refutes)",
};

async function main() {
  const file = process.argv[2];
  if (!file) {
    console.error("用法: node jev-verify-batch.mjs <claims.json>");
    process.exit(2);
  }
  const { readFileSync } = await import("node:fs");
  const claims = JSON.parse(readFileSync(file, "utf8"));

  const state = {
    content: claims
      .map((c) => `### ${c.id}\n声明：${c.claim}\n证据：\n${c.evidence}`)
      .join("\n\n"),
  };
  const questions = {};
  for (const c of claims) {
    questions[c.id] = {
      type: "choice",
      instructions: "判断给出的证据是否直接支持这条声明。只依据证据本身，不要用外部知识。",
      criteria: CRITERIA,
    };
  }

  const resp = await fetch(`${SHIM}/`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ state, questions }),
  });
  if (!resp.ok) {
    console.error(`shim 返回 ${resp.status}`);
    process.exit(1);
  }
  const out = await resp.json();
  const answers = out.answers ?? out.result?.answers ?? {};
  const rows = claims.map((c) => {
    const a = answers[c.id] ?? {};
    return {
      id: c.id,
      claim: c.claim,
      verdict: a.choice ?? "says_nothing",
      probabilities: a.probabilities ?? null,
      confidence: a.confidence ?? null,
    };
  });
  console.log(JSON.stringify({ rows, meta: out.shim_meta ?? null, usage: out.usage ?? null }, null, 1));
}

main().catch((e) => {
  console.error(String(e?.message ?? e));
  process.exit(1);
});
