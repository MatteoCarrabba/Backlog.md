import { readdir, stat, writeFile } from "node:fs/promises";
import { basename, join, relative } from "node:path";
import { Core } from "../core/backlog.ts";
import {
	classifySurface,
	listReminders,
	type Reminder,
	todayISO,
} from "../core/reminder-loader.ts";
import type { Quadrant, Task } from "../types/index.ts";
import { resolveBacklogDirectory } from "../utils/backlog-directory.ts";

export interface CrossProjectFilters {
	excludeDormant?: boolean;
	excludeArchived?: boolean;
	includeCompleted?: boolean;
	quadrants?: Quadrant[];
	statuses?: string[];
	assignees?: string[];
	priorities?: Array<"high" | "medium" | "low">;
}

export interface CrossProjectOptions extends CrossProjectFilters {
	root?: string;
	json?: boolean;
	plain?: boolean;
	write?: string;
	/** Include due-today + overdue + already-surfaced reminders (default: true). */
	reminders?: boolean;
	/** Show only reminders, suppress tasks. */
	remindersOnly?: boolean;
	/** Include pending (future) reminders too. */
	includePendingReminders?: boolean;
	/** Override "today" for testing. */
	today?: string;
}

export interface CrossProjectReminderEntry {
	reminder: Reminder;
	overdueDays: number;
	tag: string | null; // [OVERDUE since YYYY-MM-DD] or null
	pending: boolean; // true if surface_on is still in the future
}

export interface CrossProjectReminderGroup {
	name: string;
	path: string;
	reminders: CrossProjectReminderEntry[];
}

export interface CrossProjectGroup {
	name: string;
	path: string;
	tasks: Task[];
}

export interface CrossProjectResult {
	generatedAt: string;
	root: string;
	filters: CrossProjectFilters;
	projects: CrossProjectGroup[];
	reminders?: CrossProjectReminderGroup[];
	remindersToday?: string;
}

/**
 * Discover project task directories under <root>.
 *
 * Default behavior: glob `<root>/&#42;/_tasks/config.yml` (one level deep).
 * Each match yields a project root (the parent of the discovered backlog dir).
 */
export async function discoverProjects(root: string): Promise<string[]> {
	let entries: string[];
	try {
		entries = await readdir(root);
	} catch {
		return [];
	}

	const projectRoots: string[] = [];
	for (const entry of entries) {
		if (entry.startsWith(".")) continue;
		const candidate = join(root, entry);
		let isDir = false;
		try {
			isDir = (await stat(candidate)).isDirectory();
		} catch {
			continue;
		}
		if (!isDir) continue;

		// Use resolveBacklogDirectory so we honor both `_tasks/` and `.backlog/`
		// as well as a `backlog.config.yml` pointing at a custom path.
		const resolution = resolveBacklogDirectory(candidate);
		if (resolution.configPath) {
			projectRoots.push(candidate);
			continue;
		}

		// Fall back to a nested layout: <root>/<entry>/<sub>/_tasks/config.yml.
		// This is needed for groupings like `Dormant Projects/<project>/_tasks/`.
		try {
			const subEntries = await readdir(candidate);
			for (const sub of subEntries) {
				if (sub.startsWith(".")) continue;
				const nested = join(candidate, sub);
				let nestedIsDir = false;
				try {
					nestedIsDir = (await stat(nested)).isDirectory();
				} catch {
					continue;
				}
				if (!nestedIsDir) continue;
				const nestedResolution = resolveBacklogDirectory(nested);
				if (nestedResolution.configPath) {
					projectRoots.push(nested);
				}
			}
		} catch {
			// Ignore unreadable subtrees.
		}
	}

	return projectRoots;
}

function projectGroupingPath(root: string, projectPath: string): string {
	const rel = relative(root, projectPath);
	return rel.split(/[\\/]/).filter(Boolean)[0] ?? "";
}

function shouldKeepProject(root: string, projectPath: string, filters: CrossProjectFilters): boolean {
	const top = projectGroupingPath(root, projectPath);
	if (filters.excludeDormant && top === "Dormant Projects") return false;
	if (filters.excludeArchived && top === "Archives") return false;
	return true;
}

