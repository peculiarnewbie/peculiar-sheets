import { exports } from "cloudflare:workers";
import {
	type CurrentSnapshot,
	decodeSnapshot,
	encodeSnapshot,
	type Op,
	type SheetId,
	type StoredSnapshot,
	Workbook,
} from "@peculiarnewbie/sheet-core";
import { Result, type Result as ResultType } from "better-result";
import { loadEngine } from "./engine";
import { type ApiError, forbidden, notFound } from "./errors";
import { binary, type Reply } from "./http";
import type { User } from "./store";

// Versions are put together here rather than in the Room, so that looking at a
// large one doesn't take memory from the people who are editing.

/** For what only people who may edit can do. History counts: it shows what was deleted, too. */
export async function authorizeEditor(
	request: Request,
	id: string,
): Promise<ResultType<{ user: User | undefined }, ApiError>> {
	const directory = exports.Directory.getByName("main");
	const user = await directory.user(request.headers.get("cookie"));
	const access = await directory.access(id, user?.id);
	if (!access) return Result.err(notFound());
	return access.role === "viewer" ? Result.err(forbidden()) : Result.ok({ user });
}

export async function listVersions(request: Request, id: string): Promise<Reply> {
	const allowed = await authorizeEditor(request, id);
	if (allowed.isErr()) return allowed;
	const before = Number(new URL(request.url).searchParams.get("before") ?? Number.NaN);
	const page = await exports.Room.getByName(id).versions(
		Number.isInteger(before) ? before : undefined,
	);
	const ids = [...new Set(page.versions.flatMap(({ people }) => people))];
	const names = await exports.Directory.getByName("main").names(ids.filter((id) => id !== null));
	const nameOf = (person: string | null) => (person && names[person]) || "Guest";
	return Result.ok({
		...page,
		versions: page.versions.map((version) => ({
			...version,
			people: [...new Set(version.people.map(nameOf))],
		})),
	});
}

export async function readVersion(
	request: Request,
	env: Env,
	id: string,
	revision: number,
): Promise<Reply> {
	const allowed = await authorizeEditor(request, id);
	if (allowed.isErr()) return allowed;
	const version = await buildVersion(env, id, revision);
	return version ? Result.ok(binary(encodeSnapshot(version.snapshot))) : Result.err(notFound());
}

export async function restoreVersion(
	request: Request,
	env: Env,
	id: string,
	revision: number,
): Promise<Reply> {
	const allowed = await authorizeEditor(request, id);
	if (allowed.isErr()) return allowed;
	const version = await buildVersion(env, id, revision);
	if (!version) return Result.err(notFound());
	const { snapshot, sheets } = version;
	await exports.Room.getByName(id).restore(snapshot, sheets, allowed.value.user?.id);
	return Result.ok({ ok: true });
}

async function buildVersion(
	env: Env,
	id: string,
	revision: number,
): Promise<{ snapshot: CurrentSnapshot & StoredSnapshot; sheets: SheetId[] } | undefined> {
	const room = exports.Room.getByName(id);
	// A checkpoint can replace the snapshot between the two steps, so look again.
	for (let attempt = 0; attempt < 3; attempt++) {
		const plan = await room.version(revision);
		if (!plan) return undefined;
		const stored = await env.SNAPSHOTS.get(plan.key);
		if (!stored) continue;
		await loadEngine();
		const start = decodeSnapshot(await stored.arrayBuffer());
		const workbook = Workbook.load(start, { evaluate: false });
		try {
			for (const { ops } of plan.commits) workbook.apply(ops as Op[]); // whose tuples get lost in the RPC types
			return {
				snapshot: { ...workbook.snapshot(), revision },
				sheets: workbook.sheets().map((sheet) => sheet.id),
			};
		} finally {
			workbook.dispose();
		}
	}
	throw new Error(`Document ${id} has no snapshot for revision ${revision}`);
}
