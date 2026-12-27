import { exports } from "cloudflare:workers";
import engine from "@peculiarnewbie/ironcalc-wasm/wasm_bg.wasm";
import { type Commit, decodeSnapshot } from "@peculiarnewbie/sheet-core";
import type { Source } from "@peculiarnewbie/sheet-script";
import { Result } from "better-result";
import host from "../dist/script-worker.txt";
import { ApiError, badRequest, notFound } from "./errors";
import { authorizeEditor } from "./history";
import { body, field, type Reply } from "./http";
import type ScriptWorker from "./script-worker";
import type { Report } from "./script-worker";

// A script never runs in the document's Room, where everybody's edits go through. It gets a
// copy of the document in a Dynamic Worker, and only its finished edit goes to the Room.

const MAX_CODE = 500_000;
const MAX_CPU_MS = 30_000;
const MAX_RUN_MS = 60_000;

async function hash(text: string): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** `scripts` of a document, or `scripts/:script`. */
export async function savedScripts(
	request: Request,
	id: string,
	script: string | undefined,
): Promise<Reply> {
	const allowed = await authorizeEditor(request, id);
	if (allowed.isErr()) return allowed;
	const room = exports.Room.getByName(id);
	const answer = (found: unknown): Reply => (found ? Result.ok(found) : Result.err(notFound()));
	if (!script) return answer(request.method === "GET" && (await room.scripts()));
	switch (request.method) {
		case "GET":
			return answer(await room.script(script));
		case "DELETE":
			return answer(await room.removeScript(script));
		case "PUT":
			return saveScript(request, id, script, allowed.value.user?.id);
		default:
			return Result.err(notFound());
	}
}

async function saveScript(
	request: Request,
	id: string,
	script: string,
	userId: string | undefined,
): Promise<Reply> {
	const input = await body(request);
	const code = input.andThen((held) => field(held, "code"));
	const name = input.andThen((held) => field(held, "name"));
	if (input.isErr() || code.isErr() || name.isErr() || !/^[\w-]{1,64}$/.test(script)) {
		return Result.err(badRequest("Expected a script with a name."));
	}
	const { version } = input.value;
	if (typeof version !== "number" || !Number.isInteger(version) || version < 0) {
		return Result.err(badRequest("Expected the version that this was made from."));
	}
	if (code.value.length > MAX_CODE) return Result.err(tooLong());
	const saved = await exports.Room.getByName(id).saveScript(
		script,
		{ name: name.value.trim().slice(0, 100) || "Untitled script", code: code.value, version },
		userId,
	);
	if (!("refused" in saved)) return Result.ok(saved);
	return Result.err(
		saved.refused === "changed"
			? new ApiError({ status: 409, message: "Somebody else changed this script." })
			: badRequest("This spreadsheet can't hold more scripts."),
	);
}

const tooLong = () => badRequest("This script is too long.");

/** Runs `code`, the body of a function that gets `book`, and makes its edit unless `dryRun`. */
export async function runScript(request: Request, env: Env, id: string): Promise<Reply> {
	const allowed = await authorizeEditor(request, id);
	if (allowed.isErr()) return allowed;
	const input = await body(request);
	const code = input.andThen((held) => field(held, "code"));
	if (input.isErr() || code.isErr()) return Result.err(badRequest("Expected a script."));
	if (code.value.length > MAX_CODE) return Result.err(tooLong());

	const { timeZone } = input.value;
	const source = {
		...(await latest(env, id)),
		...(typeof timeZone === "string" ? { timeZone } : {}),
	};
	// The same script on the same document can use a Worker that is still warm.
	const name = await hash(`${id}\n${host}\n${code.value}`);
	const worker = env.SCRIPTS.get(name, () => ({
		compatibilityDate: "2026-12-15",
		compatibilityFlags: ["nodejs_als"],
		mainModule: "worker.js",
		modules: {
			"worker.js": host,
			"engine.wasm": { wasm: engine },
			// On one line with the code, so that line numbers are those of the script.
			"script.js": `export default async (book) => {${code.value}\n}`,
		},
		env: {},
		globalOutbound: null,
	}));
	const entrypoint = worker.getEntrypoint<ScriptWorker>(undefined, {
		limits: { cpuMs: MAX_CPU_MS, subRequests: 0 },
	});
	const report = await finish(entrypoint.run(source) as Promise<Report>);
	const { ops, base, ...told } = report;
	if (input.value.dryRun === true || told.error !== undefined || ops.length === 0) {
		return Result.ok(told);
	}
	const edited = await exports.Room.getByName(id).edit(
		{ id: crypto.randomUUID(), base, ops },
		allowed.value.user,
	);
	return Result.ok({ ...told, ...edited });
}

/** The document as it is now, for the copy. */
async function latest(env: Env, id: string): Promise<Source> {
	const room = exports.Room.getByName(id);
	// A checkpoint can replace the snapshot between the two steps, so look again.
	for (let attempt = 0; attempt < 3; attempt++) {
		const { key, commits } = await room.latest();
		const stored = await env.SNAPSHOTS.get(key);
		if (!stored) continue;
		const snapshot = decodeSnapshot(await stored.arrayBuffer());
		return { snapshot, commits: commits as Commit[] }; // whose tuples get lost in the RPC types
	}
	throw new Error(`Document ${id} has no snapshot`);
}

/** The report, or why there is none: too much time or memory, or a script that doesn't parse. */
async function finish(running: Promise<Report>): Promise<Report> {
	const failed = (error: string): Report => ({
		ops: [],
		base: 0,
		changes: { count: 0, cells: [] },
		logs: [],
		error,
	});
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<Report>((resolve) => {
		timer = setTimeout(() => resolve(failed("The script took too long.")), MAX_RUN_MS);
	});
	const ended = await Result.tryPromise(() => Promise.race([running, late]));
	clearTimeout(timer);
	return ended.isOk() ? ended.value : failed(String(ended.error.cause ?? ended.error));
}