function applyTaskFilters(tasks: Task[], filters: CrossProjectFilters): Task[] {
	return tasks.filter((task) => {
		if (!filters.includeCompleted && task.status?.toLowerCase() === "done") return false;
		if (filters.statuses && filters.statuses.length > 0) {
			const lc = task.status?.toLowerCase();
			if (!filters.statuses.some((s) => s.toLowerCase() === lc)) return false;
		}
		if (filters.assignees && filters.assignees.length > 0) {
			const assignee = task.assignee?.toLowerCase() ?? "";
			if (!filters.assignees.some((a) => a.toLowerCase() === assignee)) return false;
		}
		if (filters.priorities && filters.priorities.length > 0) {
			if (!task.priority || !filters.priorities.includes(task.priority)) return false;
		}
		if (filters.quadrants && filters.quadrants.length > 0) {
			if (!task.quadrant || !filters.quadrants.includes(task.quadrant)) return false;
		}
		return true;
	});
}

async function loadProjectGroup(projectPath: string): Promise<CrossProjectGroup | null> {
	const core = new Core(projectPath);
	let tasks: Task[];
	try {
		tasks = await core.filesystem.listTasks();
	} catch {
		return null;
	}
	const config = await core.filesystem.loadConfig().catch(() => null);
	const name = config?.projectName?.trim() || basename(projectPath);
	return { name, path: projectPath, tasks };
}

async function collectReminders(
	projectPath: string,
	projectName: string,
	options: { today: string; includePending: boolean },
): Promise<CrossProjectReminderGroup | null> {
	const all = await listReminders(projectPath).catch(() => [] as Reminder[]);
	const entries: CrossProjectReminderEntry[] = [];
	for (const r of all) {
		if (r.status === "dismissed" || r.status === "promoted") continue;

		const cls = classifySurface(r, options.today);
		const isPending = r.status === "pending" && r.surfaceOn > options.today;

		if (isPending && !options.includePending) continue;

		// cross-project is read-only: it does not mutate reminder state. Surfacing
		// (status pending → surfaced + fired_at + Inbox:Outbox copy) happens via
		// `backlog reminder surface`, via dismiss/promote (which handle pending
		// directly), or via the briefing-draft skill at brief-assembly time. This
		// keeps cross-project a glance command rather than a state mutator.

		entries.push({
			reminder: r,
			overdueDays: cls.overdueDays,
			tag: cls.tag,
			pending: isPending,
		});
	}

	if (entries.length === 0) return null;

	// Sort: overdue (largest overdueDays first) → due-today → pending.
	entries.sort((a, b) => {
		if (a.pending !== b.pending) return a.pending ? 1 : -1;
		if (a.overdueDays !== b.overdueDays) return b.overdueDays - a.overdueDays;
		return a.reminder.surfaceOn.localeCompare(b.reminder.surfaceOn);
	});

	return { name: projectName, path: projectPath, reminders: entries };
}

export async function gatherCrossProjectData(options: CrossProjectOptions): Promise<CrossProjectResult> {
	const root = options.root ?? join(process.env.HOME ?? "", "Documents");
	const projectRoots = await discoverProjects(root);

	const filters: CrossProjectFilters = {
		excludeDormant: options.excludeDormant,
		excludeArchived: options.excludeArchived,
		includeCompleted: options.includeCompleted,
		quadrants: options.quadrants,
		statuses: options.statuses,
		assignees: options.assignees,
		priorities: options.priorities,
	};

	const filteredRoots = projectRoots.filter((p) => shouldKeepProject(root, p, filters));

	const includeTasks = !options.remindersOnly;
	const includeReminders = options.reminders !== false; // default-on
	const includePending = Boolean(options.includePendingReminders);
	const today = options.today ?? todayISO();

	const groups: CrossProjectGroup[] = [];
	const reminderGroups: CrossProjectReminderGroup[] = [];

	for (const projectPath of filteredRoots) {
		if (includeTasks) {
			const group = await loadProjectGroup(projectPath);
			if (group) {
				const filteredTasks = applyTaskFilters(group.tasks, filters);
				if (filteredTasks.length > 0) groups.push({ ...group, tasks: filteredTasks });
			}
		}

		if (includeReminders) {
			const config = await new Core(projectPath).filesystem.loadConfig().catch(() => null);
			const projectName = config?.projectName?.trim() || basename(projectPath);
			const rg = await collectReminders(projectPath, projectName, {
				today,
				includePending,
			}).catch(() => null);
			if (rg) reminderGroups.push(rg);
		}
	}

	groups.sort((a, b) => a.name.localeCompare(b.name));
	reminderGroups.sort((a, b) => a.name.localeCompare(b.name));

	return {
		generatedAt: new Date().toISOString(),
		root,
		filters,
		projects: groups,
		reminders: includeReminders ? reminderGroups : undefined,
		remindersToday: includeReminders ? today : undefined,
	};
}

