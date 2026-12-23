import { Result, type Result as ResultType } from "better-result";
import { EngineRejectedError, errorMessage, UnknownRevisionError } from "./errors";
import type { Op } from "./ops";
import { namesBefore, rebase, recordNames } from "./transform";
import { Workbook, type WorkbookSnapshot } from "./workbook";

export interface Submission {
	/** Unique per submission, so a resend after a dropped connection is harmless. */
	id: string;
	/** Revision the sender had seen when writing these operations. */
	base: number;
	ops: Op[];
}

export interface Commit {
	revision: number;
	id: string;
	ops: Op[];
}

/** Commits after `revision`, oldest first, or undefined if they are not available. */
export type History = (revision: number) => readonly Commit[] | undefined;

/**
 * The server's copy of a document. It alone decides the order of edits: each
 * submission is rebased over everything committed since its base, applied, and
 * handed back in the exact form every replica must apply.
 */
export class Authority {
	#workbook: Workbook;
	#revision: number;
	#checkpoint: { snapshot: WorkbookSnapshot; revision: number };
	readonly #history: History;

	/** Opens the document at `revision` and replays whatever `history` holds after it. */
	constructor(snapshot: WorkbookSnapshot, revision: number, history: History) {
		this.#checkpoint = { snapshot, revision };
		this.#history = history;
		this.#revision = revision;
		this.#workbook = this.#restore();
	}

	#restore(): Workbook {
		const { snapshot, revision } = this.#checkpoint;
		const workbook = Workbook.load(snapshot, { evaluate: false });
		for (const commit of this.#history(revision) ?? []) {
			workbook.apply(commit.ops);
			this.#revision = commit.revision;
		}
		return workbook;
	}

	get revision(): number {
		return this.#revision;
	}

	get workbook(): Workbook {
		return this.#workbook;
	}

	/**
	 * Commit a submission. `persist` runs after the document accepted it and
	 * before it becomes visible; if it throws, the commit does not happen.
	 */
	submit(
		submission: Submission,
		persist: (commit: Commit) => void,
	): ResultType<Commit, UnknownRevisionError | EngineRejectedError> {
		const { base } = submission;
		const since = base <= this.#revision ? this.#history(base) : undefined;
		if (!since) {
			return Result.err(
				new UnknownRevisionError({
					message: "The document has moved on; reload it to continue.",
					base,
					revision: this.#revision,
				}),
			);
		}
		const missed = since.flatMap((commit) => commit.ops);
		const { sheetName } = this.#workbook;
		const [rebased] = rebase(submission.ops, missed, namesBefore(sheetName, missed));
		const ops = recordNames(rebased, sheetName);
		const commit: Commit = { revision: this.#revision + 1, id: submission.id, ops };
		return Result.try({
			try: () => {
				this.#workbook.apply(ops);
				persist(commit);
				this.#revision = commit.revision;
				return commit;
			},
			catch: (cause) => {
				// The engine may have applied part of the batch.
				this.#workbook.dispose();
				this.#workbook = this.#restore();
				return new EngineRejectedError({ message: errorMessage(cause), cause });
			},
		});
	}

	/**
	 * Checkpoint the document for storage. Reloading it also drops the engine's
	 * internal undo history, which otherwise grows with every commit.
	 */
	checkpoint(): WorkbookSnapshot {
		const snapshot = this.#workbook.snapshot();
		this.#checkpoint = { snapshot, revision: this.#revision };
		this.#workbook.dispose();
		this.#workbook = Workbook.load(snapshot, { evaluate: false });
		return snapshot;
	}

	dispose(): void {
		this.#workbook.dispose();
	}
}
