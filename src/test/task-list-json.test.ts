import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../index.ts";
import { createUniqueTestDir, initializeTestProject, safeCleanup } from "./test-utils.ts";

let TEST_DIR: string;

describe("task list --json", () => {
	const cliPath = join(process.cwd(), "src", "cli.ts");

	beforeEach(async () => {
		TEST_DIR = createUniqueTestDir("test-task-list-json");
		await rm(TEST_DIR, { recursive: true, force: true }).catch(() => {});
		await mkdir(TEST_DIR, { recursive: true });
		await $`git init -b main`.cwd(TEST_DIR).quiet();
		await $`git config user.name "Test User"`.cwd(TEST_DIR).quiet();
		await $`git config user.email test@example.com`.cwd(TEST_DIR).quiet();
		const core = new Core(TEST_DIR);
		await initializeTestProject(core, "Task List JSON Test");
		await core.createTask(
			{
				id: "task-1",
				title: "First task",
				status: "To Do",
				createdDate: "2026-05-03",
				labels: [],
				dependencies: [],
				description: "first",
			},
			false,
		);
		await core.createTask(
			{
				id: "task-2",
				title: "Second task",
				status: "To Do",
				createdDate: "2026-05-03",
				labels: [],
				dependencies: [],
				description: "second",
			},
			false,
		);
	});

	afterEach(async () => {
		await safeCleanup(TEST_DIR).catch(() => {});
	});

	test("emits JSON array of task objects", async () => {
		const result = await $`bun ${cliPath} task list --json`.cwd(TEST_DIR).quiet();
		expect(result.exitCode).toBe(0);
		const parsed = JSON.parse(result.stdout.toString());
		expect(Array.isArray(parsed)).toBe(true);
		expect(parsed.length).toBeGreaterThan(0);
		const item = parsed[0];
		expect(typeof item.id).toBe("string");
		expect(typeof item.title).toBe("string");
		expect(typeof item.status).toBe("string");
	});

	test("--json overrides --plain", async () => {
		const result = await $`bun ${cliPath} task list --plain --json`.cwd(TEST_DIR).quiet();
		expect(result.exitCode).toBe(0);
		// JSON parses cleanly; plain output (which starts with status text) would fail
		expect(() => JSON.parse(result.stdout.toString())).not.toThrow();
	});
});
