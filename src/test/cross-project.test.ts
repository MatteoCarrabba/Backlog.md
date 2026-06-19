import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type CrossProjectOptions,
	discoverProjects,
	gatherCrossProjectData,
	renderPlain,
	runCrossProjectCommand,
} from "../commands/cross-project.ts";

interface SeedTask {
	id: string;
	title: string;
	status?: string;
	priority?: "high" | "medium" | "low";
	quadrant?: "Q1" | "Q2" | "Q3" | "Q4";
	assignee?: string;
}

async function seedProject(
	root: string,
	rel: string,
	projectName: string,
	tasks: SeedTask[],
	options: { backlogDir?: string } = {},
): Promise<string> {
	const projectDir = join(root, rel);
	const backlogDir = options.backlogDir ?? "_tasks";
	const tasksDir = join(projectDir, backlogDir, "tasks");
	await mkdir(tasksDir, { recursive: true });
	await writeFile(
		join(projectDir, backlogDir, "config.yml"),
		`project_name: "${projectName}"\nstatuses: ["To Do", "In Progress", "Done"]\n`,
	);
	for (const task of tasks) {
		const lines = ["---", `id: ${task.id}`, `title: ${task.title}`, `status: ${task.status ?? "To Do"}`];
		if (task.priority) lines.push(`priority: ${task.priority}`);
		if (task.quadrant) lines.push(`quadrant: ${task.quadrant}`);
		if (task.assignee) lines.push(`assignee: ${task.assignee}`);
		lines.push("created_date: 2026-01-01", "---", "", `# ${task.title}`, "");
		const slug = task.title.replace(/[^a-zA-Z0-9]+/g, "-");
		await writeFile(join(tasksDir, `task-${task.id.replace(/^TASK-/, "")} - ${slug}.md`), lines.join("\n"));
	}
	return projectDir;
}

