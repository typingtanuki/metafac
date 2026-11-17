import { homedir } from "node:os";

const MAX_DIAGNOSTIC_LENGTH = 2000;
const ANSI_ESCAPE_SEQUENCE = new RegExp(
	`${String.fromCharCode(0x1b)}\\[[0-?]*[ -/]*[@-~]`,
	"g",
);

export type AgentFailureKind =
	| "test-failure"
	| "tool-not-found"
	| "timeout"
	| "malformed-output"
	| "authorization-denied";

export class AgentFailureError extends Error {
	constructor(
		readonly failureKind: AgentFailureKind,
		message: string,
	) {
		super(message);
		this.name = "AgentFailureError";
	}
}

export function sanitizeDiagnosticText(
	value: string,
	maxLength = MAX_DIAGNOSTIC_LENGTH,
): string {
	return value
		.replace(ANSI_ESCAPE_SEQUENCE, "")
		.replaceAll(homedir(), "~")
		.replace(
			/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g,
			"[REDACTED PRIVATE KEY]",
		)
		.replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, "[REDACTED]")
		.replace(
			/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,})\b/g,
			"[REDACTED]",
		)
		.replace(/\bBearer\s+\S+/gi, "Bearer [REDACTED]")
		.replace(
			/((?:api[_ -]?key|password|secret|token)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
			"$1[REDACTED]",
		)
		.replace(/(https?:\/\/[^:\s/@]+:)[^@\s/]+@/gi, "$1[REDACTED]@")
		.trim()
		.slice(-maxLength);
}

export function processDiagnostics(output: {
	stdout?: string;
	stderr?: string;
	tail?: readonly string[];
}): string {
	const text = sanitizeDiagnosticText(
		[output.stderr, output.stdout ?? output.tail?.join("\n")]
			.filter(Boolean)
			.join("\n"),
	);
	if (!text) return "";
	return `\nCheck output (untrusted; truncated):\n${text}`;
}

export function fullOutputReference(output: {
	outputFile?: string;
	lineCount?: number;
}): string {
	return output.outputFile
		? `\nFull output: ${output.outputFile} (${output.lineCount ?? 0} lines)`
		: "";
}
