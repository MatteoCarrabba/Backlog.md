/**
 * Reminder loading + lifecycle helpers.
 *
 * Reminders are time-keyed, single-fire (or recurring) markdown files living at
 * `<project-root>/<backlog-dir>/reminders/`. They are NOT tasks — no AC, no DoD,
 * no quadrant, no priority. See REMINDERS_DESIGN.md for the full schema.
 *
 * This module is intentionally self-contained — it talks to the filesystem
 * directly via gray-matter + node:fs, mirroring the lightweight shape of
 * reminder files and avoiding the heavier Task pipeline.
 */

import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import matter from "gray-matter";

export type ReminderStatus = "pending" | "surfaced" | "dismissed" | "promoted";
export type ReminderSurfaceTo = "brief" | "inbox-outbox";
export type ReminderRecur = "yearly" | "monthly" | "weekly" | { everyNDays: number };

export interface Reminder {
	id: string;
	title: string;
	surfaceOn: string; // ISO date YYYY-MM-DD
	surfaceTo: ReminderSurfaceTo;
	status: ReminderStatus;
	created?: string;
	createdBy?: "user" | "agent";
	createdByDetail?: string;
	firedAt?: string | null;
	promotedToTask?: string | null;
	recur?: ReminderRecur | null;
	recurUntil?: string | null;
	body: string;
	filePath: string;
	frontmatter: Record<string, unknown>;
}

export interface ReminderCreateInput {
	title: string;
	surfaceOn: string;
	surfaceTo?: ReminderSurfaceTo;
	createdBy?: "user" | "agent";
	createdByDetail?: string;
	recur?: ReminderRecur | null;
	recurUntil?: string | null;
	body?: string;
	then?: string;
}

const REMINDER_PREFIX = "REMINDER";

/* ------------------------------------------------------------------ */
/* Path helpers                                                        */
/* ------------------------------------------------------------------ */

export function remindersDir(projectRoot: string, backlogDir = "_tasks"): string {
	return join(projectRoot, backlogDir, "reminders");
}

export function archivedRemindersDir(projectRoot: string, backlogDir = "_tasks"): string {
	return join(remindersDir(projectRoot, backlogDir), "_archived");
}

export function buildReminderFilename(id: string, surfaceOn: string, slug: string): string {
	const numeric = id.replace(/^REMINDER-/i, "").replace(/^reminder-/i, "");
	return `reminder-${numeric} - ${surfaceOn} - ${slug}.md`;
}

export function slugify(input: string): string {
	return input
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 60) || "reminder";
}

/* ------------------------------------------------------------------ */
/* Recur parsing + advancement                                         */
/* ------------------------------------------------------------------ */

export function parseRecur(input: string | null | undefined): ReminderRecur | null {
	if (!input || input === "null") return null;
	const s = String(input).trim().toLowerCase();
	if (s === "yearly" || s === "monthly" || s === "weekly") return s;
	const m = s.match(/^every[-_]?(\d+)[-_]?days?$/);
	if (m?.[1]) {
		const n = Number(m[1]);
		if (Number.isFinite(n) && n > 0) return { everyNDays: n };
	}
	return null;
}

export function serializeRecur(recur: ReminderRecur | null | undefined): string | null {
	if (!recur) return null;
	if (typeof recur === "string") return recur;
	return `every-${recur.everyNDays}-days`;
}

/**
 * Advance an ISO date (YYYY-MM-DD) by the recur rule. Calendar-aware: yearly
 * preserves month/day (Feb 29 -> Feb 28 on non-leap years), monthly preserves
 * day-of-month (clamped to last day of target month), weekly = +7d, every-N = +Nd.
 */
