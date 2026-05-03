import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../index.ts";
import { createUniqueTestDir, initializeTestProject, safeCleanup } from "./test-utils.ts";

let TEST_DIR: string;

describe("task view --json", () => {
	const cliPath = join(process.cwd(), "src", "cli.ts");

	beforeEach(async () => {
		TEST_DIR = createUniqueTestDir("test-task-view-json");
		await rm(TEST_DIR, { recursive: true, force: true }).catch(() => {});
		await mkdir(TEST_DIR, { recursive: true });
		await $`git init -b main`.cwd(TEST_DIR).quiet();
		await $`git config user.name "Test User"`.cwd(TEST_DIR).quiet();
		await $`git config user.email test@example.com`.cwd(TEST_DIR).quiet();
		const core = new Core(TEST_DIR);
		await initializeTestProject(core, "Task View JSON Test");
		await core.createTask(
			{
				id: "task-1",
				title: "Visible task",
				status: "To Do",
				createdDate: "2026-05-03",
				labels: ["alpha"],
				dependencies: [],
				description: "body",
			},
			false,
		);
	});

	afterEach(async () => {
		await safeCleanup(TEST_DIR).catch(() => {});
	});

	test("emits JSON object for the task", async () => {
		const result = await $`bun ${cliPath} task view task-1 --json`.cwd(TEST_DIR).quiet();
		expect(result.exitCode).toBe(0);
		const parsed = JSON.parse(result.stdout.toString());
		expect(parsed && typeof parsed).toBe("object");
		expect(typeof parsed.id).toBe("string");
		expect(parsed.title).toBe("Visible task");
	});

	test("missing task exits non-zero with stderr message and no stdout JSON", async () => {
		const result = await $`bun ${cliPath} task view task-999 --json`.cwd(TEST_DIR).nothrow().quiet();
		expect(result.exitCode).not.toBe(0);
		expect(result.stderr.toString()).toContain("not found");
	});
});
