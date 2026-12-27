import {
	type Commit,
	errorMessage,
	type Op,
	type StoredSnapshot,
	Workbook,
} from "@peculiarnewbie/sheet-core";
import { Spreadsheet } from "./api";
import { type Changes, Draft } from "./draft";

/** A document as it is stored: a snapshot and what was committed after it. */
export interface Source {
	snapshot: StoredSnapshot;
	commits: readonly Commit[];
	/** Where TODAY() and NOW() are calculated for, if the document doesn't say. */
	timeZone?: string;
}

export interface Outcome {
	/** The script's edit. Nothing if it failed: half an edit is worse than none. */
	ops: Op[];
	/** The revision that the script read. */
	base: number;
	changes: Changes;
	/** What the script returned, as JSON would have it. */
	result?: unknown;
	error?: string;
}

export type Script = (book: Spreadsheet) => unknown;

/**
 * Runs a script on its own copy of a document. The engine has to be loaded. This knows
 * nothing about where it runs, or how the edit gets back to the document.
 */
export async function run(script: Script, source: Source): Promise<Outcome> {
	const { snapshot, commits, timeZone } = source;
	const base = commits.at(-1)?.revision ?? snapshot.revision;
	const book = Workbook.load(snapshot, timeZone === undefined ? {} : { timeZone });
	try {
		book.apply(commits.flatMap(({ ops }) => ops));
		const draft = new Draft(book);
		const returned = await script(new Spreadsheet(draft));
		// Whatever is still waiting has to be acceptable, too.
		void draft.book;
		const { ops, changes } = draft;
		const result =
			returned === undefined ? undefined : JSON.parse(JSON.stringify(returned) ?? "null");
		return { ops, base, changes, ...(result === undefined ? {} : { result }) };
	} catch (cause) {
		return { ops: [], base, changes: { count: 0, cells: [] }, error: errorMessage(cause) };
	} finally {
		book.dispose();
	}
}
