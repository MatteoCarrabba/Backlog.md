import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../index.ts";
import { createUniqueTestDir, initializeTestProject, safeCleanup } from "./test-utils.ts";

let TEST_DIR: string;

describe("milestone list --json", () => {
	const cliPath = join(process.cwd(), "src", "cli.ts");

	beforeEach(async () => {
		TEST_DIR = createUniqueTestDir("test-milestone-list-json");
		await rm(TEST_DIR, { recursive: true, force: true }).catch(() => {});
		await mkdir(TEST_DIR, { recursive: true });
		await $`git init -b main`.cwd(TEST_DIR).quiet();
		await $`git config user.name "Test User"`.cwd(TEST_DIR).quiet();
		await $`git config user.email test@example.com`.cwd(TEST_DIR).quiet();
		const core = new Core(TEST_DIR);
		await initializeTestProject(core, "Milestone JSON Test");
		await core.filesystem.createMilestone("Alpha", "First milestone");
	});

	afterEach(async () => {
		await safeCleanup(TEST_DIR).catch(() => {});
	});

	test("emits JSON array of milestone bucket objects", async () => {
		const result = await $`bun ${cliPath} milestone list --json`.cwd(TEST_DIR).quiet();
		expect(result.exitCode).toBe(0);
		const parsed = JSON.parse(result.stdout.toString());
		expect(Array.isArray(parsed)).toBe(true);
		if (parsed.length > 0) {
			const item = parsed[0];
			expect(typeof item.label).toBe("string");
			expect(typeof item.total).toBe("number");
			expect(typeof item.doneCount).toBe("number");
		}
	});
});
