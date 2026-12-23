import { Result, type Result as ResultType } from "better-result";
import type { Commit, Submission } from "./authority";
import { EngineRejectedError, errorMessage } from "./errors";
import type { Op } from "./ops";
import {
	commutes,
	namesAfter,
	namesBefore,
	rebase,
	recordNames,
	type SheetNames,
} from "./transform";
import { Workbook, type WorkbookSnapshot } from "./workbook";

const MAX_UNDO = 200;
/** Above this many unapplied commits, folding them in is cheaper than waiting. */
const MAX_LAG = 500;

/** `crypto.randomUUID` is missing on plain-HTTP origins, a normal way to self-host. */
export function createId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface ReplicaOptions {
	send(submission: Submission): void;
	/**
	 * Called after the visible document changed. For someone else's edit, `ops`
	 * is that edit as it applies on top of the local, not yet confirmed ones.
	 */
	changed(ops: readonly Op[], origin: "local" | "remote"): void;
}

/**
 * One person's copy of a document. Local edits show immediately; the server's
 * order always wins. `confirmed` trails the server exactly, and `view` is that
 * plus edits still in flight. When a remote edit cannot simply be added on top,
 * the view is rebuilt from `confirmed`, so replicas cannot drift apart.
 */
export class Replica {
	#view: Workbook;
	#confirmed: Workbook;
	/** Commits received but not yet applied to `#confirmed`. */
	#lag: Op[][] = [];
	#revision: number;
	#inflight: Submission | undefined;
	#buffer: Op[] = [];
	#undo: Op[][] = [];
	#redo: Op[][] = [];
	#online = true;
	readonly #options: ReplicaOptions;

	constructor(snapshot: WorkbookSnapshot, revision: number, options: ReplicaOptions) {
		this.#view = Workbook.load(snapshot);
		this.#confirmed = Workbook.load(snapshot, { evaluate: false });
		this.#revision = revision;
		this.#options = options;
	}

	get view(): Workbook {
		return this.#view;
	}
	get revision(): number {
		return this.#revision;
	}
	get hasUnsavedChanges(): boolean {
		return this.#inflight !== undefined || this.#buffer.length > 0;
	}
	get canUndo(): boolean {
		return this.#undo.length > 0;
	}
	get canRedo(): boolean {
		return this.#redo.length > 0;
	}

