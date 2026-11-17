import { spawnSync } from "node:child_process";
import {
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { dirname, extname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REQUIRED_DOCUMENTS = [
	"docs/reference/index.md",
	"docs/reference/capabilities.md",
	"docs/reference/library-api.md",
	"docs/reference/plugin-api.md",
	"docs/reference/platform-support.md",
	"docs/reference/mutation-retries.md",
	"docs/reference/test-reports.md",
	"docs/RELEASE_NOTES.md",
];
const REQUIRED_CONTRACTS = [
	{
		path: "docs/reference/capabilities.md",
		headings: [
			"Caller authorization boundary",
			"Source and artifact evidence",
			"Provider-specific coverage",
		],
		phrases: ["Effects, credentials, and important behavior"],
	},
	{
		path: "docs/reference/plugin-api.md",
		headings: ["Generated capability context"],
		phrases: [
			"Effect metadata communicates risk but does not grant permission",
		],
	},
	{
		path: "docs/reference/mutation-retries.md",
		headings: ["Recovery for external delivery operations"],
		phrases: ["unknown", "Do not blindly"],
	},
];
const FENCE_OPEN = /^( {0,3})(`{3,}|~{3,})(.*)$/u;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/u;
const INLINE_LINK = /!?\[[^\]]*\]\(\s*(<[^>]+>|(?:\\.|[^\s)])+)/gu;
const REFERENCE_LINK = /^\s*\[[^\]]+\]:\s*(<[^>]+>|[^\s]+)/u;

async function findMarkdown(directory) {
	const entries = await readdir(directory, { withFileTypes: true });
	const found = [];
	for (const entry of entries) {
		const path = resolve(directory, entry.name);
		if (entry.isDirectory()) found.push(...(await findMarkdown(path)));
		else if (entry.isFile() && extname(entry.name).toLowerCase() === ".md")
			found.push(path);
	}
	return found.sort();
}

function relativeName(root, path) {
	return relative(root, path).split(sep).join("/");
}

function stripInlineCode(line) {
	return line.replace(/(`+)(.*?)\1/gu, "");
}

