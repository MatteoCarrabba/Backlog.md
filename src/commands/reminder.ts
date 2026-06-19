/**
 * `backlog reminder ...` subcommand actions. Thin layer over reminder-loader.ts
 * + Core (for promote -> task creation).
 */

import { readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Core } from "../core/backlog.ts";
import {
	type Reminder,
	type ReminderCreateInput,
	type ReminderRecur,
	type ReminderSurfaceTo,
	classifySurface,
	createReminder,
	dismissReminder,
	listReminders,
	loadReminder,
	markSurfaced,
	materializeInboxOutbox,
	parseRecur,
	promoteReminder,
	saveReminder,
	todayISO,
} from "../core/reminder-loader.ts";

export interface ReminderCreateCliArgs {
	title: string;
	on: string;
	to?: string;
	recur?: string;
	recurUntil?: string;
	createdBy?: string;
	createdByDetail?: string;
	body?: string;
	then?: string;
}

function findInboxOutboxRoot(projectRoot: string): string {
	// Walk upward from projectRoot looking for an Inbox:Outbox/ directory.
	// Default: <projectRoot>/Inbox:Outbox.
	let current = projectRoot;
	for (let i = 0; i < 6; i++) {
		const candidate = join(current, "Inbox:Outbox");
		try {
			require("node:fs").statSync(candidate);
			return candidate;
		} catch {
			// try parent
		}
		const parent = dirname(current);
		if (parent === current) break;
		current = parent;
	}
	return join(projectRoot, "Inbox:Outbox");
}

export async function cmdCreate(projectRoot: string, args: ReminderCreateCliArgs): Promise<Reminder> {
	const surfaceTo = (args.to as ReminderSurfaceTo | undefined) ?? "brief";
	if (surfaceTo !== "brief" && surfaceTo !== "inbox-outbox") {
		throw new Error(`Invalid --to: ${args.to}. Must be 'brief' or 'inbox-outbox'.`);
	}
	let recur: ReminderRecur | null = null;
	if (args.recur) {
		recur = parseRecur(args.recur);
		if (!recur) throw new Error(`Invalid --recur: ${args.recur}. Must be yearly|monthly|weekly|every-N-days.`);
	}
	const input: ReminderCreateInput = {
		title: args.title,
		surfaceOn: args.on,
		surfaceTo,
		recur,
		recurUntil: args.recurUntil ?? null,
		createdBy: args.createdBy === "agent" ? "agent" : args.createdBy === "user" ? "user" : undefined,
		createdByDetail: args.createdByDetail,
		body: args.body,
		then: args.then,
	};
	if (input.createdBy === "agent" && !input.createdByDetail) {
		throw new Error("--created-by agent requires --created-by-detail");
	}
	if (!/^\d{4}-\d{2}-\d{2}$/.test(args.on)) {
		throw new Error(`--on must be a YYYY-MM-DD date; got ${args.on}`);
	}
	const r = await createReminder(projectRoot, input);
	return r;
}

export interface ReminderListCliArgs {
	pending?: boolean;
	dueOn?: string;
	includeArchived?: boolean;
	plain?: boolean;
	json?: boolean;
}

export async function cmdList(projectRoot: string, args: ReminderListCliArgs): Promise<Reminder[]> {
	const all = await listReminders(projectRoot, "_tasks", { includeArchived: Boolean(args.includeArchived) });
	const today = todayISO();
	let filtered: Reminder[];

	if (args.dueOn) {
		filtered = all.filter((r) => r.surfaceOn === args.dueOn && r.status !== "dismissed" && r.status !== "promoted");
	} else if (args.pending) {
		filtered = all.filter((r) => r.status === "pending");
	} else {
		// Default: surfaced + due-today + overdue
		filtered = all.filter((r) => {
			if (r.status === "dismissed" || r.status === "promoted") return false;
			if (r.status === "surfaced") return true;
			return r.surfaceOn <= today; // pending and due/overdue
		});
	}

	return filtered;
}

export function formatReminderList(reminders: Reminder[], today = todayISO()): string {
	if (reminders.length === 0) return "(no reminders)";
	const lines: string[] = [];
	for (const r of reminders) {
		const cls = classifySurface(r, today);
		const tag = cls.tag
			? `${cls.tag} `
			: r.surfaceOn === today
				? "[due today] "
				: r.status === "surfaced"
					? "[surfaced] "
					: r.surfaceOn > today
						? "[pending] "
						: "";
		const recur = r.recur ? " [recur]" : "";
		lines.push(`${tag}${r.id} (${r.surfaceOn}): ${r.title}${recur}`);
	}
	return lines.join("\n");
}

