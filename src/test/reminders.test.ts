import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Reminder,
	advanceDate,
	classifySurface,
	createReminder,
	dismissReminder,
	listReminders,
	loadReminder,
	markSurfaced,
	materializeInboxOutbox,
	parseRecur,
	promoteReminder,
} from "../core/reminder-loader.ts";
import { gatherCrossProjectData, renderPlain } from "../commands/cross-project.ts";

async function seedProject(root: string, name: string): Promise<string> {
	const dir = join(root, name);
	await mkdir(join(dir, "_tasks", "tasks"), { recursive: true });
	await mkdir(join(dir, "_tasks", "reminders"), { recursive: true });
	await writeFile(
		join(dir, "_tasks", "config.yml"),
		`project_name: "${name}"\nstatuses: ["To Do", "In Progress", "Done"]\n`,
	);
	return dir;
}

async function fileExists(p: string): Promise<boolean> {
	try {
		await stat(p);
		return true;
	} catch {
		return false;
	}
}

describe("reminder-loader: parseRecur + advanceDate", () => {
	it("parses canonical recur strings", () => {
		expect(parseRecur("yearly")).toBe("yearly");
		expect(parseRecur("monthly")).toBe("monthly");
		expect(parseRecur("weekly")).toBe("weekly");
		expect(parseRecur("every-30-days")).toEqual({ everyNDays: 30 });
		expect(parseRecur("every-7-days")).toEqual({ everyNDays: 7 });
		expect(parseRecur(null)).toBeNull();
		expect(parseRecur("nonsense")).toBeNull();
	});

	it("advances yearly by 1 year (preserving month/day)", () => {
		expect(advanceDate("2026-06-15", "yearly")).toBe("2027-06-15");
	});

	it("advances yearly Feb-29 to Feb-28 on a non-leap year", () => {
		expect(advanceDate("2024-02-29", "yearly")).toBe("2025-02-28");
	});

	it("advances yearly Feb-29 across a 4-year span back to Feb-29", () => {
		expect(advanceDate("2028-02-29", "yearly")).toBe("2029-02-28");
	});

	it("advances monthly preserving day-of-month, clamping to last day if needed", () => {
		expect(advanceDate("2026-01-31", "monthly")).toBe("2026-02-28");
		expect(advanceDate("2026-03-15", "monthly")).toBe("2026-04-15");
		expect(advanceDate("2026-12-15", "monthly")).toBe("2027-01-15");
	});

	it("advances weekly by 7 days", () => {
		expect(advanceDate("2026-05-08", "weekly")).toBe("2026-05-15");
	});

	it("advances every-N-days correctly", () => {
		expect(advanceDate("2026-05-08", { everyNDays: 30 })).toBe("2026-06-07");
	});
});

