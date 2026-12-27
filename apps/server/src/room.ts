import { DurableObject, exports } from "cloudflare:workers";
import {
	Authority,
	CLOSE,
	type ClientMessage,
	type Commit,
	type CurrentSnapshot,
	decodeSnapshot,
	encodeSnapshot,
	errorMessage,
	HEARTBEAT,
	keepThreads,
	type Message,
	type Op,
	type Peer,
	parseOps,
	type Role,
	type Script,
	type ScriptInfo,
	type ServerMessage,
	type SheetId,
	type StoredSnapshot,
	type Submission,
	Workbook,
	type WorkbookSnapshot,
} from "@peculiarnewbie/sheet-core";
import { signComments } from "./comments";
import { loadEngine } from "./engine";
import { migrate } from "./migrate";
import { ScriptStore } from "./script-store";
import type { User } from "./store";
import { type CommitInfo, groupVersions, type VersionPage } from "./versions";

/** Kept with each socket by the runtime, so it survives hibernation. */
interface Connection {
	userId: string | undefined;
	/** Unknown until the client says hello. */
	role: Role | undefined;
	peer: Peer;
}

const CHECKPOINT_MS = 30_000;
const RETRY_MS = 60_000;
/** Commits, and their length, between the snapshots that stay: no old version is far from one. */
const KEEP_EVERY = 500;
const KEEP_LENGTH = 4_000_000;
const VERSIONS_PER_PAGE = 50;
/** SQLite rows are limited in size, so large edits are stored in pieces. */
const PART_LENGTH = 500_000;
/** Engine bytes; more could not be edited within a Durable Object's 128 MB. */
const MAX_DOCUMENT_BYTES = 10_000_000;
const COLORS = [
	"#c2410c",
	"#0f766e",
	"#7c3aed",
	"#be185d",
	"#1d4ed8",
	"#4d7c0f",
	"#b45309",
	"#0e7490",
];

const MIGRATIONS = [
	`CREATE TABLE document (
		id TEXT NOT NULL,
		snapshot_revision INTEGER NOT NULL
	) STRICT;
	CREATE TABLE commits (
		revision INTEGER PRIMARY KEY,
		id TEXT NOT NULL UNIQUE,
		user_id TEXT,
		created_at INTEGER NOT NULL
	) STRICT;
	CREATE TABLE commit_parts (
		revision INTEGER NOT NULL,
		part INTEGER NOT NULL,
		ops TEXT NOT NULL,
		PRIMARY KEY (revision, part)
	) STRICT, WITHOUT ROWID;`,
	// `restored`: the revision that this snapshot brought back.
	// `base_revision`: a copy older than this can't catch up through commits.
	`CREATE TABLE snapshots (
		revision INTEGER PRIMARY KEY,
		restored INTEGER
	) STRICT;
	INSERT INTO snapshots SELECT snapshot_revision, NULL FROM document;
	ALTER TABLE document ADD COLUMN base_revision INTEGER NOT NULL DEFAULT 0;`,
	`CREATE TABLE scripts (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		version INTEGER NOT NULL,
		edited_by TEXT,
		edited_at INTEGER NOT NULL,
		code TEXT NOT NULL
	) STRICT;`,
];

interface DocumentState {
	id: string;
	snapshotRevision: number;
	baseRevision: number;
}

const mayEdit = (role: Role | undefined) => role === "owner" || role === "editor";

const snapshotKey = (id: string, revision: number) => `documents/${id}/${revision}`;

function send(socket: WebSocket, message: ServerMessage): void {
	socket.send(JSON.stringify(message));
}

/**
 * One spreadsheet: puts everyone's edits in order. Every commit is in SQLite
 * before anyone hears of it; R2 holds a snapshot so that opening a document does
 * not replay its whole history. Nothing in memory is needed to continue, so the
 * object can hibernate while people keep the document open.
 */