export async function cmdView(projectRoot: string, id: string): Promise<{ reminder: Reminder; raw: string } | null> {
	const r = await loadReminder(projectRoot, id);
	if (!r) return null;
	const raw = await readFile(r.filePath, "utf8");
	return { reminder: r, raw };
}

export interface ReminderEditCliArgs {
	on?: string;
	to?: string;
	recur?: string;
	recurUntil?: string;
	body?: string;
	title?: string;
}

export async function cmdEdit(
	projectRoot: string,
	id: string,
	args: ReminderEditCliArgs,
): Promise<Reminder | null> {
	const r = await loadReminder(projectRoot, id);
	if (!r) return null;
	if (args.on) {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(args.on)) throw new Error(`--on must be YYYY-MM-DD; got ${args.on}`);
		r.surfaceOn = args.on;
	}
	if (args.to) {
		if (args.to !== "brief" && args.to !== "inbox-outbox") {
			throw new Error(`Invalid --to: ${args.to}`);
		}
		r.surfaceTo = args.to as ReminderSurfaceTo;
	}
	if (args.recur !== undefined) {
		if (args.recur === "" || args.recur === "null") {
			r.recur = null;
		} else {
			const rr = parseRecur(args.recur);
			if (!rr) throw new Error(`Invalid --recur: ${args.recur}`);
			r.recur = rr;
		}
	}
	if (args.recurUntil !== undefined) {
		r.recurUntil = args.recurUntil === "" || args.recurUntil === "null" ? null : args.recurUntil;
	}
	if (args.title) {
		// Replace the first H1 line in the body.
		const lines = r.body.split("\n");
		const idx = lines.findIndex((l) => /^#\s+/.test(l));
		if (idx >= 0) lines[idx] = `# ${args.title}`;
		else lines.unshift(`# ${args.title}`, "");
		r.body = lines.join("\n");
		r.title = args.title;
	}
	if (args.body !== undefined) {
		r.body = args.body;
	}
	await saveReminder(r);
	return r;
}

export async function cmdDismiss(
	projectRoot: string,
	id: string,
	options: { note?: string; today?: string } = {},
): Promise<{ reminder: Reminder; archivedTo?: string; advancedTo?: string } | null> {
	const r = await loadReminder(projectRoot, id);
	if (!r) return null;
	return dismissReminder(r, { today: options.today, note: options.note });
}

export async function cmdPromote(
	projectRoot: string,
	id: string,
	options: { note?: string; today?: string } = {},
): Promise<{ reminder: Reminder; archivedTo?: string; advancedTo?: string; taskId: string } | null> {
	const r = await loadReminder(projectRoot, id);
	if (!r) return null;

	// Create the task first using Core.
	const core = new Core(projectRoot);
	await core.ensureConfigLoaded();
	// We need the new task's id BEFORE we record promoted_to_task on the reminder, so just
	// create then capture.
	const today = options.today ?? todayISO();

	const { extractThenBlock } = await import("../core/reminder-loader.ts");
	const thenBlock = extractThenBlock(r.body);
	const description =
		(thenBlock ?? r.body.replace(/^#\s+.+\n+/, "").trim()) +
		`\n\n---\nPromoted from ${r.id} on ${today}.\n`;

	const { task } = await core.createTaskFromInput({
		title: r.title,
		description,
	});

	const result = await promoteReminder(r, task.id, { today, note: options.note });
	return { ...result, taskId: task.id };
}

/**
 * Surface (idempotent) — mark due/overdue reminders as surfaced and write
 * inbox-outbox copies if applicable. Used by callers that want to "land" the
 * surfacing side effect without listing.
 */
export async function cmdSurface(
	projectRoot: string,
	options: { today?: string; inboxOutboxRoot?: string } = {},
): Promise<Reminder[]> {
	const today = options.today ?? todayISO();
	const inboxOutboxRoot = options.inboxOutboxRoot ?? findInboxOutboxRoot(projectRoot);
	const all = await listReminders(projectRoot);
	const surfaced: Reminder[] = [];
	for (const r of all) {
		if (r.status !== "pending") continue;
		if (r.surfaceOn > today) continue;
		await markSurfaced(r, new Date().toISOString(), inboxOutboxRoot);
		surfaced.push(r);
	}
	return surfaced;
}

// Re-export commonly used helpers so the CLI layer can stay thin.
export { todayISO, classifySurface, materializeInboxOutbox };

// Used by tests only — we want a deterministic seam to write the inbox-outbox
// file path without standing up the full cross-project pipeline.
export async function ensureFile(path: string, content: string): Promise<void> {
	await writeFile(path, content, "utf8");
	await stat(path);
}