describe("reminder lifecycle: round-trip", () => {
	let root: string;
	let proj: string;

	beforeEach(async () => {
		root = join(tmpdir(), `reminder-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
		await mkdir(root, { recursive: true });
		proj = await seedProject(root, "Project");
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("create -> list (default hides pending) -> surface -> dismiss -> archived", async () => {
		const today = "2026-05-08";
		await createReminder(proj, {
			title: "Future thing",
			surfaceOn: "2026-12-01", // pending
		});
		const dueR = await createReminder(proj, {
			title: "Due thing",
			surfaceOn: today,
		});

		// Default list (today=2026-05-08 simulated at parse time): pending should be hidden
		const all = await listReminders(proj);
		expect(all.length).toBe(2);

		// Mark surfaced
		await markSurfaced(dueR);
		const reloaded = await loadReminder(proj, dueR.id);
		expect(reloaded?.status).toBe("surfaced");
		expect(reloaded?.firedAt).toBeTruthy();

		// Dismiss one-shot — file should move to _archived
		const result = await dismissReminder(reloaded as Reminder, { today });
		expect(result.archivedTo).toBeTruthy();
		expect(result.advancedTo).toBeUndefined();

		const archived = await readdir(join(proj, "_tasks", "reminders", "_archived"));
		expect(archived.length).toBe(1);
		const liveFiles = await readdir(join(proj, "_tasks", "reminders"));
		// Live dir should contain only the still-pending future reminder + _archived/.
		expect(liveFiles.filter((f) => f.endsWith(".md")).length).toBe(1);
	});

	it("promote creates a task, archives reminder (one-shot), preserves promoted_from in body", async () => {
		const today = "2026-05-08";
		const r = await createReminder(proj, {
			title: "Plaid trial check",
			surfaceOn: today,
			then: "Upgrade Plaid trial to production OR move off Plaid.",
		});
		await markSurfaced(r);

		const result = await promoteReminder(r, "TASK-999", { today });
		expect(result.archivedTo).toBeTruthy();
		expect(result.taskBody).toContain("Upgrade Plaid trial to production");

		const archivedDir = join(proj, "_tasks", "reminders", "_archived");
		const archivedFiles = await readdir(archivedDir);
		expect(archivedFiles.length).toBe(1);

		const reloaded = await loadReminder(proj, r.id);
		expect(reloaded?.status).toBe("promoted");
		expect(reloaded?.promotedToTask).toBe("TASK-999");
	});
});

describe("reminder recurring lifecycle", () => {
	let root: string;
	let proj: string;

	beforeEach(async () => {
		root = join(tmpdir(), `reminder-rec-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
		await mkdir(root, { recursive: true });
		proj = await seedProject(root, "Project");
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("dismissing a recurring reminder advances surface_on, flips to pending, appends Log line", async () => {
		const today = "2026-06-01";
		const r = await createReminder(proj, {
			title: "Monthly: review Bilt statement",
			surfaceOn: today,
			recur: "monthly",
		});
		await markSurfaced(r);

		const result = await dismissReminder(r, { today });
		expect(result.advancedTo).toBe("2026-07-01");
		expect(result.archivedTo).toBeUndefined();

		const reloaded = await loadReminder(proj, r.id);
		expect(reloaded?.status).toBe("pending");
		expect(reloaded?.firedAt).toBeNull();
		expect(reloaded?.surfaceOn).toBe("2026-07-01");
		expect(reloaded?.body).toContain("## Log");
		expect(reloaded?.body).toContain("dismissed");
	});

	it("recur_until stops advancement: dismiss past recur_until archives instead", async () => {
		const today = "2026-12-01";
		const r = await createReminder(proj, {
			title: "Annual",
			surfaceOn: "2026-12-01",
			recur: "yearly",
			recurUntil: "2027-06-01",
		});
		await markSurfaced(r);

		// First dismiss: advance to 2027-12-01 — past recur_until=2027-06-01, so archived.
		const result = await dismissReminder(r, { today });
		expect(result.archivedTo).toBeTruthy();
		expect(result.advancedTo).toBeUndefined();

		const archived = await readdir(join(proj, "_tasks", "reminders", "_archived"));
		expect(archived.length).toBe(1);
	});

	it("promoting a recurring reminder advances and stays in place", async () => {
		const today = "2026-06-01";
		const r = await createReminder(proj, {
			title: "Annual",
			surfaceOn: today,
			recur: "yearly",
			then: "Do the annual review.",
		});
		await markSurfaced(r);

		const result = await promoteReminder(r, "TASK-77", { today });
		expect(result.advancedTo).toBe("2027-06-01");
		expect(result.archivedTo).toBeUndefined();

		const reloaded = await loadReminder(proj, r.id);
		expect(reloaded?.status).toBe("pending");
		expect(reloaded?.surfaceOn).toBe("2027-06-01");
		expect(reloaded?.body).toContain("promoted to TASK-77");
	});
});

describe("reminder overdue tagging", () => {
	it("classifies surfacing relative to today", () => {
		const past: Reminder = {
			id: "REMINDER-1",
			title: "old",
			surfaceOn: "2026-04-01",
			surfaceTo: "brief",
			status: "surfaced",
			body: "",
			filePath: "/tmp/x.md",
			frontmatter: {},
		};
		const cls = classifySurface(past, "2026-05-08");
		expect(cls.tag).toBe("[OVERDUE since 2026-04-01]");
		expect(cls.overdueDays).toBeGreaterThan(0);

		const dueToday: Reminder = { ...past, surfaceOn: "2026-05-08" };
		expect(classifySurface(dueToday, "2026-05-08").tag).toBeNull();
	});
});

describe("Inbox:Outbox materialization", () => {
	let root: string;
	let proj: string;

	beforeEach(async () => {
		root = join(tmpdir(), `reminder-io-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
		await mkdir(root, { recursive: true });
		proj = await seedProject(root, "Project");
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("writes a copy with Source: footer, idempotent on re-call", async () => {
		const r = await createReminder(proj, {
			title: "Re-evaluate Amex",
			surfaceOn: "2026-09-01",
			surfaceTo: "inbox-outbox",
		});
		const inboxRoot = join(root, "Inbox:Outbox");
		const dest = await materializeInboxOutbox(r, inboxRoot);
		expect(await fileExists(dest)).toBe(true);
		const content = await readFile(dest, "utf8");
		expect(content).toContain("# Re-evaluate Amex");
		expect(content).toContain(`Source: ${r.filePath}`);

		// Idempotent re-call doesn't change/duplicate
		const dest2 = await materializeInboxOutbox(r, inboxRoot);
		expect(dest2).toBe(dest);
		const filesAfter = await readdir(inboxRoot);
		expect(filesAfter.filter((f) => f.endsWith(".md")).length).toBe(1);
	});

	it("after canonical reminder closes (dismiss), Inbox:Outbox copy stays", async () => {
		const today = "2026-09-01";
		const r = await createReminder(proj, {
			title: "Re-evaluate Amex",
			surfaceOn: today,
			surfaceTo: "inbox-outbox",
		});
		const inboxRoot = join(root, "Inbox:Outbox");
		await markSurfaced(r, undefined, inboxRoot);
		const inboxFiles = await readdir(inboxRoot);
		expect(inboxFiles.length).toBe(1);

		const reloaded = (await loadReminder(proj, r.id)) as Reminder;
		await dismissReminder(reloaded, { today });

		const inboxAfter = await readdir(inboxRoot);
		expect(inboxAfter.length).toBe(1);
	});
});

describe("cross-project reminder integration", () => {
	let root: string;

	beforeEach(async () => {
		root = join(tmpdir(), `xproj-rem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
		await mkdir(root, { recursive: true });
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("includes due-today + overdue reminders by default; hides pending; tags overdue", async () => {
		const proj = await seedProject(root, "Alpha");
		await createReminder(proj, { title: "Overdue thing", surfaceOn: "2026-04-15" });
		await createReminder(proj, { title: "Due today thing", surfaceOn: "2026-05-08" });
		await createReminder(proj, { title: "Future thing", surfaceOn: "2026-12-01" });

		const result = await gatherCrossProjectData({ root, today: "2026-05-08" });
		expect(result.reminders?.length).toBe(1);
		const ids = result.reminders?.[0]?.reminders.map((e) => e.reminder.title) ?? [];
		expect(ids).toContain("Overdue thing");
		expect(ids).toContain("Due today thing");
		expect(ids).not.toContain("Future thing");

		const overdueEntry = result.reminders?.[0]?.reminders.find((e) => e.reminder.title === "Overdue thing");
		expect(overdueEntry?.tag).toBe("[OVERDUE since 2026-04-15]");

		const text = renderPlain(result);
		expect(text).toContain("# Reminders");
		expect(text).toContain("[OVERDUE since 2026-04-15]");
	});

	it("--no-reminders suppresses reminder section", async () => {
		const proj = await seedProject(root, "Alpha");
		await createReminder(proj, { title: "Due", surfaceOn: "2026-05-08" });
		const result = await gatherCrossProjectData({ root, today: "2026-05-08", reminders: false });
		expect(result.reminders).toBeUndefined();
	});

	it("--include-pending-reminders surfaces future reminders too", async () => {
		const proj = await seedProject(root, "Alpha");
		await createReminder(proj, { title: "Future", surfaceOn: "2026-12-01" });
		const result = await gatherCrossProjectData({ root, today: "2026-05-08", includePendingReminders: true });
		expect(result.reminders?.[0]?.reminders[0]?.reminder.title).toBe("Future");
		expect(result.reminders?.[0]?.reminders[0]?.pending).toBe(true);
	});

	it("does not mutate reminder state — cross-project is a glance command", async () => {
		// Surfacing (pending → surfaced + fired_at + Inbox:Outbox copy) is owned by
		// `backlog reminder surface`, by dismiss/promote, or by the briefing-draft
		// skill at brief-assembly time. cross-project shows due/overdue reminders
		// with `[due today]` / `[OVERDUE since X]` tags but never writes.
		const proj = await seedProject(root, "Alpha");
		const r = await createReminder(proj, { title: "Due", surfaceOn: "2026-05-08" });
		expect(r.status).toBe("pending");
		await gatherCrossProjectData({ root, today: "2026-05-08" });
		const reloaded = await loadReminder(proj, r.id);
		expect(reloaded?.status).toBe("pending");
		expect(reloaded?.firedAt ?? null).toBeNull();
	});
});
