import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../index.ts";
import { createUniqueTestDir, initializeTestProject, safeCleanup } from "./test-utils.ts";

let TEST_DIR: string;

describe("sequence list --json", () => {
	const cliPath = join(process.cwd(), "src", "cli.ts");

	beforeEach(async () => {
		TEST_DIR = createUniqueTestDir("test-sequence-json");
		await rm(TEST_DIR, { recursive: true, force: true }).catch(() => {});
		await mkdir(TEST_DIR, { recursive: true });
		await $`git init -b main`.cwd(TEST_DIR).quiet();
		await $`git config user.name "Test User"`.cwd(TEST_DIR).quiet();
		await $`git config user.email test@example.com`.cwd(TEST_DIR).quiet();
		const core = new Core(TEST_DIR);
		await initializeTestProject(core, "Sequence JSON Test");
		await core.createTask(
			{
				id: "task-1",
				title: "First",
				status: "To Do",
				createdDate: "2026-05-03",
				labels: [],
				dependencies: [],
				description: "",
			},
			false,
		);
		await core.createTask(
			{
				id: "task-2",
				title: "Depends on first",
				status: "To Do",
				createdDate: "2026-05-03",
				labels: [],
				dependencies: ["task-1"],
				description: "",
			},
			false,
		);
	});

	afterEach(async () => {
		await safeCleanup(TEST_DIR).catch(() => {});
	});

	test("emits structured JSON with sequences and unsequenced fields", async () => {
		const result = await $`bun ${cliPath} sequence list --json`.cwd(TEST_DIR).quiet();
		expect(result.exitCode).toBe(0);
		const parsed = JSON.parse(result.stdout.toString());
		expect(parsed && typeof parsed).toBe("object");
		expect(Array.isArray(parsed.sequences)).toBe(true);
		expect(Array.isArray(parsed.unsequenced)).toBe(true);
		// At least one sequence should exist with our two-task graph
		expect(parsed.sequences.length).toBeGreaterThan(0);
		const firstSeq = parsed.sequences[0];
		expect(typeof firstSeq.index).toBe("number");
		expect(Array.isArray(firstSeq.tasks)).toBe(true);
		const taskEntry = firstSeq.tasks[0];
		expect(typeof taskEntry.id).toBe("string");
		expect(Array.isArray(taskEntry.depends_on)).toBe(true);
		expect(Array.isArray(taskEntry.blocks)).toBe(true);
	});
});
