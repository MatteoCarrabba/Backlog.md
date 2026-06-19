import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { $ } from "bun";
import { Core } from "../index.ts";
import { createUniqueTestDir, initializeTestProject, safeCleanup } from "./test-utils.ts";

let TEST_DIR: string;

describe("CLI --quadrant round-trip", () => {
	const cliPath = join(process.cwd(), "src", "cli.ts");

	beforeEach(async () => {
		TEST_DIR = createUniqueTestDir("test-quadrant-cli");
		await rm(TEST_DIR, { recursive: true, force: true }).catch(() => {});
		await mkdir(TEST_DIR, { recursive: true });
		await $`git init -b main`.cwd(TEST_DIR).quiet();
		await $`git config user.name "Test User"`.cwd(TEST_DIR).quiet();
		await $`git config user.email test@example.com`.cwd(TEST_DIR).quiet();
		const core = new Core(TEST_DIR);
		await initializeTestProject(core, "Quadrant CLI Test");
	});

	afterEach(async () => {
		await safeCleanup(TEST_DIR).catch(() => {});
	});

	it("persists --quadrant Q2 on create and round-trips through task view --json", async () => {
		const create = await $`bun ${cliPath} task create "Quad create" --quadrant Q2`.cwd(TEST_DIR).quiet();
		expect(create.exitCode).toBe(0);

		const view = await $`bun ${cliPath} task view 1 --json`.cwd(TEST_DIR).quiet();
		expect(view.exitCode).toBe(0);
		const parsed = JSON.parse(view.stdout.toString());
		expect(parsed.quadrant).toBe("Q2");
	});

	it("persists --quadrant Q3 on edit and round-trips through task view --json", async () => {
		const create = await $`bun ${cliPath} task create "Quad edit"`.cwd(TEST_DIR).quiet();
		expect(create.exitCode).toBe(0);

		const edit = await $`bun ${cliPath} task edit 1 --quadrant Q3`.cwd(TEST_DIR).quiet();
		expect(edit.exitCode).toBe(0);

		const view = await $`bun ${cliPath} task view 1 --json`.cwd(TEST_DIR).quiet();
		expect(view.exitCode).toBe(0);
		const parsed = JSON.parse(view.stdout.toString());
		expect(parsed.quadrant).toBe("Q3");
	});
});
