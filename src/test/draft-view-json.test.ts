import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../index.ts";
import { createUniqueTestDir, initializeTestProject, safeCleanup } from "./test-utils.ts";

let TEST_DIR: string;

describe("draft view --json", () => {
	const cliPath = join(process.cwd(), "src", "cli.ts");
	let createdId: string;

	beforeEach(async () => {
		TEST_DIR = createUniqueTestDir("test-draft-view-json");
		await rm(TEST_DIR, { recursive: true, force: true }).catch(() => {});
		await mkdir(TEST_DIR, { recursive: true });
		await $`git init -b main`.cwd(TEST_DIR).quiet();
		await $`git config user.name "Test User"`.cwd(TEST_DIR).quiet();
		await $`git config user.email test@example.com`.cwd(TEST_DIR).quiet();
		const core = new Core(TEST_DIR);
		await initializeTestProject(core, "Draft View JSON");
		const { task } = await core.createTaskFromInput({ title: "Draft for view", status: "Draft" });
		createdId = task.id;
	});

	afterEach(async () => {
		await safeCleanup(TEST_DIR).catch(() => {});
	});

	test("emits JSON object for the draft", async () => {
		const result = await $`bun ${cliPath} draft view ${createdId} --json`.cwd(TEST_DIR).quiet();
		expect(result.exitCode).toBe(0);
		const parsed = JSON.parse(result.stdout.toString());
		expect(parsed && typeof parsed).toBe("object");
		expect(typeof parsed.id).toBe("string");
		expect(parsed.title).toBe("Draft for view");
	});

	test("missing draft returns non-zero exit code", async () => {
		const result = await $`bun ${cliPath} draft view draft-9999 --json`.cwd(TEST_DIR).nothrow().quiet();
		expect(result.exitCode).not.toBe(0);
	});
});