function headingText(value) {
	return value
		.replace(/!?\[([^\]]+)\]\([^)]*\)/gu, "$1")
		.replace(/`([^`]*)`/gu, "$1")
		.replace(/<[^>]*>/gu, "")
		.replace(/[*_~]/gu, "")
		.trim();
}

function headingSlug(value) {
	return headingText(value)
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[\u0300-\u036f]/gu, "")
		.replace(/[^\p{L}\p{N}_\s-]/gu, "")
		.trim()
		.replace(/\s+/gu, "-")
		.replace(/-+/gu, "-");
}

function parseMarkdown(root, path, content) {
	const lines = content.split(/\r?\n/u);
	const diagnostics = [];
	const visible = [...lines];
	const headings = new Set();
	const executableExamples = [];
	const slugCounts = new Map();
	let fence;
	let previousHeadingLevel = 0;
	let headingCount = 0;

	for (let index = 0; index < lines.length; index++) {
		const line = lines[index];
		const lineNumber = index + 1;
		if (fence) {
			visible[index] = "";
			const closePattern = new RegExp(
				`^ {0,3}${fence.character}{${fence.length},}[ \\t]*$`,
				"u",
			);
			if (closePattern.test(line)) fence = undefined;
			continue;
		}

		const opening = line.match(FENCE_OPEN);
		if (opening) {
			const marker = opening[2];
			const info = opening[3].trim();
			if (marker[0] === "`" && info.includes("`")) {
				diagnostics.push(
					`${relativeName(root, path)}:${lineNumber}: backtick is not allowed in a backtick-fence info string`,
				);
			}
			if (!info) {
				diagnostics.push(
					`${relativeName(root, path)}:${lineNumber}: fenced code block needs a language`,
				);
			}
			const [language, ...metadata] = info.split(/\s+/u);
			if (metadata.includes("docs-check")) {
				if (language !== "ts") {
					diagnostics.push(
						`${relativeName(root, path)}:${lineNumber}: docs-check examples must use the ts language`,
					);
				} else {
					executableExamples.push({ path, line: lineNumber, source: [] });
				}
			}
			fence = {
				character: marker[0],
				length: marker.length,
				example:
					executableExamples.at(-1)?.line === lineNumber
						? executableExamples.at(-1)
						: undefined,
			};
			visible[index] = "";
			continue;
		}

		const heading = line.match(HEADING);
		if (heading) {
			const level = heading[1].length;
			headingCount++;
			if (level > previousHeadingLevel + 1) {
				diagnostics.push(
					`${relativeName(root, path)}:${lineNumber}: heading level ${level} skips a level after ${previousHeadingLevel}`,
				);
			}
			previousHeadingLevel = level;
			if (level === 1 && headingCount !== 1) {
				diagnostics.push(
					`${relativeName(root, path)}:${lineNumber}: document must have exactly one level-1 title`,
				);
			}
			const base = headingSlug(heading[2]);
			const occurrence = slugCounts.get(base) ?? 0;
			slugCounts.set(base, occurrence + 1);
			headings.add(occurrence === 0 ? base : `${base}-${occurrence}`);
			visible[index] = "";
			continue;
		}

		for (const anchor of line.matchAll(
			/\b(?:id|name)\s*=\s*["']([^"']+)["']/giu,
		))
			headings.add(anchor[1]);
		visible[index] = stripInlineCode(line);
	}

	if (fence)
		diagnostics.push(
			`${relativeName(root, path)}:${lines.length}: unclosed fenced code block`,
		);
	if (
		!headingCount ||
		!/^ {0,3}#\s+\S/u.test(lines.find((line) => line.trim()) ?? "")
	) {
		diagnostics.push(
			`${relativeName(root, path)}:1: document must begin with one level-1 title`,
		);
	}
	for (const example of executableExamples) {
		const openingLine = example.line;
		let inside = false;
		for (let index = 0; index < lines.length; index++) {
			if (index + 1 === openingLine) {
				inside = true;
				continue;
			}
			if (inside && FENCE_OPEN.test(lines[index])) break;
			if (inside) example.source.push(lines[index]);
		}
	}
	return { diagnostics, headings, visible, executableExamples };
}

function isWithin(root, path) {
	const pathFromRoot = relative(root, path);
	return (
		pathFromRoot === "" ||
		(pathFromRoot !== ".." && !pathFromRoot.startsWith(`..${sep}`))
	);
}

async function inspectLink(
	root,
	sourcePath,
	lineNumber,
	rawTarget,
	parsedFiles,
	diagnostics,
) {
	const label = `${relativeName(root, sourcePath)}:${lineNumber}`;
	const target =
		rawTarget.startsWith("<") && rawTarget.endsWith(">")
			? rawTarget.slice(1, -1)
			: rawTarget;
	if (!target) {
		diagnostics.push(`${label}: Markdown link has an empty target`);
		return;
	}
	if (/^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu.test(target)) return;

	const separator = target.indexOf("#");
	const rawPath = separator < 0 ? target : target.slice(0, separator);
	const rawFragment = separator < 0 ? "" : target.slice(separator + 1);
	let linkPath;
	let fragment;
	try {
		linkPath = decodeURIComponent(rawPath.split("?")[0]);
		fragment = decodeURIComponent(rawFragment);
	} catch {
		diagnostics.push(
			`${label}: link target has invalid percent encoding: ${target}`,
		);
		return;
	}
	const resolvedPath = resolve(dirname(sourcePath), linkPath || sourcePath);
	if (!isWithin(root, resolvedPath)) {
		diagnostics.push(
			`${label}: internal link escapes the repository: ${target}`,
		);
		return;
	}
	let canonicalPath;
	try {
		canonicalPath = await realpath(resolvedPath);
		if (!isWithin(root, canonicalPath)) {
			diagnostics.push(
				`${label}: internal link escapes the repository: ${target}`,
			);
			return;
		}
		const details = await stat(canonicalPath);
		if (!details.isFile() && !details.isDirectory())
			throw new Error("not a file or directory");
	} catch {
		diagnostics.push(
			`${label}: internal link target does not exist: ${target}`,
		);
		return;
	}
	if (fragment && extname(canonicalPath).toLowerCase() === ".md") {
		const targetDocument = parsedFiles.get(canonicalPath);
		if (targetDocument && !targetDocument.headings.has(fragment)) {
			diagnostics.push(`${label}: heading anchor does not exist: ${target}`);
		}
	}
}

async function validateLinks(root, path, document, parsedFiles, diagnostics) {
	for (let index = 0; index < document.visible.length; index++) {
		const line = document.visible[index];
		if (/\]\(\s*\)/u.test(line)) {
			diagnostics.push(
				`${relativeName(root, path)}:${index + 1}: Markdown link has an empty target`,
			);
		}
		const targets = [...line.matchAll(INLINE_LINK)].map((match) => match[1]);
		const definition = line.match(REFERENCE_LINK);
		if (definition) targets.push(definition[1]);
		for (const htmlLink of line.matchAll(
			/\b(?:href|src)\s*=\s*(["'])(.*?)\1/giu,
		)) {
			targets.push(htmlLink[2]);
		}
		for (const target of targets) {
			await inspectLink(
				root,
				path,
				index + 1,
				target,
				parsedFiles,
				diagnostics,
			);
		}
	}
}

function validateRequiredContracts(root, documents, diagnostics) {
	for (const path of REQUIRED_DOCUMENTS) {
		if (!documents.has(resolve(root, path)))
			diagnostics.push(`${path}: required project document is missing`);
	}
	for (const contract of REQUIRED_CONTRACTS) {
		const path = resolve(root, contract.path);
		const content = documents.get(path);
		if (!content) continue;
		for (const heading of contract.headings) {
			if (!content.includes(`## ${heading}`))
				diagnostics.push(
					`${contract.path}: required handwritten contract section is missing: ${heading}`,
				);
		}
		for (const phrase of contract.phrases) {
			if (!content.includes(phrase))
				diagnostics.push(
					`${contract.path}: required behavioral/effect/operational contract is missing: ${phrase}`,
				);
		}
	}
}

