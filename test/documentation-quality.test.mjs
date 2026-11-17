import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkDocumentation } from "../scripts/check-documentation.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const requiredDocuments = [
	"docs/reference/index.md",
	"docs/reference/capabilities.md",
	"docs/reference/library-api.md",
	"docs/reference/plugin-api.md",
	"docs/reference/platform-support.md",
	"docs/reference/mutation-retries.md",
	"docs/reference/test-reports.md",
	"docs/RELEASE_NOTES.md",
];

async function makeDocumentationFixture() {
	const root = await mkdtemp(join(tmpdir(), "metafac-doc-check-"));
	const bodies = new Map(
		requiredDocuments.map((path) => [path, `# ${path}\n`]),
	);
	bodies.set(
		"docs/reference/capabilities.md",
		"# Capability index\n\n| Effects, credentials, and important behavior |\n\n## Caller authorization boundary\n\n## Source and artifact evidence\n\n## Provider-specific coverage\n",
	);
	bodies.set(
		"docs/reference/plugin-api.md",
		"# Plugin API\n\n## Generated capability context\n\nEffect metadata communicates risk but does not grant permission.\n",
	);
	bodies.set(
		"docs/reference/mutation-retries.md",
		"# Recovery\n\n## Recovery for external delivery operations\n\nAn unknown outcome requires inspection. Do not blindly retry.\n",
	);
	bodies.set(
		"docs/reference/index.md",
		"# Reference\n\n[Capabilities](capabilities.md#caller-authorization-boundary)\n\n`[inline](missing-inline.md)`\n\n[external](https://example.test/reference)\n\n```text\n[inside fence](missing-fence.md)\n```\n",
	);
	for (const [path, body] of bodies) {
		const file = join(root, path);
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, body);
	}
	return root;
}

test("repository documentation links, contracts, structure, and marked example execute", async () => {
	const result = await checkDocumentation(repositoryRoot);
	assert.deepEqual(result.diagnostics, []);
	assert.ok(result.documentCount > 20);
	assert.equal(result.executableExampleCount, 1);
});

test("documentation checker accepts valid internal links and ignores code examples", async () => {
	const root = await makeDocumentationFixture();
	try {
		const result = await checkDocumentation(root, { executeExamples: false });
		assert.deepEqual(result.diagnostics, []);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("executing examples keeps temporary files outside the documentation root", async () => {
	const root = await makeDocumentationFixture();
	try {
		await writeFile(
			join(root, "docs/reference/index.md"),
			[
				"# Reference",
				"",
				"```ts docs-check",
				'import { readdir } from "node:fs/promises";',
				'if ((await readdir(process.cwd())).some((entry) => entry.startsWith(".docs-check-"))) {',
				'	throw new Error("example execution created files in the documentation root");',
				"}",
				"```",
				"",
			].join("\n"),
		);

		const result = await checkDocumentation(root);
		assert.deepEqual(result.diagnostics, []);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test("documentation checker reports broken links, heading anchors, structure, and missing contracts", async () => {
	const root = await makeDocumentationFixture();
	try {
		await writeFile(
			join(root, "docs/reference/index.md"),
			"# Reference\n\n### Skipped level\n\n[missing file](missing.md)\n[missing anchor](capabilities.md#not-a-heading)\n\n```ts\nconst incomplete = true;\n",
		);
		await writeFile(
			join(root, "docs/reference/plugin-api.md"),
			"# Plugin API\n\n## Generated capability context\n",
		);
		await rm(join(root, "docs/reference/test-reports.md"));

		const result = await checkDocumentation(root, { executeExamples: false });
		assert.ok(
			result.diagnostics.some((message) =>
				message.includes("internal link target does not exist"),
			),
		);
		assert.ok(
			result.diagnostics.some((message) =>
				message.includes("heading anchor does not exist"),
			),
		);
		assert.ok(
			result.diagnostics.some((message) => message.includes("skips a level")),
		);
		assert.ok(
			result.diagnostics.some((message) =>
				message.includes("unclosed fenced code block"),
			),
		);
		assert.ok(
			result.diagnostics.some((message) =>
				message.includes("required project document is missing"),
			),
		);
		assert.ok(
			result.diagnostics.some((message) =>
				message.includes("behavioral/effect/operational contract is missing"),
			),
		);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});
