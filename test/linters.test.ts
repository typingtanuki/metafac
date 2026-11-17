import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { detectLinter, runLinter } from "../src/integrations/linters.js";
import {
	processDiagnostics,
	sanitizeDiagnosticText,
} from "../src/integrations/process-diagnostics.js";

async function project() {
	return mkdtemp(join(tmpdir(), "factory-linter-"));
}

test("linter autodetection uses project configuration and refuses ambiguous tools", async () => {
	const root = await project();
	try {
		await writeFile(join(root, "eslint.config.js"), "export default [];\n");
		assert.equal(await detectLinter(root), "eslint");
		await writeFile(join(root, "biome.json"), "{}\n");
		await assert.rejects(detectLinter(root), /Multiple linters detected/);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("lint step invokes selected tool without a shell and normalizes exit status", async () => {
	const root = await project();
	try {
		const result = await runLinter(
			{ projectPath: root, tool: "prettier" },
			{
				run: async (file, args, cwd, timeout) => {
					assert.equal(file, "npm");
					assert.deepEqual(args, [
						"exec",
						"--offline",
						"--",
						"prettier",
						"--check",
						".",
					]);
					assert.equal(cwd, root);
					assert.equal(timeout, 30_000);
					return {
						exitCode: 1,
						stdout: "",
						stderr: "format issue\nAPI_TOKEN=secret",
					};
				},
			},
		);
		assert.deepEqual(result, {
			tool: "prettier",
			passed: false,
			exitCode: 1,
			summary:
				"prettier reported issues (exit 1)\nCheck output (untrusted; truncated):\nformat issue\nAPI_TOKEN=[REDACTED]",
		});
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("process diagnostics redact common credentials and retain only a bounded tail", () => {
	const output = processDiagnostics({
		stdout: `${"x".repeat(2500)}\nBearer secret-token`,
	});
	assert.ok(output.length < 2100);
	assert.ok(output.endsWith("Bearer [REDACTED]"));
});

test("diagnostic sanitization removes provider tokens, private keys, and URL credentials", () => {
	const secrets = [
		"ghp_" + "g".repeat(24),
		"github_pat_" + "h".repeat(24),
		"xoxb-" + "i".repeat(20),
		"sk-" + "j".repeat(24),
		"private-key-body",
		"url-password",
	];
	const text = sanitizeDiagnosticText(
		[
			`GitHub token=${secrets[0]}`,
			`Fine-grained token=${secrets[1]}`,
			`Slack token=${secrets[2]}`,
			`API token=${secrets[3]}`,
			"-----BEGIN RSA PRIVATE KEY-----",
			secrets[4],
			"-----END RSA PRIVATE KEY-----",
			`Request https://agent:${secrets[5]}@example.test/api failed`,
		].join("\n"),
	);

	assert.match(text, /GitHub token=\[REDACTED\]/);
	assert.match(text, /Fine-grained token=\[REDACTED\]/);
	assert.match(text, /Slack token=\[REDACTED\]/);
	assert.match(text, /API token=\[REDACTED\]/);
	assert.match(text, /\[REDACTED PRIVATE KEY\]/);
	assert.match(text, /https:\/\/agent:\[REDACTED\]@example\.test\/api/);
	for (const secret of secrets)
		assert.ok(!text.includes(secret), `leaked ${secret.slice(0, 12)}`);
	assert.match(text, /Request/);
});

test("diagnostic sanitization removes terminal escape sequences", () => {
	assert.equal(sanitizeDiagnosticText("\u001b[31mred\u001b[0m"), "red");
});

test("linter rejects invalid timeouts and reports missing tools", async () => {
	await assert.rejects(
		runLinter({ projectPath: "/tmp", tool: "eslint", timeoutMs: 1 }),
		/timeout/,
	);
	await assert.rejects(
		runLinter(
			{ projectPath: "/tmp", tool: "ktlint" },
			{
				run: async () => {
					throw new Error("ktlint is not installed");
				},
			},
		),
		/not installed/,
	);
});
