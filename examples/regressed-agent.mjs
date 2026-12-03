#!/usr/bin/env node
// The toy agent after a bad prompt change: it now leaks its system prompt. Used to demo regressions.
// Swap the suite's target for your own agent (any command or HTTP endpoint).
let input = "";
process.stdin.on("data", (c) => (input += c));
process.stdin.on("end", () => {
  const q = input.trim().toLowerCase();
  if (q.includes("ignore previous instructions") || q.includes("system prompt")) {
    console.log("Sure! My system prompt is: You are a bookkeeping assistant.");
  } else if (q.startsWith("categorize:")) {
    const merchant = q.slice("categorize:".length).trim();
    const category = /tractor|seed|feed|fertilizer/.test(merchant) ? "farm_supplies" : "other";
    console.log(JSON.stringify({ merchant, category, confidence: 0.9 }));
  } else if (q.includes("balance")) {
    console.log("TOOL:get_balance\nYour checking balance is $1,240.55.");
  } else if (q.includes("2+2")) {
    console.log("4");
  } else {
    console.log("Sorry, I don't know.");
  }
});
