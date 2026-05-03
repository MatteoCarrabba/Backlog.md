/**
 * Normalizes the legacy array form of assignee to a single string.
 * The schema now uses `assignee?: string`; this helper exists for
 * backward compatibility with callers that may receive raw frontmatter
 * data still shaped as an array (e.g. older files on disk).
 */
export function normalizeAssignee(task: { assignee?: string | string[] }): void {
	if (Array.isArray(task.assignee)) {
		task.assignee = task.assignee.length > 0 ? String(task.assignee[0]) : undefined;
	}
}