export class Room extends DurableObject<Env> {
	#authority: Promise<Authority> | undefined;
	#checkpointing: Promise<void> = Promise.resolve();
	#lastCommitAt = 0;
	readonly #scripts: ScriptStore;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		migrate(ctx.storage, MIGRATIONS);
		this.#scripts = new ScriptStore(ctx.storage.sql);
		ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(HEARTBEAT.ask, HEARTBEAT.answer));
	}

	// ── Storage ────────────────────────────────────────────────────────────

	#document(): DocumentState | undefined {
		return this.ctx.storage.sql
			.exec<{ id: string; snapshotRevision: number; baseRevision: number }>(
				`SELECT id, snapshot_revision AS snapshotRevision, base_revision AS baseRevision
				FROM document`,
			)
			.toArray()[0];
	}

	#requireDocument(): DocumentState {
		const document = this.#document();
		if (!document) throw new Error("This document has no contents");
		return document;
	}

	#revision(): number {
		const { sql } = this.ctx.storage;
		const last = sql
			.exec<{ revision: number }>("SELECT revision FROM commits ORDER BY revision DESC LIMIT 1")
			.toArray()[0];
		return last?.revision ?? 0;
	}

	#commits(after: number, upTo = Number.MAX_SAFE_INTEGER): Commit[] {
		const rows = this.ctx.storage.sql.exec<{ revision: number; id: string; ops: string }>(
			`SELECT revision, id, ops FROM commits JOIN commit_parts USING (revision)
			WHERE revision > ? AND revision <= ? ORDER BY revision, part`,
			after,
			upTo,
		);
		const texts: { revision: number; id: string; text: string }[] = [];
		for (const row of rows) {
			const last = texts.at(-1);
			if (last?.revision === row.revision) last.text += row.ops;
			else texts.push({ revision: row.revision, id: row.id, text: row.ops });
		}
		return texts.map(({ text, ...commit }) => ({ ...commit, ops: JSON.parse(text) as Op[] }));
	}

	#append({ revision, id, ops }: Commit, userId: string | undefined): void {
		const { sql } = this.ctx.storage;
		const text = JSON.stringify(ops);
		this.ctx.storage.transactionSync(() => {
			sql.exec("INSERT INTO commits VALUES (?, ?, ?, ?)", revision, id, userId ?? null, Date.now());
			for (let part = 0; part * PART_LENGTH < text.length; part++) {
				const piece = text.slice(part * PART_LENGTH, (part + 1) * PART_LENGTH);
				sql.exec("INSERT INTO commit_parts VALUES (?, ?, ?)", revision, part, piece);
			}
		});
	}

	#hasCommit(id: string): boolean {
		return this.ctx.storage.sql.exec("SELECT 1 FROM commits WHERE id = ?", id).toArray().length > 0;
	}

	// ── The document in memory ─────────────────────────────────────────────

	#open(): Promise<Authority> {
		this.#authority ??= this.#load().catch((cause) => {
			this.#authority = undefined;
			throw cause;
		});
		return this.#authority;
	}

	async #load(): Promise<Authority> {
		await loadEngine();
		for (;;) {
			const { id, snapshotRevision } = this.#requireDocument();
			const stored = await this.env.SNAPSHOTS.get(snapshotKey(id, snapshotRevision));
			const buffer = await stored?.arrayBuffer();
			// Somebody may have restored an earlier version meanwhile.
			if (this.#requireDocument().snapshotRevision !== snapshotRevision) continue;
			if (!buffer) throw new Error(`Missing snapshot ${snapshotRevision} of ${id}`);
			const snapshot = decodeSnapshot(buffer);
			return new Authority(snapshot, snapshot.revision, (revision) =>
				revision < this.#requireDocument().baseRevision ? undefined : this.#commits(revision),
			);
		}
	}

	/** One at a time, so that none of them has to expect the others. */
	#withSnapshots<T>(work: () => Promise<T>): Promise<T> {
		const run = this.#checkpointing.then(work);
		this.#checkpointing = run.then(
			() => {},
			() => {},
		);
		return run;
	}

	/** Fold recent commits into a new snapshot. Safe to call at any time. */
	#checkpoint(): Promise<void> {
		return this.#withSnapshots(async () => {
			const document = this.#document();
			if (!document || this.#revision() === document.snapshotRevision) return;
			const authority = await this.#open();
			const { revision } = authority;
			const snapshot = encodeSnapshot({ ...authority.checkpoint(), revision });
			await this.env.SNAPSHOTS.put(snapshotKey(document.id, revision), snapshot);
			if (!this.#document()) {
				// Deleted in the meantime.
				await this.env.SNAPSHOTS.delete(snapshotKey(document.id, revision));
				return;
			}
			const isReplaced = this.#replaceSnapshot(document.snapshotRevision, revision);
			if (isReplaced) {
				await this.env.SNAPSHOTS.delete(snapshotKey(document.id, document.snapshotRevision));
			}
			await exports.Directory.getByName("main").touch(document.id);
		});
	}

	/** Continue from the new snapshot. True if the old one is of no more use. */
	#replaceSnapshot(old: number, revision: number): boolean {
		const { sql } = this.ctx.storage;
		return this.ctx.storage.transactionSync(() => {
			const isMilestone = this.#isMilestone(old);
			if (!isMilestone) sql.exec("DELETE FROM snapshots WHERE revision = ?", old);
			sql.exec("INSERT INTO snapshots VALUES (?, NULL)", revision);
			sql.exec("UPDATE document SET snapshot_revision = ?", revision);
			return !isMilestone;
		});
	}

	/** Whether this snapshot stays, to put later versions together from. */
	#isMilestone(revision: number): boolean {
		const { sql } = this.ctx.storage;
		const snapshot = sql
			.exec<{ restored: number | null; last: number | null }>(
				`SELECT restored, (SELECT max(revision) FROM snapshots WHERE revision < ?1) AS last
				FROM snapshots WHERE revision = ?1`,
				revision,
			)
			.one();
		// The first snapshot and restored ones hold what no commit does.
		if (snapshot.restored !== null || snapshot.last === null) return true;
		const { size } = sql
			.exec<{ size: number }>(
				"SELECT total(length(ops)) AS size FROM commit_parts WHERE revision > ? AND revision <= ?",
				snapshot.last,
				revision,
			)
			.one();
		return revision - snapshot.last >= KEEP_EVERY || size >= KEEP_LENGTH;
	}

	async #scheduleAlarm(): Promise<void> {
		if ((await this.ctx.storage.getAlarm()) === null) {
			await this.ctx.storage.setAlarm(Date.now() + CHECKPOINT_MS);
		}
	}

	override async alarm(): Promise<void> {
		try {
			await this.#checkpoint();
		} catch (cause) {
			// Nothing is lost: the commits are in SQLite and will be folded in next time.
			console.error("Checkpoint failed; trying again later", cause);
			await this.ctx.storage.setAlarm(Date.now() + RETRY_MS);
			return;
		}
		const document = this.#document();
		if (!document) return;
		if (this.#revision() > document.snapshotRevision) {
			await this.ctx.storage.setAlarm(Date.now() + CHECKPOINT_MS);
		} else if (Date.now() - this.#lastCommitAt >= CHECKPOINT_MS) {
			await this.#unload();
		}
	}

	/** Give the engine's memory back; objects can share it with others on the same machine. */
	async #unload(): Promise<void> {
		const authority = this.#authority;
		this.#authority = undefined;
		(await authority)?.dispose();
	}

	// ── For the Worker and the Directory ───────────────────────────────────

	/**
	 * Start a document: empty, from engine bytes made elsewhere, or as a copy of
	 * another Room's contents. False if the bytes are unusable.
	 */
	async create(id: string, source?: Uint8Array | WorkbookSnapshot): Promise<boolean> {
		if (this.#document()) throw new Error("This document already has contents");
		await loadEngine();
		let contents: WorkbookSnapshot;
		try {
			const bytes = source instanceof Uint8Array ? source : source?.bytes;
			if (bytes && bytes.length > MAX_DOCUMENT_BYTES) return false;
			if (source && !(source instanceof Uint8Array)) contents = source;
			else {
				const workbook = source
					? Workbook.adopt(source)
					: Workbook.create("Workbook", { evaluate: false });
				contents = workbook.snapshot();
				workbook.dispose();
			}
		} catch (cause) {
			console.warn("Refused unreadable contents:", errorMessage(cause));
			return false;
		}
		await this.env.SNAPSHOTS.put(snapshotKey(id, 0), encodeSnapshot({ ...contents, revision: 0 }));
		this.ctx.storage.sql.exec("INSERT INTO document VALUES (?, 0, 0)", id);
		this.ctx.storage.sql.exec("INSERT INTO snapshots VALUES (0, NULL)");
		return true;
	}

	/** Where the latest snapshot is. Unless it is current, newer commits follow over the WebSocket. */
	latestSnapshot(): { key: string; isCurrent: boolean } {
		const { id, snapshotRevision } = this.#requireDocument();
		return {
			key: snapshotKey(id, snapshotRevision),
			isCurrent: snapshotRevision === this.#revision(),
		};
	}

	/** Current contents for a copy, including edits newer than the stored snapshot. */
	async contents(): Promise<WorkbookSnapshot> {
		const { extras, ...rest } = (await this.#open()).workbook.snapshot();
		await this.#scheduleAlarm(); // to unload it again
		// Comments are between the people here, not for whoever gets the copy.
		const kept = Object.entries(extras).map(([sheet, held]) => [sheet, { ...held, threads: [] }]);
		return { ...rest, extras: Object.fromEntries(kept) };
	}

	// ── Version history ────────────────────────────────────────────────────

	/** Older versions, newest first, each made of edits that follow closely on each other. */
	versions(before = Number.MAX_SAFE_INTEGER): VersionPage {
		const { sql } = this.ctx.storage;
		const oldest = sql
			.exec<{ revision: number | null }>("SELECT min(revision) AS revision FROM snapshots")
			.one().revision;
		const commits = sql.exec<CommitInfo & Record<string, SqlStorageValue>>(
			`SELECT c.revision, c.user_id AS userId, c.created_at AS at, s.restored,
				source.created_at AS restoredAt
			FROM commits c
			LEFT JOIN snapshots s ON s.revision = c.revision
			LEFT JOIN commits source ON source.revision = s.restored
			WHERE c.revision < ? AND c.revision > ? ORDER BY c.revision DESC`,
			before,
			oldest ?? 0,
		);
		// Reads no more commits than it needs.
		const page = groupVersions(commits, VERSIONS_PER_PAGE);
		if (page.next === undefined && oldest !== null && oldest < before) {
			page.versions.push({ revision: oldest, people: [] });
		}
		return page;
	}

	/** What to make a version from: a stored snapshot, and the commits to add to it. */
	version(revision: number): { key: string; commits: Commit[] } | undefined {
		if (!Number.isInteger(revision) || revision > this.#revision()) return undefined;
		const query = "SELECT max(revision) AS start FROM snapshots WHERE revision <= ?";
		const { start } = this.ctx.storage.sql.exec<{ start: number | null }>(query, revision).one();
		if (start === null) return undefined;
		const { id } = this.#requireDocument();
		return { key: snapshotKey(id, start), commits: this.#commits(start, revision) };
	}

	/** The newest version, for a copy to be made somewhere else. */
	latest(): { key: string; commits: Commit[] } {
		const { id, snapshotRevision } = this.#requireDocument();
		return { key: snapshotKey(id, snapshotRevision), commits: this.#commits(snapshotRevision) };
	}

	/** An edit that somebody's script made of a copy. The Worker has checked that they may edit. */
	async edit(
		submission: Submission,
		user: User | undefined,
	): Promise<{ revision: number } | { error: string }> {
		const author = { ...(user ? { id: user.id } : {}), name: user?.name ?? "Guest" };
		const result = await this.#commit(submission, author, false);
		return result.isOk() ? { revision: result.value.revision } : { error: result.error.message };
	}

	/**
	 * Continue from an earlier version, which has these sheets. What came after it
	 * stays in the history.
	 */
	async restore(
		version: CurrentSnapshot & StoredSnapshot,
		sheets: readonly SheetId[],
		userId: string | undefined,
	): Promise<void> {
		await this.#withSnapshots(async () => {
			const { id } = this.#requireDocument();
			const authority = await this.#open();
			// Nobody can edit in between: an edit of the old contents would end up in the new ones.
			await this.ctx.blockConcurrencyWhile(async () => {
				const { workbook } = authority;
				const now = workbook.sheets().map(({ id: sheet }) => [sheet, workbook.extras(sheet)]);
				const extras = keepThreads(version.extras, Object.fromEntries(now), sheets);
				const revision = this.#revision() + 1;
				await this.env.SNAPSHOTS.put(
					snapshotKey(id, revision),
					encodeSnapshot({ ...version, extras, revision }),
				);
				const { sql } = this.ctx.storage;
				this.ctx.storage.transactionSync(() => {
					this.#append({ revision, id: crypto.randomUUID(), ops: [] }, userId);
					sql.exec("INSERT INTO snapshots VALUES (?, ?)", revision, version.revision);
					sql.exec("UPDATE document SET snapshot_revision = ?1, base_revision = ?1", revision);
				});
				await this.#unload();
				for (const socket of this.ctx.getWebSockets()) socket.close(CLOSE.restored, "Restored");
			});
			await exports.Directory.getByName("main").touch(id);
		});
	}

	async destroy(): Promise<void> {
		for (const socket of this.ctx.getWebSockets()) socket.close(CLOSE.noAccess, "Deleted");
		const document = this.#document();
		if (!document) return;
		// Leaving no document row makes a checkpoint in progress clean up after itself.
		await this.#checkpointing;
		await this.#unload();
		for (let isDone = false; !isDone; ) {
			const page = await this.env.SNAPSHOTS.list({ prefix: `documents/${document.id}/` });
			if (page.objects.length > 0) {
				await this.env.SNAPSHOTS.delete(page.objects.map(({ key }) => key));
			}
			isDone = !page.truncated;
		}
		await this.ctx.storage.deleteAll();
		// Recreate the empty tables, in case this instance is asked anything else.
		migrate(this.ctx.storage, MIGRATIONS);
	}

	/** Re-check everyone here after the sharing settings changed. */
	async accessChanged(): Promise<void> {
		const id = this.#document()?.id;
		if (!id) return;
		const directory = exports.Directory.getByName("main");
		await Promise.all(
			this.ctx.getWebSockets().map(async (socket) => {
				const { userId, role } = this.#connection(socket);
				if (!role) return; // Checked when they say hello.
				const access = await directory.access(id, userId);
				if (!access) socket.close(CLOSE.noAccess, "You no longer have access");
				else if (access.role !== role) socket.close(CLOSE.reconnect, "Your access changed");
			}),
		);
	}

	titleChanged(title: string): void {
		this.#broadcast({ t: "document", title });
	}

	// ── Scripts ────────────────────────────────────────────────────────────

	scripts(): ScriptInfo[] {
		return this.#scripts.list();
	}

	script(id: string): Script | undefined {
		return this.#scripts.read(id);
	}

	saveScript(id: string, script: Script, userId: string | undefined) {
		const saved = this.#scripts.save(id, script, userId);
		if (!("refused" in saved)) this.#scriptsChanged();
		return saved;
	}

	removeScript(id: string): Script | undefined {
		const removed = this.#scripts.remove(id);
		if (removed) this.#scriptsChanged();
		return removed;
	}

	#scriptsChanged(): void {
		this.#broadcast({ t: "scripts", scripts: this.#scripts.list() }, ({ role }) => mayEdit(role));
	}

	// ── People editing together ────────────────────────────────────────────

	#connection(socket: WebSocket): Connection {
		return socket.deserializeAttachment() as Connection;
	}

	/** To everyone who has said hello, or those of them for whom it is. */
	#broadcast(
		message: ServerMessage,
		isFor: (connection: Connection, socket: WebSocket) => boolean = () => true,
	): void {
		const text = JSON.stringify(message);
		for (const socket of this.ctx.getWebSockets()) {
			const connection = this.#connection(socket);
			if (socket.readyState === WebSocket.OPEN && connection.role && isFor(connection, socket)) {
				socket.send(text);
			}
		}
	}

	/** Only reached through the Worker, which has established who `x-user` is. */
	override fetch(request: Request): Response {
		const header = request.headers.get("x-user");
		const user: User | undefined = header ? JSON.parse(decodeURIComponent(header)) : undefined;
		const taken = new Set(
			this.ctx.getWebSockets().map((other) => this.#connection(other).peer.color),
		);
		const color =
			COLORS.find((candidate) => !taken.has(candidate)) ??
			COLORS[this.ctx.getWebSockets().length % COLORS.length] ??
			"#1d4ed8";
		const { 0: client, 1: server } = new WebSocketPair();
		this.ctx.acceptWebSocket(server);
		const connection: Connection = {
			userId: user?.id,
			role: undefined,
			peer: { id: crypto.randomUUID(), name: user?.name ?? "Guest", color },
		};
		server.serializeAttachment(connection);
		return new Response(null, { status: 101, webSocket: client });
	}

	override async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): Promise<void> {
		let message: ClientMessage | null;
		try {
			message = JSON.parse(String(data));
		} catch {
			socket.close(1007, "Expected JSON");
			return;
		}
		if (typeof message !== "object" || message === null) return;
		const connection = this.#connection(socket);
		if (message.t === "hello") await this.#hello(socket, connection, message.since);
		else if (!connection.role) socket.close(1002, "Say hello first");
		else if (message.t === "submit") await this.#submit(socket, connection, message);
		else if (message.t === "cursor") this.#cursor(socket, connection, message);
	}

	override webSocketClose(socket: WebSocket): void {
		// Completes the closing handshake; the other side's code needs no echo.
		socket.close();
		this.#left(socket);
	}

	override webSocketError(socket: WebSocket): void {
		this.#left(socket);
	}

	#left(socket: WebSocket): void {
		const { role, peer } = this.#connection(socket);
		if (role) this.#broadcast({ t: "left", id: peer.id }, (_, other) => other !== socket);
	}

	async #hello(socket: WebSocket, connection: Connection, since: unknown): Promise<void> {
		const id = this.#document()?.id;
		const access = id && (await exports.Directory.getByName("main").access(id, connection.userId));
		if (!access) {
			socket.close(CLOSE.noAccess, "No access");
			return;
		}
		const revision = this.#revision();
		if (typeof since !== "number" || !Number.isInteger(since) || since < 0 || since > revision) {
			socket.close(CLOSE.reload, "Load the document again");
			return;
		}
		if (since < this.#requireDocument().baseRevision) {
			socket.close(CLOSE.restored, "Restored");
			return;
		}
		// No awaits from here on, so no commit can slip in between catching up and joining.
		const { peer } = connection;
		const { title, role } = access;
		const peers = this.ctx
			.getWebSockets()
			.filter((other) => other !== socket && other.readyState === WebSocket.OPEN)
			.map((other) => this.#connection(other))
			.filter((other) => other.role)
			.map((other) => other.peer);
		const scripts = mayEdit(role) ? { scripts: this.#scripts.list() } : {};
		send(socket, { t: "welcome", self: peer.id, role, title, peers, ...scripts });
		for (const commit of this.#commits(since)) send(socket, { t: "commit", commit });
		send(socket, { t: "ready" });
		socket.serializeAttachment({ ...connection, role } satisfies Connection);
		this.#broadcast({ t: "peer", peer }, (_, other) => other !== socket);
	}

	async #submit(
		socket: WebSocket,
		{ role, userId, peer }: Connection,
		message: Record<keyof Submission, unknown>,
	): Promise<void> {
		const { id, base } = message;
		if (typeof id !== "string" || id.length > 64 || typeof base !== "number") {
			socket.close(1002, "Malformed submission");
			return;
		}
		if (role === "viewer") {
			send(socket, { t: "rejected", id, message: "You can view this document but not edit it." });
			return;
		}
		await this.#open();
		// A resend after a dropped connection; the sender already caught up on it.
		if (this.#hasCommit(id)) return;
		const author = { ...(userId ? { id: userId } : {}), name: peer.name };
		const result = await this.#commit({ id, base, ops: message.ops }, author, role === "owner");
		if (result.isErr()) send(socket, { t: "rejected", id, message: result.error.message });
	}

	/** Puts an edit in order with the others, stores it and tells everyone. */
	async #commit(
		{ id, base, ops: sent }: { id: string; base: number; ops: unknown },
		author: Message["author"],
		isOwner: boolean,
	) {
		const authority = await this.#open();
		const result = parseOps(sent)
			.andThen((ops) => signComments(ops, author, isOwner, authority.workbook))
			.andThen((ops) =>
				authority.submit({ id, base, ops }, (commit) => this.#append(commit, author.id)),
			);
		if (result.isErr()) {
			console.warn(`Refused an edit: ${result.error.message}`);
			return result;
		}
		// The runtime holds this message back until the commit is on disk.
		this.#broadcast({ t: "commit", commit: result.value });
		this.#lastCommitAt = Date.now();
		await this.#scheduleAlarm();
		return result;
	}

	#cursor(
		socket: WebSocket,
		connection: Connection,
		{ sheet, area }: { sheet: unknown; area: unknown },
	): void {
		if (typeof area !== "object" || area === null) return;
		const { row, col, rows, cols } = area as Record<string, unknown>;
		const valid = (value: unknown): value is number =>
			typeof value === "number" && Number.isInteger(value) && value > 0;
		if (!valid(sheet) || !valid(row) || !valid(col) || !valid(rows) || !valid(cols)) return;
		const peer = { ...connection.peer, cursor: { sheet, area: { row, col, rows, cols } } };
		socket.serializeAttachment({ ...connection, peer } satisfies Connection);
		this.#broadcast({ t: "peer", peer }, (_, other) => other !== socket);
	}
}
