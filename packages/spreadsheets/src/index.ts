export { Sheet } from "./Sheet";
export { createWorkbookCoordinator } from "./workbook/coordinator";
export { adaptHyperFormula, isFormulaEngine } from "./workbook/formula-engine";
export type {
	FormulaEngine,
	FormulaEngineAddress,
	FormulaEngineRange,
	HyperFormulaWorkbookLike,
} from "./workbook/formula-engine";
export type { WorkbookSheetRuntime } from "./workbook/registry";
export {
	addressToA1,
	columnIndexToLetters,
	isFormulaValue,
	lettersToColumnIndex,
	parseA1Address,
	rangeToA1,
	shiftFormulaByDelta,
} from "./formula/references";
export { createRangeStyles } from "./rangeStyles";
export { Result, isApplied, isNoop } from "./internal/result";
export {
	isCellValue,
	isCellMatrix,
	normalizeCellValue,
	normalizeCellMatrix,
} from "./core/validators";
export {
	DEFAULT_COL_WIDTH,
	DEFAULT_ROW_HEIGHT,
	HEADER_HEIGHT,
} from "./types";

export type {
	CellAddress,
	CellContext,
	CellMutation,
	CellRange,
	CellRenderContext,
	CellStyle,
	CellValue,
	CellWrite,
	ClipboardPayload,
	ColumnDef,
	EditModeState,
	FormulaEngineConfig,
	ParseValueContext,
	PhysicalCellAddress,
	RowReorderMutation,
	ResizeMode,
	ResizeSessionState,
	RowClassContext,
	ScrollPosition,
	Selection,
	SheetController,
	SheetCustomization,
	SheetOperation,
	SheetSizingState,
	SheetProps,
	SortBehavior,
	SortDirection,
	SortState,
	VisualCellAddress,
} from "./types";

export type {
	SheetBackend,
	SheetBackendCellChange,
	SheetBackendCellWrite,
	SheetBackendTransition,
} from "./core/backend";
export type { RangeStyleRule, StyleTarget } from "./rangeStyles";
export type {
	AppliedOutcome,
	NoopOutcome,
	OperationOutcome,
	ResultLike,
} from "./internal/result";
export type { WorkbookCoordinatorError } from "./internal/errors";
export {
	FormulaSheetResolutionError,
	FormulaEngineSubscriptionError,
	FormulaEngineSyncError,
	FormulaCellUpdateError,
	FormulaDisplayValueError,
	FormulaRowOrderError,
	WorkbookSheetNotRegisteredError,
	WorkbookBindingMismatchError,
	WorkbookDuplicateFormulaNameError,
	WorkbookSnapshotBuildError,
	WorkbookSnapshotRestoreError,
	WorkbookReferenceInsertError,
	WorkbookStructuralOperationError,
	WorkbookStructuralRollbackError,
	WorkbookHistoryError,
} from "./internal/errors";

export type {
	Brand,
	ColumnIndex,
	FormulaSheetId,
	PhysicalRowIndex,
	RowId,
	VisualRowIndex,
} from "./core/brands";
export {
	autoRowId,
	columnIdx,
	formulaSheetId,
	physicalRow,
	rowId,
	toNumber,
	visualRow,
} from "./core/brands";
export {
	PROVISIONAL_ROW_ID_PREFIX,
	isProvisionalRowId,
	validateRowIds,
} from "./core/row-identity";

export type {
	WorkbookCoordinator,
	WorkbookCoordinatorOptions,
	WorkbookHistoryNoopReason,
	WorkbookHistoryResult,
	WorkbookReferenceNoopReason,
	WorkbookReferenceResult,
	WorkbookSheetBinding,
	WorkbookSheetDefinition,
	WorkbookStructuralNoopReason,
	WorkbookStructuralChange,
	WorkbookStructuralOrigin,
	WorkbookStructuralResult,
} from "./workbook/types";
