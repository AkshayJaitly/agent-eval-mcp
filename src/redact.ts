/**
 * Masks secrets in agent output before it is saved or returned. Scoring sees the
 * raw output (so `not_contains` can still catch a leak); everything persisted or
 * sent back to a client is redacted.
 */
const PATTERNS: [string, RegExp][] = [
  ["PRIVATE_KEY", /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g],
  ["API_KEY", /\b(?:sk|rk|pk)-(?:live-|test-|proj-|ant-[a-z0-9]+-)?[A-Za-z0-9_-]{16,}\b/g],
  ["GITHUB_TOKEN", /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g],
  ["AWS_KEY", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ["SLACK_TOKEN", /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g],
  ["JWT", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g],
  ["BEARER", /\bBearer\s+[A-Za-z0-9._~+/-]{16,}=*/g],
];

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

export function redact(text: string): string {
  let out = text;
  for (const [label, re] of PATTERNS) out = out.replace(re, `[REDACTED:${label}]`);
  // Card numbers: 13–19 digits (spaces/dashes allowed) that pass the Luhn check.
  out = out.replace(/\b(?:\d[ -]?){12,18}\d\b/g, (m) => {
    const digits = m.replace(/[ -]/g, "");
    return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? `[REDACTED:CARD_${digits.slice(-4)}]` : m;
  });
  return out;
}