export function advanceDate(isoDate: string, recur: ReminderRecur): string {
	const [yStr, mStr, dStr] = isoDate.split("-");
	const y = Number(yStr);
	const m = Number(mStr);
	const d = Number(dStr);
	if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
		throw new Error(`Invalid ISO date: ${isoDate}`);
	}

	if (recur === "yearly") {
		const target = new Date(Date.UTC(y + 1, m - 1, d));
		// If overflow (e.g. Feb 29 -> Mar 1), clamp back to last day of target month.
		if (target.getUTCMonth() !== m - 1) {
			target.setUTCDate(0);
		}
		return formatISODate(target);
	}

	if (recur === "monthly") {
		const targetMonth = m; // m is 1-based current; m as 0-based index = m-1, +1 month = m
		const targetYear = targetMonth >= 12 ? y + 1 : y;
		const targetMonthIndex = targetMonth >= 12 ? 0 : targetMonth;
		const target = new Date(Date.UTC(targetYear, targetMonthIndex, d));
		if (target.getUTCMonth() !== targetMonthIndex) {
			target.setUTCDate(0); // fall back to last day of target month
		}
		return formatISODate(target);
	}

	if (recur === "weekly") {
		const target = new Date(Date.UTC(y, m - 1, d + 7));
		return formatISODate(target);
	}

	// every-N-days
	const target = new Date(Date.UTC(y, m - 1, d + recur.everyNDays));
	return formatISODate(target);
}

function formatISODate(d: Date): string {
	const y = d.getUTCFullYear();
	const m = String(d.getUTCMonth() + 1).padStart(2, "0");
	const day = String(d.getUTCDate()).padStart(2, "0");
	return `${y}-${m}-${day}`;
}

