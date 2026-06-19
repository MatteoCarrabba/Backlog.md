import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../core/backlog.ts";
import { createUniqueTestDir, initializeTestProject, safeCleanup } from "./test-utils.ts";

let TEST_DIR: string;
const CLI_PATH = join(process.cwd(), "src", "cli.ts");

describe("Why this matters CLI", () => {
	beforeEach(async () => {
		TEST_DIR = createUniqueTestDir("test-why");
		await mkdir(TEST_DIR, { recursive: true });
		await $`git init -b main`.cwd(TEST_DIR).quiet();
		await $`git config user.name "Test User"`.cwd(TEST_DIR).quiet();
		await $`git config user.email test@example.com`.cwd(TEST_DIR).quiet();

		const core = new Core(TEST_DIR);
		await initializeTestProject(core, "Why This Matters Test Project");
	});

	afterEach(async () => {
		try {
			await safeCleanup(TEST_DIR);
		} catch {
			// Ignore cleanup errors
		}
	});

	describe("task create --why", () => {
		it("writes '## Why this matters' section with provided text", async () => {
			const result = await $`bun ${[CLI_PATH, "task", "create", "Q2 task", "--why", "Closes the Q2 hygiene gate"]}`
				.cwd(TEST_DIR)
				.quiet()
				.nothrow();
			expect(result.exitCode).toBe(0);

			const core = new Core(TEST_DIR);
			const task = await core.filesystem.loadTask("task-1");
			expect(task).not.toBeNull();
			expect(task?.rawContent).toContain("## Why this matters");
			expect(task?.rawContent).toContain("Closes the Q2 hygiene gate");
			expect(task?.whyThisMatters).toBe("Closes the Q2 hygiene gate");
		});

		it("places the section after Acceptance Criteria and before Implementation Plan", async () => {
			const result = await $`bun ${[
				CLI_PATH,
				"task",
				"create",
				"Ordered task",
				"-d",
				"Some description",
				"--ac",
				"AC one",
				"--why",
				"Because Q2 work needs grounding",
				"--plan",
				"Step 1; Step 2",
			]}`
				.cwd(TEST_DIR)
				.quiet()
				.nothrow();
			expect(result.exitCode).toBe(0);

			const core = new Core(TEST_DIR);
			const task = await core.filesystem.loadTask("task-1");
			expect(task).not.toBeNull();
			const body = task?.rawContent ?? "";
			const descIdx = body.indexOf("## Description");
			const acIdx = body.indexOf("## Acceptance Criteria");
			const whyIdx = body.indexOf("## Why this matters");
			const planIdx = body.indexOf("## Implementation Plan");
			expect(descIdx).toBeGreaterThanOrEqual(0);
			expect(acIdx).toBeGreaterThan(descIdx);
			expect(whyIdx).toBeGreaterThan(acIdx);
			expect(planIdx).toBeGreaterThan(whyIdx);
		});

		it("omits the section when --why is not provided", async () => {
			const result = await $`bun ${[CLI_PATH, "task", "create", "No-why task"]}`.cwd(TEST_DIR).quiet().nothrow();
			expect(result.exitCode).toBe(0);

			const core = new Core(TEST_DIR);
			const task = await core.filesystem.loadTask("task-1");
			expect(task).not.toBeNull();
			expect(task?.rawContent).not.toContain("## Why this matters");
		});
	});

	describe("task edit --why", () => {
		it("adds the section to an existing task", async () => {
			const createResult = await $`bun ${[CLI_PATH, "task", "create", "Existing task"]}`
				.cwd(TEST_DIR)
				.quiet()
				.nothrow();
			expect(createResult.exitCode).toBe(0);

			const editResult = await $`bun ${[CLI_PATH, "task", "edit", "1", "--why", "Important for hygiene"]}`
				.cwd(TEST_DIR)
				.quiet()
				.nothrow();
			expect(editResult.exitCode).toBe(0);

			const core = new Core(TEST_DIR);
			const task = await core.filesystem.loadTask("task-1");
			expect(task?.rawContent).toContain("## Why this matters");
			expect(task?.rawContent).toContain("Important for hygiene");
			expect(task?.whyThisMatters).toBe("Important for hygiene");
		});

		it("replaces existing 'Why this matters' content idempotently (no duplicate sections)", async () => {
			const createResult = await $`bun ${[CLI_PATH, "task", "create", "Why task", "--why", "Initial reason"]}`
				.cwd(TEST_DIR)
				.quiet()
				.nothrow();
			expect(createResult.exitCode).toBe(0);

			const editResult = await $`bun ${[CLI_PATH, "task", "edit", "1", "--why", "Updated reason"]}`
				.cwd(TEST_DIR)
				.quiet()
				.nothrow();
			expect(editResult.exitCode).toBe(0);

			const core = new Core(TEST_DIR);
			const task = await core.filesystem.loadTask("task-1");
			const body = task?.rawContent ?? "";
			expect(body).toContain("Updated reason");
			expect(body).not.toContain("Initial reason");
			// Only one section header
			const occurrences = body.match(/## Why this matters/g) ?? [];
			expect(occurrences.length).toBe(1);
		});
	});
});
