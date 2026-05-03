import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../index.ts";
import { createUniqueTestDir, initializeTestProject, safeCleanup } from "./test-utils.ts";

let TEST_DIR: string;

describe("doc view --json", () => {
	const cliPath = join(process.cwd(), "src", "cli.ts");
	let docId: string;

	beforeEach(async () => {
		TEST_DIR = createUniqueTestDir("test-doc-view-json");
		await rm(TEST_DIR, { recursive: true, force: true }).catch(() => {});
		await mkdir(TEST_DIR, { recursive: true });
		await $`git init -b main`.cwd(TEST_DIR).quiet();
		await $`git config user.name "Test User"`.cwd(TEST_DIR).quiet();
		await $`git config user.email test@example.com`.cwd(TEST_DIR).quiet();
		const core = new Core(TEST_DIR);
		await initializeTestProject(core, "Doc View JSON");
		const doc = await core.createDocumentFromInput({ title: "Viewable doc", content: "body content" });
		docId = doc.id;
	});

	afterEach(async () => {
		await safeCleanup(TEST_DIR).catch(() => {});
	});

	test("emits JSON object for the document", async () => {
		const result = await $`bun ${cliPath} doc view ${docId} --json`.cwd(TEST_DIR).quiet();
		expect(result.exitCode).toBe(0);
		const parsed = JSON.parse(result.stdout.toString());
		expect(parsed && typeof parsed).toBe("object");
		expect(typeof parsed.id).toBe("string");
		expect(parsed.title).toBe("Viewable doc");
	});

	test("missing doc returns non-zero exit code", async () => {
		const result = await $`bun ${cliPath} doc view doc-9999 --json`.cwd(TEST_DIR).nothrow().quiet();
		expect(result.exitCode).not.toBe(0);
	});
});