function formatTaskLine(task: Task): string {
	const parts = [`[${task.status || "?"}]`];
	if (task.priority) parts.push(`[${task.priority}]`);
	if (task.quadrant) parts.push(`[${task.quadrant}]`);
	parts.push(`${task.id}: ${task.title}`);
	return `- ${parts.join(" ")}`;
}

function describeFilters(filters: CrossProjectFilters): string {
	const parts: string[] = [];
	if (filters.excludeDormant) parts.push("exclude-dormant");
	if (filters.excludeArchived) parts.push("exclude-archived");
	if (filters.includeCompleted) parts.push("include-completed");
	if (filters.quadrants?.length) parts.push(`quadrant=${filters.quadrants.join(",")}`);
	if (filters.statuses?.length) parts.push(`status=${filters.statuses.join(",")}`);
	if (filters.assignees?.length) parts.push(`assignee=${filters.assignees.join(",")}`);
	if (filters.priorities?.length) parts.push(`priority=${filters.priorities.join(",")}`);
	return parts.length === 0 ? "(none)" : parts.join(", ");
}

function formatReminderLine(entry: CrossProjectReminderEntry): string {
	const r = entry.reminder;
	const tagPart = entry.tag ? `${entry.tag} ` : entry.pending ? "[pending] " : "[due today] ";
	const recurPart = r.recur ? " [recur]" : "";
	return `- ${tagPart}${r.id}: ${r.title} (surface_on: ${r.surfaceOn})${recurPart}`;
}

export function renderPlain(result: CrossProjectResult, options: { autoGenerated?: boolean } = {}): string {
	const lines: string[] = [];
	if (options.autoGenerated) {
		lines.push(
			`<!-- AUTO-GENERATED by 'backlog cross-project' on ${result.generatedAt}; DO NOT EDIT - regenerate via the CLI -->`,
			"",
		);
	}
	lines.push("# Cross-project tasks");
	lines.push("");
	lines.push(`- Generated: ${result.generatedAt}`);
	lines.push(`- Root: ${result.root}`);
	lines.push(`- Filters: ${describeFilters(result.filters)}`);
	lines.push("");

	const hasReminderGroups = (result.reminders ?? []).length > 0;

	if (result.projects.length === 0 && !hasReminderGroups) {
		lines.push("_No tasks matched the current filters._");
		lines.push("");
		return lines.join("\n");
	}

	for (const project of result.projects) {
		lines.push(`## ${project.name}`);
		lines.push("");
		lines.push(`Path: ${project.path}`);
		lines.push("");
		for (const task of project.tasks) {
			lines.push(formatTaskLine(task));
		}
		lines.push("");
	}

	if (hasReminderGroups) {
		lines.push("---");
		lines.push("");
		lines.push("# Reminders");
		lines.push("");
		for (const group of result.reminders ?? []) {
			lines.push(`## ${group.name} (reminders)`);
			lines.push("");
			lines.push(`Path: ${group.path}`);
			lines.push("");
			for (const entry of group.reminders) {
				lines.push(formatReminderLine(entry));
			}
			lines.push("");
		}
	}

	return lines.join("\n");
}

export async function runCrossProjectCommand(options: CrossProjectOptions): Promise<void> {
	const result = await gatherCrossProjectData(options);

	if (options.write) {
		const text = renderPlain(result, { autoGenerated: true });
		await writeFile(options.write, text, "utf8");
		console.log(`Wrote ${result.projects.length} project(s) to ${options.write}`);
		return;
	}

	if (options.json) {
		process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
		return;
	}

	process.stdout.write(`${renderPlain(result)}\n`);
}
