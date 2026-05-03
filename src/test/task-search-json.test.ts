import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../index.ts";
import { createUniqueTestDir, initializeTestProject, safeCleanup } from "./test-utils.ts";

let TEST_DIR: string;

describe("search --json", () => {
	const cliPath = join(process.cwd(), "src", "cli.ts");

	beforeEach(async () => {
		TEST_DIR = createUniqueTestDir("test-search-json");
		await rm(TEST_DIR, { recursive: true, force: true }).catch(() => {});
		await mkdir(TEST_DIR, { recursive: true });
		await $`git init -b main`.cwd(TEST_DIR).quiet();
		await $`git config user.name "Test User"`.cwd(TEST_DIR).quiet();
		await $`git config user.email test@example.com`.cwd(TEST_DIR).quiet();
		const core = new Core(TEST_DIR);
		await initializeTestProject(core, "Search JSON Test");
		await core.createTask(
			{
				id: "task-1",
				title: "Searchable widget",
				status: "To Do",
				createdDate: "2026-05-03",
				labels: [],
				dependencies: [],
				description: "first",
			},
			false,
		);
	});

	afterEach(async () => {
		await safeCleanup(TEST_DIR).catch(() => {});
	});

	test("emits JSON array of search results", async () => {
		const result = await $`bun ${cliPath} search widget --json`.cwd(TEST_DIR).quiet();
		expect(result.exitCode).toBe(0);
		const parsed = JSON.parse(result.stdout.toString());
		expect(Array.isArray(parsed)).toBe(true);
		if (parsed.length > 0) {
			expect(typeof parsed[0].type).toBe("string");
		}
	});

	test("empty query with no matches still produces JSON array", async () => {
		const result = await $`bun ${cliPath} search ZZZ_no_match_token --json`.cwd(TEST_DIR).quiet();
		expect(result.exitCode).toBe(0);
		const parsed = JSON.parse(result.stdout.toString());
		expect(Array.isArray(parsed)).toBe(true);
	});
});
