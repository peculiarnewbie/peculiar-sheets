import { TaggedError } from "./result";
import type { ColumnIndex, FormulaSheetId, PhysicalRowIndex } from "../core/brands";

export class ClipboardAccessError extends TaggedError("ClipboardAccessError")<{
	operation: "read" | "write";
	message: string;
	cause: unknown;
}> {}

export class FormulaSheetResolutionError extends TaggedError("FormulaSheetResolutionError")<{
	operation: string;
	formulaName: string;
	message: string;
	cause?: unknown;
}> {}

export class FormulaEngineSubscriptionError extends TaggedError("FormulaEngineSubscriptionError")<{
	operation: "subscribe" | "unsubscribe";
	formulaName: string;
	message: string;
	cause?: unknown;
}> {}

export class FormulaEngineSyncError extends TaggedError("FormulaEngineSyncError")<{
	operation: "syncAll";
	formulaName: string;
	sheetId: FormulaSheetId;
	message: string;
	cause?: unknown;
}> {}

export class FormulaCellUpdateError extends TaggedError("FormulaCellUpdateError")<{
	operation: "setCell";
	formulaName: string;
	sheetId: FormulaSheetId;
	row: PhysicalRowIndex;
	col: ColumnIndex;
	message: string;
	cause?: unknown;
}> {}

export class FormulaBatchUpdateError extends TaggedError("FormulaBatchUpdateError")<{
	operation: "setCells";
	formulaName: string;
	sheetId: FormulaSheetId;
	cellCount: number;
	message: string;
	/** True when at least one written cell could not be restored after the failed batch. */
	engineInconsistent: boolean;
	cause?: unknown;
}> {}

export class FormulaDisplayValueError extends TaggedError("FormulaDisplayValueError")<{
	operation: "getDisplayValue";
	formulaName: string;
	sheetId: FormulaSheetId;
	row: PhysicalRowIndex;
	col: ColumnIndex;
	message: string;
	cause?: unknown;
}> {}

export class FormulaRowOrderError extends TaggedError("FormulaRowOrderError")<{
	operation: "setRowOrder";
	formulaName: string;
	sheetId: FormulaSheetId;
	indexOrder: number[];
	message: string;
	cause?: unknown;
}> {}

export class WorkbookSheetNotRegisteredError extends TaggedError(
	"WorkbookSheetNotRegisteredError",
)<{
	sheetKey: string;
	message: string;
}> {}

export class WorkbookBindingMismatchError extends TaggedError("WorkbookBindingMismatchError")<{
	sheetKey: string;
	expectedFormulaName: string;
	receivedFormulaName: string;
	message: string;
}> {}

export class WorkbookDuplicateFormulaNameError extends TaggedError(
	"WorkbookDuplicateFormulaNameError",
)<{
	sheetKey: string;
	formulaName: string;
	existingSheetKey: string;
	message: string;
}> {}

export class WorkbookSnapshotBuildError extends TaggedError("WorkbookSnapshotBuildError")<{
	sheetKey: string;
	sheetId: FormulaSheetId;
	message: string;
	cause?: unknown;
}> {}

export class WorkbookSnapshotRestoreError extends TaggedError("WorkbookSnapshotRestoreError")<{
	sheetKey: string;
	sheetId: FormulaSheetId;
	message: string;
	cause?: unknown;
}> {}

export class WorkbookReferenceInsertError extends TaggedError("WorkbookReferenceInsertError")<{
	operation: string;
	sourceSheetKey: string;
	targetSheetKey: string;
	message: string;
	cause?: unknown;
}> {}

export class WorkbookStructuralOperationError extends TaggedError(
	"WorkbookStructuralOperationError",
)<{
	operation: string;
	sheetKey?: string;
	formulaName?: string;
	sheetId?: FormulaSheetId;
	atIndex?: PhysicalRowIndex;
	count?: number;
	indexOrder?: PhysicalRowIndex[];
	message: string;
	cause?: unknown;
}> {}

export class WorkbookStructuralRollbackError extends TaggedError(
	"WorkbookStructuralRollbackError",
)<{
	operation: string;
	sheetKey?: string;
	atIndex?: PhysicalRowIndex;
	count?: number;
	indexOrder?: PhysicalRowIndex[];
	message: string;
	/** True when at least one registered sheet could not be restored after the failed operation. */
	engineInconsistent: boolean;
	cause?: unknown;
	rollbackCause?: unknown;
}> {}

export class WorkbookHistoryError extends TaggedError("WorkbookHistoryError")<{
	operation: "undo" | "redo";
	message: string;
	cause?: unknown;
}> {}

/** A `SheetBackend` mutation or history step threw. */
export class SheetBackendOperationError extends TaggedError("SheetBackendOperationError")<{
	operation: string;
	message: string;
	cause?: unknown;
}> {}

export type FormulaBridgeError =
	| FormulaSheetResolutionError
	| FormulaEngineSubscriptionError
	| FormulaEngineSyncError
	| FormulaCellUpdateError
	| FormulaBatchUpdateError
	| FormulaDisplayValueError
	| FormulaRowOrderError;

export type WorkbookCoordinatorError =
	| WorkbookSheetNotRegisteredError
	| WorkbookBindingMismatchError
	| WorkbookDuplicateFormulaNameError
	| WorkbookSnapshotBuildError
	| WorkbookSnapshotRestoreError
	| WorkbookReferenceInsertError
	| WorkbookStructuralOperationError
	| WorkbookStructuralRollbackError
	| WorkbookHistoryError;
