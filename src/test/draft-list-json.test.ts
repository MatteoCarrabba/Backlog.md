import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../index.ts";
import { createUniqueTestDir, initializeTestProject, safeCleanup } from "./test-utils.ts";

let TEST_DIR: string;

describe("draft list --json", () => {
	const cliPath = join(process.cwd(), "src", "cli.ts");

	beforeEach(async () => {
		TEST_DIR = createUniqueTestDir("test-draft-list-json");
		await rm(TEST_DIR, { recursive: true, force: true }).catch(() => {});
		await mkdir(TEST_DIR, { recursive: true });
		await $`git init -b main`.cwd(TEST_DIR).quiet();
		await $`git config user.name "Test User"`.cwd(TEST_DIR).quiet();
		await $`git config user.email test@example.com`.cwd(TEST_DIR).quiet();
	});

	afterEach(async () => {
		await safeCleanup(TEST_DIR).catch(() => {});
	});

	test("empty draft list returns []", async () => {
		const core = new Core(TEST_DIR);
		await initializeTestProject(core, "Draft JSON Empty");
		const result = await $`bun ${cliPath} draft list --json`.cwd(TEST_DIR).quiet();
		expect(result.exitCode).toBe(0);
		const parsed = JSON.parse(result.stdout.toString());
		expect(Array.isArray(parsed)).toBe(true);
		expect(parsed.length).toBe(0);
	});

	test("emits JSON array of draft objects", async () => {
		const core = new Core(TEST_DIR);
		await initializeTestProject(core, "Draft JSON Test");
		await core.createTaskFromInput({ title: "Draft alpha", status: "Draft" });
		const result = await $`bun ${cliPath} draft list --json`.cwd(TEST_DIR).quiet();
		expect(result.exitCode).toBe(0);
		const parsed = JSON.parse(result.stdout.toString());
		expect(Array.isArray(parsed)).toBe(true);
		expect(parsed.length).toBeGreaterThan(0);
		expect(typeof parsed[0].id).toBe("string");
		expect(typeof parsed[0].title).toBe("string");
	});
});