async function executeExamples(root, examples, diagnostics) {
	if (!examples.length) return;
	const scratch = await mkdtemp(
		resolve(PROJECT_ROOT, "node_modules", ".metafac-docs-check-"),
	);
	try {
		for (const [index, example] of examples.entries()) {
			const path = resolve(scratch, `example-${index}.mts`);
			await writeFile(path, `${example.source.join("\n")}\n`, "utf8");
			const result = spawnSync(
				process.execPath,
				["--import", import.meta.resolve("tsx"), path],
				{
					cwd: root,
					encoding: "utf8",
					timeout: 10_000,
					maxBuffer: 256 * 1024,
					windowsHide: true,
				},
			);
			if (result.error || result.status !== 0) {
				const detail = (
					result.stderr ||
					result.error?.message ||
					`exit ${result.status}`
				)
					.trim()
					.slice(-2_000);
				diagnostics.push(
					`${relativeName(root, example.path)}:${example.line}: executable example failed: ${detail}`,
				);
			}
		}
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

export async function checkDocumentation(
	rootPath = PROJECT_ROOT,
	options = {},
) {
	const root = await realpath(resolve(rootPath));
	const docsRoot = resolve(root, "docs");
	const diagnostics = [];
	const filePaths = await findMarkdown(docsRoot);
	if (!filePaths.length) diagnostics.push("docs: no Markdown documents found");

	const documents = new Map();
	const parsedFiles = new Map();
	const executableExamples = [];
	for (const path of filePaths) {
		const content = await readFile(path, "utf8");
		documents.set(path, content);
		const parsed = parseMarkdown(root, path, content);
		parsedFiles.set(path, parsed);
		executableExamples.push(...parsed.executableExamples);
		diagnostics.push(...parsed.diagnostics);
	}

	validateRequiredContracts(root, documents, diagnostics);
	for (const path of filePaths) {
		await validateLinks(
			root,
			path,
			parsedFiles.get(path),
			parsedFiles,
			diagnostics,
		);
	}
	if (options.executeExamples !== false)
		await executeExamples(root, executableExamples, diagnostics);

	return {
		diagnostics,
		documentCount: filePaths.length,
		executableExampleCount: executableExamples.length,
	};
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : undefined;
if (invokedPath === fileURLToPath(import.meta.url)) {
	try {
		const result = await checkDocumentation();
		if (result.diagnostics.length) {
			for (const diagnostic of result.diagnostics)
				console.error(`ERROR ${diagnostic}`);
			process.exitCode = 1;
		} else {
			console.log(
				`Documentation check passed (${result.documentCount} files; ${result.executableExampleCount} executable example(s)).`,
			);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
