/** A point in the past that people can look at and go back to. */
export interface Version {
	revision: number;
	/** When its first and last edits were made. Absent for the document as it was created. */
	from?: number;
	to?: number;
	/** Who made them; null stands for people without an account. */
	people: (string | null)[];
	/** The earlier version that this one brought back. */
	restored?: { revision: number; at?: number };
}
export interface VersionPage {
	versions: Version[];
	/** Pass as `before` to get older ones. */
	next?: number;
}

export interface CommitInfo {
	revision: number;
	userId: string | null;
	at: number;
	restored: number | null;
	restoredAt: number | null;
}

const MAX_PAUSE = 10 * 60_000;
const MAX_LENGTH = 60 * 60_000;

/** Put edits that belong together into one version. `commits` come newest first. */
export function groupVersions(commits: Iterable<CommitInfo>, limit: number): VersionPage {
	const versions: Version[] = [];
	let open: { from: number; to: number } | undefined;
	for (const { revision, userId, at, restored, restoredAt } of commits) {
		const last = versions.at(-1);
		const follows = open && open.from - at <= MAX_PAUSE && open.to - at <= MAX_LENGTH;
		if (last && open && follows && restored === null) {
			open.from = at;
			last.from = at;
			if (!last.people.includes(userId)) last.people.push(userId);
			continue;
		}
		if (versions.length === limit) return { versions, next: revision + 1 };
		versions.push({
			revision,
			from: at,
			to: at,
			people: [userId],
			...(restored === null
				? {}
				: { restored: { revision: restored, ...(restoredAt === null ? {} : { at: restoredAt }) } }),
		});
		open = restored === null ? { from: at, to: at } : undefined;
	}
	return { versions };
}