export function todayISO(): string {
	const now = new Date();
	const y = now.getFullYear();
	const m = String(now.getMonth() + 1).padStart(2, "0");
	const d = String(now.getDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

/* ------------------------------------------------------------------ */
/* Parse / serialize                                                   */
/* ------------------------------------------------------------------ */

export function parseReminderContent(content: string, filePath: string): Reminder | null {
	let parsed: matter.GrayMatterFile<string>;
	try {
		parsed = matter(content);
	} catch {
		return null;
	}
	const fm = parsed.data as Record<string, unknown>;
	const id = String(fm.id ?? "").trim();
	if (!id || !/^REMINDER-/i.test(id)) return null;

	const body = parsed.content;
	const title = extractTitle(body);

	const surfaceOnRaw = fm.surface_on;
	let surfaceOn = "";
	if (surfaceOnRaw instanceof Date) {
		surfaceOn = formatISODate(surfaceOnRaw);
	} else if (typeof surfaceOnRaw === "string") {
		surfaceOn = surfaceOnRaw.trim().slice(0, 10);
	}

	const surfaceToRaw = String(fm.surface_to ?? "brief").trim().toLowerCase();
	const surfaceTo: ReminderSurfaceTo = surfaceToRaw === "inbox-outbox" ? "inbox-outbox" : "brief";

	const status = (String(fm.status ?? "pending").trim().toLowerCase() as ReminderStatus) || "pending";

	let firedAt: string | null = null;
	if (fm.fired_at instanceof Date) firedAt = fm.fired_at.toISOString();
	else if (typeof fm.fired_at === "string" && fm.fired_at.trim() && fm.fired_at !== "null") firedAt = fm.fired_at;

	let recurUntil: string | null = null;
	if (fm.recur_until instanceof Date) recurUntil = formatISODate(fm.recur_until);
	else if (typeof fm.recur_until === "string" && fm.recur_until.trim() && fm.recur_until !== "null") {
		recurUntil = fm.recur_until.trim().slice(0, 10);
	}

	const recur = parseRecur(typeof fm.recur === "string" ? fm.recur : fm.recur == null ? null : String(fm.recur));

	const promotedToTask =
		fm.promoted_to_task && fm.promoted_to_task !== "null" ? String(fm.promoted_to_task) : null;

	let created: string | undefined;
	if (fm.created instanceof Date) created = fm.created.toISOString();
	else if (typeof fm.created === "string") created = fm.created;

	const createdBy = fm.created_by === "agent" ? "agent" : fm.created_by === "user" ? "user" : undefined;
	const createdByDetail = typeof fm.created_by_detail === "string" ? fm.created_by_detail : undefined;

	return {
		id: id.toUpperCase(),
		title,
		surfaceOn,
		surfaceTo,
		status,
		created,
		createdBy,
		createdByDetail,
		firedAt,
		promotedToTask,
		recur,
		recurUntil,
		body,
		filePath,
		frontmatter: fm,
	};
}

function extractTitle(body: string): string {
	const lines = body.split("\n");
	for (const line of lines) {
		const m = line.match(/^#\s+(.+?)\s*$/);
		if (m?.[1]) return m[1].trim();
		if (line.trim()) break;
	}
	return "(untitled reminder)";
}

export function serializeReminder(r: Reminder): string {
	const lines = ["---"];
	lines.push(`id: ${r.id}`);
	lines.push(`surface_on: ${r.surfaceOn}`);
	lines.push(`surface_to: ${r.surfaceTo}`);
	lines.push(`status: ${r.status}`);
	if (r.created) lines.push(`created: ${r.created}`);
	if (r.createdBy) lines.push(`created_by: ${r.createdBy}`);
	if (r.createdByDetail) lines.push(`created_by_detail: ${r.createdByDetail}`);
	lines.push(`fired_at: ${r.firedAt ?? "null"}`);
	lines.push(`promoted_to_task: ${r.promotedToTask ?? "null"}`);
	lines.push(`recur: ${serializeRecur(r.recur ?? null) ?? "null"}`);
	lines.push(`recur_until: ${r.recurUntil ?? "null"}`);
	lines.push("---");
	lines.push("");
	const body = r.body.startsWith("\n") ? r.body.slice(1) : r.body;
	return `${lines.join("\n")}${body}${body.endsWith("\n") ? "" : "\n"}`;
}

/* ------------------------------------------------------------------ */
/* Listing + IO                                                        */
/* ------------------------------------------------------------------ */

async function dirExists(p: string): Promise<boolean> {
	try {
		const s = await stat(p);
		return s.isDirectory();
	} catch {
		return false;
	}
}

export async function listReminders(
	projectRoot: string,
	backlogDir = "_tasks",
	options: { includeArchived?: boolean } = {},
): Promise<Reminder[]> {
	const dir = remindersDir(projectRoot, backlogDir);
	const result: Reminder[] = [];

	if (await dirExists(dir)) {
		const files = await readdir(dir);
		for (const f of files) {
			if (!f.endsWith(".md")) continue;
			if (f.startsWith(".")) continue;
			const full = join(dir, f);
			const s = await stat(full).catch(() => null);
			if (!s || !s.isFile()) continue;
			const content = await readFile(full, "utf8");
			const r = parseReminderContent(content, full);
			if (r) result.push(r);
		}
	}

	if (options.includeArchived) {
		const archDir = archivedRemindersDir(projectRoot, backlogDir);
		if (await dirExists(archDir)) {
			const files = await readdir(archDir);
			for (const f of files) {
				if (!f.endsWith(".md")) continue;
				const full = join(archDir, f);
				const content = await readFile(full, "utf8");
				const r = parseReminderContent(content, full);
				if (r) result.push(r);
			}
		}
	}

	result.sort((a, b) => a.surfaceOn.localeCompare(b.surfaceOn));
	return result;
}

export async function nextReminderId(projectRoot: string, backlogDir = "_tasks"): Promise<string> {
	const all = await listReminders(projectRoot, backlogDir, { includeArchived: true });
	let maxN = 0;
	for (const r of all) {
		const m = r.id.match(/^REMINDER-(\d+)$/i);
		if (m?.[1]) {
			const n = Number(m[1]);
			if (Number.isFinite(n) && n > maxN) maxN = n;
		}
	}
	return `${REMINDER_PREFIX}-${maxN + 1}`;
}

export async function createReminder(
	projectRoot: string,
	input: ReminderCreateInput,
	backlogDir = "_tasks",
): Promise<Reminder> {
	const id = await nextReminderId(projectRoot, backlogDir);
	const slug = slugify(input.title);
	const dir = remindersDir(projectRoot, backlogDir);
	await mkdir(dir, { recursive: true });
	const filename = buildReminderFilename(id, input.surfaceOn, slug);
	const filePath = join(dir, filename);

	const created = new Date().toISOString();
	const bodyParts: string[] = [];
	bodyParts.push(`# ${input.title}`);
	bodyParts.push("");
	if (input.body && input.body.trim()) {
		bodyParts.push(input.body.trim());
		bodyParts.push("");
	}
	if (input.then && input.then.trim()) {
		bodyParts.push("## then");
		bodyParts.push("");
		bodyParts.push(input.then.trim());
		bodyParts.push("");
	}

	const reminder: Reminder = {
		id,
		title: input.title,
		surfaceOn: input.surfaceOn,
		surfaceTo: input.surfaceTo ?? "brief",
		status: "pending",
		created,
		createdBy: input.createdBy,
		createdByDetail: input.createdByDetail,
		firedAt: null,
		promotedToTask: null,
		recur: input.recur ?? null,
		recurUntil: input.recurUntil ?? null,
		body: bodyParts.join("\n"),
		filePath,
		frontmatter: {},
	};

	if (reminder.createdBy === "agent" && !reminder.createdByDetail) {
		throw new Error("created_by: agent requires --created-by-detail");
	}

	await writeFile(filePath, serializeReminder(reminder), "utf8");
	return reminder;
}

export async function loadReminder(
	projectRoot: string,
	id: string,
	backlogDir = "_tasks",
): Promise<Reminder | null> {
	const all = await listReminders(projectRoot, backlogDir, { includeArchived: true });
	const norm = id.toUpperCase().startsWith("REMINDER-") ? id.toUpperCase() : `REMINDER-${id}`;
	return all.find((r) => r.id === norm) ?? null;
}

export async function saveReminder(reminder: Reminder): Promise<void> {
	await writeFile(reminder.filePath, serializeReminder(reminder), "utf8");
}

export async function moveToArchived(reminder: Reminder, backlogDir = "_tasks"): Promise<string> {
	// projectRoot is two levels up from filePath: <root>/<backlogDir>/reminders/<file>
	const projectRoot = dirname(dirname(dirname(reminder.filePath)));
	const archDir = archivedRemindersDir(projectRoot, backlogDir);
	await mkdir(archDir, { recursive: true });
	const dest = join(archDir, basename(reminder.filePath));
	await rename(reminder.filePath, dest);
	return dest;
}

function basename(p: string): string {
	return p.split(/[\\/]/).pop() ?? p;
}

/* ------------------------------------------------------------------ */
/* Surfacing                                                           */
/* ------------------------------------------------------------------ */

export function isDueToSurface(r: Reminder, today: string): boolean {
	return r.status === "pending" && r.surfaceOn <= today;
}

export interface SurfaceClassification {
	overdueDays: number; // 0 = due today, >0 = overdue by N days
	tag: string | null; // "[OVERDUE since YYYY-MM-DD]" or null
}

export function classifySurface(r: Reminder, today: string): SurfaceClassification {
	if (r.surfaceOn >= today) {
		return { overdueDays: 0, tag: null };
	}
	const overdueDays = daysBetween(r.surfaceOn, today);
	return { overdueDays, tag: `[OVERDUE since ${r.surfaceOn}]` };
}

function daysBetween(fromISO: string, toISO: string): number {
	const a = parseISOToUTCMs(fromISO);
	const b = parseISOToUTCMs(toISO);
	return Math.round((b - a) / 86400000);
}

function parseISOToUTCMs(iso: string): number {
	const [y, m, d] = iso.split("-").map(Number);
	return Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1);
}

/**
 * Mark a pending reminder as surfaced. Idempotent — if already surfaced,
 * leaves fired_at intact. If `surface_to` is `inbox-outbox`, also writes the
 * Inbox:Outbox copy (idempotent).
 */
export async function markSurfaced(
	r: Reminder,
	now = new Date().toISOString(),
	inboxOutboxRoot?: string,
): Promise<Reminder> {
	let dirty = false;
	if (r.status === "pending") {
		r.status = "surfaced";
		dirty = true;
	}
	if (!r.firedAt) {
		r.firedAt = now;
		dirty = true;
	}
	if (dirty) await saveReminder(r);

	if (r.surfaceTo === "inbox-outbox" && inboxOutboxRoot) {
		await materializeInboxOutbox(r, inboxOutboxRoot);
	}

	return r;
}

/* ------------------------------------------------------------------ */
/* Inbox:Outbox materialization                                        */
/* ------------------------------------------------------------------ */

export function inboxOutboxFilename(r: Reminder): string {
	return `${r.surfaceOn}-reminder-${slugify(r.title)}.md`;
}

export async function materializeInboxOutbox(r: Reminder, inboxOutboxRoot: string): Promise<string> {
	await mkdir(inboxOutboxRoot, { recursive: true });
	const dest = join(inboxOutboxRoot, inboxOutboxFilename(r));
	try {
		await stat(dest);
		return dest; // already materialized; idempotent.
	} catch {
		// not present; write it.
	}
	const body = r.body.endsWith("\n") ? r.body : `${r.body}\n`;
	const footer = `\n---\nSource: ${r.filePath}\n`;
	await writeFile(dest, body + footer, "utf8");
	return dest;
}

/* ------------------------------------------------------------------ */
/* Lifecycle: dismiss / promote                                        */
/* ------------------------------------------------------------------ */

function appendLogLine(body: string, line: string): string {
	const trimmed = body.replace(/\s+$/, "");
	if (/(^|\n)## Log\b/.test(trimmed)) {
		return `${trimmed}\n${line}\n`;
	}
	return `${trimmed}\n\n## Log\n${line}\n`;
}

export interface DismissResult {
	reminder: Reminder;
	archivedTo?: string; // set if file moved to _archived
	advancedTo?: string; // set if recurring advanced
}

export async function dismissReminder(
	r: Reminder,
	options: { today?: string; backlogDir?: string; note?: string } = {},
): Promise<DismissResult> {
	const today = options.today ?? todayISO();
	const backlogDir = options.backlogDir ?? "_tasks";

	if (r.recur && shouldAdvance(r, today)) {
		const next = advanceDate(r.surfaceOn, r.recur);
		const logLine = `- ${today}: dismissed (was ${r.surfaceOn}); next: ${next}${
			options.note ? ` — ${options.note}` : ""
		}`;
		r.body = appendLogLine(r.body, logLine);
		r.surfaceOn = next;
		r.status = "pending";
		r.firedAt = null;
		await saveReminder(r);
		return { reminder: r, advancedTo: next };
	}

	r.status = "dismissed";
	if (r.recur && !shouldAdvance(r, today)) {
		const logLine = `- ${today}: dismissed (recurrence ended past recur_until=${r.recurUntil})`;
		r.body = appendLogLine(r.body, logLine);
	}
	await saveReminder(r);
	const archivedTo = await moveToArchived(r, backlogDir);
	return { reminder: r, archivedTo };
}

function shouldAdvance(r: Reminder, today: string): boolean {
	if (!r.recur) return false;
	const next = advanceDate(r.surfaceOn, r.recur);
	if (r.recurUntil && next > r.recurUntil) return false;
	void today;
	return true;
}

export interface PromoteResult {
	reminder: Reminder;
	archivedTo?: string;
	advancedTo?: string;
	taskBody: string; // Caller is responsible for actually creating the task; we just produce body.
	taskTitle: string;
}

export function extractThenBlock(body: string): string | null {
	const m = body.match(/(^|\n)##\s+then\s*\n([\s\S]*?)(?=\n##\s|\n*$)/i);
	if (!m?.[2]) return null;
	const text = m[2].trim();
	return text.length > 0 ? text : null;
}

export async function promoteReminder(
	r: Reminder,
	taskId: string,
	options: { today?: string; backlogDir?: string; note?: string } = {},
): Promise<PromoteResult> {
	const today = options.today ?? todayISO();
	const backlogDir = options.backlogDir ?? "_tasks";
	const thenBlock = extractThenBlock(r.body);
	const taskBody = thenBlock ?? r.body.replace(/^#\s+.+\n+/, "").trim();
	const taskTitle = r.title;

	if (r.recur && shouldAdvance(r, today)) {
		const next = advanceDate(r.surfaceOn, r.recur);
		const logLine = `- ${today}: promoted to ${taskId} (was ${r.surfaceOn}); next: ${next}${
			options.note ? ` — ${options.note}` : ""
		}`;
		r.body = appendLogLine(r.body, logLine);
		r.surfaceOn = next;
		r.status = "pending";
		r.firedAt = null;
		await saveReminder(r);
		return { reminder: r, advancedTo: next, taskBody, taskTitle };
	}

	r.status = "promoted";
	r.promotedToTask = taskId;
	if (r.recur && !shouldAdvance(r, today)) {
		const logLine = `- ${today}: promoted to ${taskId} (recurrence ended past recur_until=${r.recurUntil})`;
		r.body = appendLogLine(r.body, logLine);
	}
	await saveReminder(r);
	const archivedTo = await moveToArchived(r, backlogDir);
	return { reminder: r, archivedTo, taskBody, taskTitle };
}
