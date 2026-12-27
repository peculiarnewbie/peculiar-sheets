import { exports } from "cloudflare:workers";
import { OPENING_HEADER, type Opening, type WorkbookSnapshot } from "@peculiarnewbie/sheet-core";
import { Result } from "better-result";
import { ApiError, badRequest, notFound, unauthorized } from "./errors";
import { listVersions, readVersion, restoreVersion } from "./history";
import { binary, isSameOrigin, json, type Reply, respond, titleFrom } from "./http";
import { runScript, savedScripts } from "./scripts";

export { Directory } from "./directory";
export { Room } from "./room";

const MAX_UPLOAD = 25 * 1024 * 1024;

/**
 * Everything under /api, and paths without a file; files are served without this code.
 * Accounts and sharing go to the Directory, contents to the document's Room.
 */
export default {
	fetch(request, env): Promise<Response> {
		const isLive = request.headers.get("upgrade") === "websocket";
		if ((request.method !== "GET" || isLive) && !isSameOrigin(request)) {
			return Promise.resolve(json({ error: "Cross-site request refused." }, { status: 403 }));
		}
		const [, area, resource, id, action, item, verb] = new URL(request.url).pathname.split("/");
		if (area !== "api") return page(request, env, area === "assets");
		const { method } = request;
		if (resource === "documents" && !id && method === "POST") {
			return respond(() => createDocument(request));
		}
		if (resource === "documents" && id && action === "copy" && method === "POST") {
			return respond(() => copyDocument(request, id));
		}
		if (resource === "documents" && id && action === "snapshot" && method === "GET") {
			return respond(() => readSnapshot(request, env, id));
		}
		if (resource === "documents" && id && action === "live" && method === "GET") {
			return respond(() => connect(request, id));
		}
		if (resource === "documents" && id && action === "run" && method === "POST") {
			return respond(() => runScript(request, env, id));
		}
		if (resource === "documents" && id && action === "scripts") {
			return respond(() => savedScripts(request, id, item));
		}
		if (resource === "documents" && id && action === "versions") {
			if (!item && method === "GET") return respond(() => listVersions(request, id));
			const revision = Number(item);
			if (!verb && method === "GET") return respond(() => readVersion(request, env, id, revision));
			if (verb === "restore" && method === "POST") {
				return respond(() => restoreVersion(request, env, id, revision));
			}
		}
		return exports.Directory.getByName("main").fetch(request);
	},
} satisfies ExportedHandler<Env>;

/**
 * The app itself, which knows its own addresses. A missing script must not get it: while an
 * update spreads, browsers would keep the page in place of the script for a year.
 */
function page(request: Request, env: Env, isAsset: boolean): Promise<Response> {
	if (!isAsset) return env.ASSETS.fetch(new Request(new URL("/", request.url), request));
	const headers = { "cache-control": "no-store" };
	return Promise.resolve(new Response("Not found", { status: 404, headers }));
}

/** An empty body makes an empty document; otherwise it holds engine bytes, from an import. */
async function createDocument(request: Request): Promise<Reply> {
	const directory = exports.Directory.getByName("main");
	const user = await directory.user(request.headers.get("cookie"));
	if (!user) return Result.err(unauthorized());
	const tooLarge = new ApiError({ status: 413, message: "This file is too large." });
	if (Number(request.headers.get("content-length") ?? 0) > MAX_UPLOAD) return Result.err(tooLarge);
	const bytes = new Uint8Array(await request.arrayBuffer());
	if (bytes.length > MAX_UPLOAD) return Result.err(tooLarge);
	const title = titleFrom(new URL(request.url).searchParams.get("title"));
	return store(title, user.id, bytes.length > 0 ? bytes : undefined);
}

async function store(
	title: string,
	ownerId: string,
	contents?: Uint8Array | WorkbookSnapshot,
	id: string = crypto.randomUUID(),
): Promise<Reply> {
	if (!(await exports.Room.getByName(id).create(id, contents))) {
		return Result.err(badRequest("This spreadsheet is damaged or too large to edit here."));
	}
	await exports.Directory.getByName("main").addDocument(id, title, ownerId);
	return Result.ok({ id });
}

async function copyDocument(request: Request, id: string): Promise<Reply> {
	const directory = exports.Directory.getByName("main");
	const user = await directory.user(request.headers.get("cookie"));
	if (!user) return Result.err(unauthorized());
	const access = await directory.access(id, user.id);
	if (!access) return Result.err(notFound());
	const room = exports.Room.getByName(id);
	const contents = await room.contents();
	const copy = crypto.randomUUID();
	// Scripts are only for people who may edit the original.
	for (const script of access.role === "viewer" ? [] : await room.scripts()) {
		const { name, code } = (await room.script(script.id)) ?? {};
		if (name === undefined || code === undefined) continue; // Deleted just now.
		await exports.Room.getByName(copy).saveScript(
			crypto.randomUUID(),
			{ name, code, version: 0 },
			user.id,
		);
	}
	// Tuples get lost in the RPC types.
	return store(titleFrom(`Copy of ${access.title}`), user.id, contents as WorkbookSnapshot, copy);
}

async function readSnapshot(request: Request, env: Env, id: string): Promise<Reply> {
	const directory = exports.Directory.getByName("main");
	const user = await directory.user(request.headers.get("cookie"));
	const access = await directory.access(id, user?.id);
	if (!access) return Result.err(notFound());
	const room = exports.Room.getByName(id);
	// A checkpoint can replace the snapshot between the two steps, so look again.
	for (let attempt = 0; attempt < 3; attempt++) {
		const { key, isCurrent } = await room.latestSnapshot();
		const stored = await env.SNAPSHOTS.get(key);
		if (!stored) continue;
		const response = binary(stored.body);
		if (isCurrent) {
			const opening: Opening = { title: access.title, role: access.role };
			response.headers.set(OPENING_HEADER, encodeURIComponent(JSON.stringify(opening)));
		}
		return Result.ok(response);
	}
	throw new Error(`Document ${id} has no snapshot in R2`);
}

async function connect(request: Request, id: string): Promise<Reply> {
	if (request.headers.get("upgrade") !== "websocket") {
		return Result.err(new ApiError({ status: 426, message: "Expected a WebSocket." }));
	}
	const directory = exports.Directory.getByName("main");
	const user = await directory.user(request.headers.get("cookie"));
	if (!(await directory.access(id, user?.id))) return Result.err(notFound());
	const headers = new Headers(request.headers);
	headers.delete("x-user");
	if (user) headers.set("x-user", encodeURIComponent(JSON.stringify(user)));
	return Result.ok(await exports.Room.getByName(id).fetch(new Request(request, { headers })));
}
