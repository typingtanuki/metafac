const MAX_DIAGNOSTIC_LENGTH = 2000;

export function processDiagnostics(output: { stdout?: string; stderr?: string }): string {
  const text = [output.stderr, output.stdout].filter(Boolean).join("\n").replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, "")
    .replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]")
    .replace(/((?:api[_ -]?key|password|secret|token)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, "$1[REDACTED]")
    .trim();
  if (!text) return "";
  return `\nCheck output (untrusted; truncated):\n${text.slice(-MAX_DIAGNOSTIC_LENGTH)}`;
}