	/** Make a local edit. On error the document is unchanged. */
	edit(ops: readonly Op[]): ResultType<void, EngineRejectedError> {
		return this.#applyLocal(ops).map((inverse) => {
			if (inverse.length === 0) return;
			this.#undo.push(inverse);
			if (this.#undo.length > MAX_UNDO) this.#undo.shift();
			this.#redo = [];
		});
	}

	/**
	 * Ask for a change without showing it first; it arrives like anyone else's
	 * commit. Used for creating and arranging sheets: the server assigns sheet
	 * ids, so edits must not be aimed at a sheet before it exists there.
	 */
	request(ops: Op[]): boolean {
		if (!this.#online) return false;
		this.#options.send({ id: createId(), base: this.#revision, ops });
		return true;
	}

	undo(): ResultType<boolean, EngineRejectedError> {
		return this.#step(this.#undo, this.#redo);
	}

	redo(): ResultType<boolean, EngineRejectedError> {
		return this.#step(this.#redo, this.#undo);
	}

	#step(from: Op[][], to: Op[][]): ResultType<boolean, EngineRejectedError> {
		const ops = from.pop();
		if (!ops) return Result.ok(false);
		return this.#applyLocal(ops).map((inverse) => {
			if (inverse.length > 0) to.push(inverse);
			return true;
		});
	}

	#applyLocal(written: readonly Op[]): ResultType<Op[], EngineRejectedError> {
		if (written.length === 0) return Result.ok([]);
		const ops = recordNames(written, this.#view.sheetName);
		const applied = Result.try({
			try: () => this.#view.applyInvertible(ops),
			catch: (cause) => new EngineRejectedError({ message: errorMessage(cause), cause }),
		});
		if (applied.isErr()) {
			this.#rebuild();
			return Result.err(applied.error);
		}
		this.#buffer.push(...ops);
		this.#flush();
		this.#options.changed(ops, "local");
		return applied;
	}

	#flush(): void {
		if (this.#inflight || this.#buffer.length === 0 || !this.#online) return;
		this.#inflight = { id: createId(), base: this.#revision, ops: this.#buffer };
		this.#buffer = [];
		this.#options.send(this.#inflight);
	}

	/** A commit from the server, in revision order. Repeats are ignored. */
	receive(commit: Commit): void {
		if (commit.revision <= this.#revision) return;
		if (commit.revision !== this.#revision + 1) {
			throw new Error(`Missed commits between ${this.#revision} and ${commit.revision}`);
		}
		this.#revision = commit.revision;
		this.#lag.push(commit.ops);
		if (this.#lag.length > MAX_LAG) this.#catchUp();

		if (commit.id === this.#inflight?.id) {
			this.#inflight = undefined;
			this.#view.confirm(commit.ops);
			this.#flush();
			this.#options.changed([], "local");
			return;
		}

		const names = this.#view.sheetName;
		const sent = this.#inflight?.ops ?? [];
		const pending = [...sent, ...this.#buffer];
		const [inflight, overInflight] = rebase(sent, commit.ops, namesBefore(names, pending));
		const [buffer, incoming] = rebase(this.#buffer, overInflight, namesBefore(names, this.#buffer));
		if (this.#inflight) this.#inflight = { ...this.#inflight, ops: inflight };
		this.#buffer = buffer;
		this.#undo = this.#rebaseStack(this.#undo, incoming, names);
		this.#redo = this.#rebaseStack(this.#redo, incoming, names);

		if (pending.length === 0 || commutes(pending, commit.ops)) {
			this.#view.apply(commit.ops);
			this.#options.changed(commit.ops, "remote");
		} else this.#rebuild(incoming);
	}

	#rebaseStack(stack: Op[][], incoming: readonly Op[], names: SheetNames): Op[][] {
		// The top entry runs on the current document; each one below runs after it.
		let over = [...incoming];
		let current = names;
		return stack
			.toReversed()
			.map((entry) => {
				const [rebased, next] = rebase(entry, over, current);
				over = next;
				current = entry.reduce(namesAfter, current);
				return rebased;
			})
			.toReversed();
	}

	/** The server refused our edit. Drop it and everything that was built on it. */
	reject(id: string): void {
		if (id !== this.#inflight?.id) return;
		this.#inflight = undefined;
		this.#buffer = [];
		this.#undo = [];
		this.#redo = [];
		this.#rebuild();
	}

	disconnected(): void {
		this.#online = false;
	}

	/** Call once missed commits were received; resends an edit the server never saw. */
	reconnected(): void {
		this.#online = true;
		if (this.#inflight) {
			// Rebased while catching up, so it is now based on the latest revision.
			this.#inflight = { ...this.#inflight, base: this.#revision };
			this.#options.send(this.#inflight);
		} else this.#flush();
	}

	#catchUp(): void {
		for (const ops of this.#lag) this.#confirmed.apply(ops);
		this.#lag = [];
	}

	#rebuild(incoming: readonly Op[] = []): void {
		this.#catchUp();
		const previous = this.#view;
		this.#view = Workbook.load(this.#confirmed.snapshot());
		previous.dispose();
		const pending = [...(this.#inflight?.ops ?? []), ...this.#buffer];
		if (pending.length > 0) {
			const applied = Result.try(() => this.#view.apply(pending));
			// An edit that no longer fits the document will be refused by the server
			// too, and `reject` then rebuilds without it.
			if (applied.isErr()) console.warn("Pending edit no longer applies", applied.error);
		}
		this.#options.changed(incoming, "remote");
	}

	dispose(): void {
		this.#view.dispose();
		this.#confirmed.dispose();
	}
}
