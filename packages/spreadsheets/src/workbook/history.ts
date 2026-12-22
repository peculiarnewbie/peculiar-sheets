import type { HistoryDirection, HistoryPlace } from "../core/history";
import { WorkbookHistoryError, type WorkbookCoordinatorError } from "../internal/errors";
import { applied, noop, Result, type ResultLike } from "../internal/result";
import { errorTraceContext, withTraceContext } from "../internal/trace";
import type { RowOperationOrigin } from "./rowMove";
import type { WorkbookHistoryResult, WorkbookStructuralChange } from "./types";

// ── Types ───────────────────────────────────────────────────────────────────

/** Sheets that an operation changed, as they are on either side of it. */
export interface WorkbookHistorySides {
	before: WorkbookStructuralChange["snapshots"];
	after: WorkbookStructuralChange["snapshots"];
}

export interface RecordedOperation extends WorkbookHistorySides {
	origin: RowOperationOrigin;
}

/** Its place is among all entries of the workbook and its sheets. */
export type WorkbookHistoryEntry = RecordedOperation & HistoryPlace;

/**
 * Takes the workbook to the other side of an entry. `commit` stores that side
 * as it really was, once nothing can fail anymore and before anyone hears of it.
 */
export type RestoreHistoryEntry = (
	entry: WorkbookHistoryEntry,
	commit: (sides: WorkbookHistorySides) => void,
) => ResultLike<WorkbookStructuralChange, WorkbookCoordinatorError>;

export interface HistoryManager {
	canUndo(): boolean;
	canRedo(): boolean;
	/** Compare with the histories of the sheets: the highest number goes first. */
	nextPlace(direction: HistoryDirection): number | null;
	step(direction: HistoryDirection, restore: RestoreHistoryEntry): WorkbookHistoryResult;
	pushHistoryEntry(operation: RecordedOperation): void;
	/** Forget undone entries. Returns when the last of them was undone. */
	discardRedo(): number | null;
	/** Test/inspection helper: retained history entries in stack order. */
	peekEntries(): readonly WorkbookHistoryEntry[];
}

// ── Factory ─────────────────────────────────────────────────────────────────

export function createHistoryManager(tick: () => number): HistoryManager {
	const history: WorkbookHistoryEntry[] = [];
	let historyIndex = 0;

	function indexOfNextEntry(direction: HistoryDirection): number {
		return direction === "undo" ? historyIndex - 1 : historyIndex;
	}

	return {
		canUndo() {
			return historyIndex > 0;
		},

		canRedo() {
			return historyIndex < history.length;
		},

		nextPlace(direction) {
			const entry = history[indexOfNextEntry(direction)];
			if (!entry) return null;
			return direction === "undo" ? entry.recordedAt : entry.undoneAt;
		},

		pushHistoryEntry(operation) {
			history.splice(historyIndex);
			history.push({ ...operation, recordedAt: tick(), undoneAt: 0 });
			historyIndex = history.length;
		},

		discardRedo() {
			const [newest] = history.splice(historyIndex);
			return newest?.undoneAt ?? null;
		},

		peekEntries() {
			return history;
		},

		step(direction, restore) {
			const trace = withTraceContext({
				module: "workbook-coordinator",
				operation: direction,
				phase: "history",
			});
			trace.start();

			const index = indexOfNextEntry(direction);
			if (index < 0 || index >= history.length) {
				trace.noop({ reason: "history-empty" });
				return Result.ok(noop("history-empty"));
			}

			const entry = history[index];
			if (!entry) {
				const error = new WorkbookHistoryError({
					operation: direction,
					message: `${direction === "undo" ? "Undo" : "Redo"} history entry is missing.`,
				});
				trace.err(errorTraceContext(error));
				return Result.err(error);
			}

			const restoreResult = restore(entry, (sides) => {
				const isUndo = direction === "undo";
				history[index] = { ...entry, ...sides, undoneAt: isUndo ? tick() : 0 };
				historyIndex = isUndo ? index : index + 1;
			});
			if (Result.isError(restoreResult)) {
				trace.err(errorTraceContext(restoreResult.error));
				return restoreResult;
			}

			trace.ok();
			return Result.ok(applied(restoreResult.value));
		},
	};
}