describe("cross-project command", () => {
	let testRoot: string;

	beforeEach(async () => {
		testRoot = join(tmpdir(), `cross-project-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
		await mkdir(testRoot, { recursive: true });
	});

	afterEach(async () => {
		await rm(testRoot, { recursive: true, force: true });
	});

	describe("discoverProjects", () => {
		it("finds projects with _tasks/config.yml directly under root", async () => {
			await seedProject(testRoot, "ProjectA", "Project A", [{ id: "TASK-1", title: "Alpha" }]);
			await seedProject(testRoot, "ProjectB", "Project B", [{ id: "TASK-1", title: "Beta" }]);

			const found = await discoverProjects(testRoot);
			expect(found.length).toBe(2);
			expect(found.some((p) => p.endsWith("ProjectA"))).toBe(true);
			expect(found.some((p) => p.endsWith("ProjectB"))).toBe(true);
		});

		it("finds projects nested one level deeper (e.g. Dormant Projects/<name>)", async () => {
			await seedProject(testRoot, "Dormant Projects/Hibernate", "Hibernate", [{ id: "TASK-1", title: "Sleep" }]);

			const found = await discoverProjects(testRoot);
			expect(found.length).toBe(1);
			expect(found[0]?.endsWith(join("Dormant Projects", "Hibernate"))).toBe(true);
		});

		it("ignores directories without a recognized backlog dir", async () => {
			await mkdir(join(testRoot, "NotAProject", "random"), { recursive: true });
			const found = await discoverProjects(testRoot);
			expect(found.length).toBe(0);
		});

		it("returns an empty list when root does not exist", async () => {
			const found = await discoverProjects(join(testRoot, "missing"));
			expect(found.length).toBe(0);
		});
	});

	describe("gatherCrossProjectData", () => {
		const baseOptions = (): CrossProjectOptions => ({ root: testRoot });

		it("aggregates tasks across projects and skips Done by default", async () => {
			await seedProject(testRoot, "Alpha", "Alpha", [
				{ id: "TASK-1", title: "Open thing", status: "To Do" },
				{ id: "TASK-2", title: "Done thing", status: "Done" },
			]);
			await seedProject(testRoot, "Beta", "Beta", [{ id: "TASK-1", title: "Beta open", status: "In Progress" }]);

			const result = await gatherCrossProjectData(baseOptions());
			expect(result.projects.length).toBe(2);
			const alpha = result.projects.find((p) => p.name === "Alpha");
			expect(alpha?.tasks.length).toBe(1);
			expect(alpha?.tasks[0]?.title).toBe("Open thing");
		});

		it("includes Done tasks when --include-completed is set", async () => {
			await seedProject(testRoot, "Alpha", "Alpha", [
				{ id: "TASK-1", title: "Open", status: "To Do" },
				{ id: "TASK-2", title: "Done", status: "Done" },
			]);
			const result = await gatherCrossProjectData({ ...baseOptions(), includeCompleted: true });
			const alpha = result.projects.find((p) => p.name === "Alpha");
			expect(alpha?.tasks.length).toBe(2);
		});

		it("excludes dormant projects when requested", async () => {
			await seedProject(testRoot, "Active", "Active", [{ id: "TASK-1", title: "alive" }]);
			await seedProject(testRoot, "Dormant Projects/Old", "Old", [{ id: "TASK-1", title: "dusty" }]);

			const result = await gatherCrossProjectData({ ...baseOptions(), excludeDormant: true });
			expect(result.projects.length).toBe(1);
			expect(result.projects[0]?.name).toBe("Active");
		});

		it("excludes archived projects when requested", async () => {
			await seedProject(testRoot, "Active", "Active", [{ id: "TASK-1", title: "alive" }]);
			await seedProject(testRoot, "Archives/Old", "Old", [{ id: "TASK-1", title: "frozen" }]);

			const result = await gatherCrossProjectData({ ...baseOptions(), excludeArchived: true });
			expect(result.projects.length).toBe(1);
			expect(result.projects[0]?.name).toBe("Active");
		});

		it("filters by quadrant", async () => {
			await seedProject(testRoot, "Alpha", "Alpha", [
				{ id: "TASK-1", title: "Q1 task", quadrant: "Q1" },
				{ id: "TASK-2", title: "Q2 task", quadrant: "Q2" },
			]);

			const result = await gatherCrossProjectData({ ...baseOptions(), quadrants: ["Q2"] });
			expect(result.projects.length).toBe(1);
			expect(result.projects[0]?.tasks.length).toBe(1);
			expect(result.projects[0]?.tasks[0]?.title).toBe("Q2 task");
		});

		it("filters by status (case-insensitive)", async () => {
			await seedProject(testRoot, "Alpha", "Alpha", [
				{ id: "TASK-1", title: "Doing", status: "In Progress" },
				{ id: "TASK-2", title: "Pending", status: "To Do" },
			]);

			const result = await gatherCrossProjectData({ ...baseOptions(), statuses: ["in progress"] });
			expect(result.projects.length).toBe(1);
			expect(result.projects[0]?.tasks[0]?.title).toBe("Doing");
		});

		it("filters by assignee", async () => {
			await seedProject(testRoot, "Alpha", "Alpha", [
				{ id: "TASK-1", title: "Mine", assignee: "@me" },
				{ id: "TASK-2", title: "Theirs", assignee: "@them" },
			]);

			const result = await gatherCrossProjectData({ ...baseOptions(), assignees: ["@me"] });
			expect(result.projects[0]?.tasks.length).toBe(1);
			expect(result.projects[0]?.tasks[0]?.title).toBe("Mine");
		});

		it("filters by priority", async () => {
			await seedProject(testRoot, "Alpha", "Alpha", [
				{ id: "TASK-1", title: "Hot", priority: "high" },
				{ id: "TASK-2", title: "Cool", priority: "low" },
			]);

			const result = await gatherCrossProjectData({ ...baseOptions(), priorities: ["high"] });
			expect(result.projects[0]?.tasks.length).toBe(1);
			expect(result.projects[0]?.tasks[0]?.title).toBe("Hot");
		});

		it("combines multiple filters (AND semantics)", async () => {
			await seedProject(testRoot, "Alpha", "Alpha", [
				{ id: "TASK-1", title: "Match", priority: "high", quadrant: "Q1", status: "To Do" },
				{ id: "TASK-2", title: "Wrong priority", priority: "low", quadrant: "Q1", status: "To Do" },
				{ id: "TASK-3", title: "Wrong quadrant", priority: "high", quadrant: "Q2", status: "To Do" },
			]);

			const result = await gatherCrossProjectData({
				...baseOptions(),
				priorities: ["high"],
				quadrants: ["Q1"],
			});
			expect(result.projects[0]?.tasks.length).toBe(1);
			expect(result.projects[0]?.tasks[0]?.title).toBe("Match");
		});

		it("drops projects with zero matching tasks from the output", async () => {
			await seedProject(testRoot, "Alpha", "Alpha", [{ id: "TASK-1", title: "Open", status: "To Do" }]);
			await seedProject(testRoot, "Beta", "Beta", [{ id: "TASK-1", title: "Done", status: "Done" }]);

			const result = await gatherCrossProjectData(baseOptions());
			expect(result.projects.length).toBe(1);
			expect(result.projects[0]?.name).toBe("Alpha");
		});
	});

	describe("renderPlain", () => {
		it("groups by project and formats task lines", async () => {
			await seedProject(testRoot, "Alpha", "Alpha", [
				{ id: "TASK-1", title: "Hello", priority: "high", quadrant: "Q2", status: "To Do" },
			]);
			const result = await gatherCrossProjectData({ root: testRoot });
			const text = renderPlain(result);
			expect(text).toContain("# Cross-project tasks");
			expect(text).toContain("## Alpha");
			expect(text).toContain("- [To Do] [high] [Q2] TASK-1: Hello");
		});

		it("includes the auto-generated header when requested", async () => {
			await seedProject(testRoot, "Alpha", "Alpha", [{ id: "TASK-1", title: "Hello" }]);
			const result = await gatherCrossProjectData({ root: testRoot });
			const text = renderPlain(result, { autoGenerated: true });
			expect(text.startsWith("<!-- AUTO-GENERATED by 'backlog cross-project'")).toBe(true);
			expect(text).toContain("DO NOT EDIT");
		});

		it("renders an empty-state line when nothing matches", async () => {
			const result = await gatherCrossProjectData({ root: testRoot });
			const text = renderPlain(result);
			expect(text).toContain("_No tasks matched the current filters._");
		});
	});

	describe("runCrossProjectCommand --write", () => {
		it("writes plain output to the given path with the regenerated-by header", async () => {
			await seedProject(testRoot, "Alpha", "Alpha", [{ id: "TASK-1", title: "Written" }]);
			const outPath = join(testRoot, "out.md");
			await runCrossProjectCommand({ root: testRoot, write: outPath });
			const written = await readFile(outPath, "utf8");
			expect(written.startsWith("<!-- AUTO-GENERATED by 'backlog cross-project'")).toBe(true);
			expect(written).toContain("## Alpha");
			expect(written).toContain("TASK-1: Written");
		});
	});
});
