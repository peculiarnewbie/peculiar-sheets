import { onCleanup, onSettled, untrack } from "solid-js";
import { createReconciler, createSheetStore } from "./core/state";
import { SheetCustomizationContext } from "./customization";
import { createFormulaBridge } from "./formula/bridge";
import Grid from "./grid/Grid";
import { isApplied, Result } from "./internal/result";
import type { SheetController, SheetProps } from "./types";
import { DEFAULT_ROW_HEIGHT } from "./types";
import { getWorkbookCoordinatorInternals } from "./workbook/coordinator";

export function Sheet(props: SheetProps) {
	if (untrack(() => props.formulaEngine && props.workbook)) {
		throw new Error("Sheet props `formulaEngine` and `workbook` are mutually exclusive.");
	}

	const rowHeight = () => props.rowHeight ?? DEFAULT_ROW_HEIGHT;
	const readOnly = () => props.readOnly ?? false;
	const columns = () => props.columns;
	const workbookInternals = () =>
		props.workbook ? getWorkbookCoordinatorInternals(props.workbook.coordinator) : null;
	const requireWorkbookInternals = () => {
		const internals = workbookInternals();
		if (!internals) {
			throw new Error("Workbook internals are only available when `workbook` is set.");
		}
		return internals;
	};
	const resolvedFormulaEngine = () =>
		props.workbook
			? requireWorkbookInternals().getFormulaEngineConfig(props.workbook)
			: props.formulaEngine;
	const formulaBridgeResult = createFormulaBridge(untrack(resolvedFormulaEngine));
	if (Result.isError(formulaBridgeResult)) {
		throw new Error(formulaBridgeResult.error.message);
	}
	const formulaBridge = formulaBridgeResult.value;
	const showFormulaBar = () =>
		props.showFormulaBar ?? Boolean(props.formulaEngine || props.workbook);
	const showReferenceHeaders = () =>
		props.showReferenceHeaders ?? Boolean(props.formulaEngine || props.workbook);
	let attachedController: SheetController | null = null;

	function syncFormulaBridge() {
		if (!formulaBridge) return;

		const ensured = formulaBridge.ensureSheet();
		if (Result.isError(ensured) || !isApplied(ensured.value)) {
			return;
		}

		const synced = formulaBridge.syncAll(props.data);
		if (Result.isError(synced) || !isApplied(synced.value)) {
			return;
		}

		if (props.workbook) {
			requireWorkbookInternals().markEngineContentUnconfirmed(props.workbook.sheetKey);
		}
	}

	// ── Create Store ───────────────────────────────────────────────────────

	const store = untrack(() =>
		createSheetStore(props.data, props.columns, props.rowIds, {
			...(formulaBridge ? { formulaSheetName: formulaBridge.sheetName() } : {}),
			...(props.workbook ? { historyClock: requireWorkbookInternals().historyClock } : {}),
		}),
	);
	const workbookDataGetter = () => store.copyCells();

	// ── Data Reconciliation ────────────────────────────────────────────────

	createReconciler(
		store,
		() => props.data,
		() => props.columns,
		() => props.rowIds,
		() => {
			syncFormulaBridge();
		},
		(data) =>
			untrack(
				() =>
					props.workbook !== undefined &&
					requireWorkbookInternals().isLastChange(props.workbook.sheetKey, data),
			),
	);

	onSettled(() => {
		if (props.workbook) {
			const internals = requireWorkbookInternals();
			internals.attachDataGetter(props.workbook.sheetKey, workbookDataGetter);
			internals.attachHistory(props.workbook.sheetKey, store);
		}
		syncFormulaBridge();
	});

	onCleanup(() => {
		if (props.workbook) {
			const internals = requireWorkbookInternals();
			if (attachedController) {
				internals.detachController(props.workbook.sheetKey, attachedController);
			}
			internals.detachDataGetter(props.workbook.sheetKey, workbookDataGetter);
			internals.detachHistory(props.workbook.sheetKey, store);
		}
		formulaBridge?.dispose();
	});

	// ── Render ─────────────────────────────────────────────────────────────

	return (
		<SheetCustomizationContext value={props.customization ?? null}>
			<Grid
				store={store}
				columns={columns()}
				rowHeight={rowHeight()}
				readOnly={readOnly()}
				onSelectionChange={props.onSelectionChange}
				onOperation={props.onOperation}
				onEditModeChange={(state) => {
					if (props.workbook) {
						requireWorkbookInternals().handleEditModeChange(props.workbook.sheetKey, state);
					}
					props.onEditModeChange?.(state);
				}}
				onClipboard={props.onClipboard}
				resizeMode={props.resizeMode ?? "onEnd"}
				columnSizing={props.columnSizing}
				onColumnSizingChange={props.onColumnSizingChange}
				rowSizing={props.rowSizing}
				onRowSizingChange={props.onRowSizingChange}
				onColumnResize={props.onColumnResize}
				onRowResize={props.onRowResize}
				onSort={props.onSort}
				onSortChange={props.onSortChange}
				onCellPointerDown={(address, event) => {
					const handledByWorkbook = props.workbook
						? requireWorkbookInternals().handleCellPointerDown(
								props.workbook.sheetKey,
								address,
								event,
							)
						: false;
					if (handledByWorkbook) return true;
					return props.onCellPointerDown?.(address, event) ?? false;
				}}
				onCellPointerMove={(address, event) => {
					const handledByWorkbook = props.workbook
						? requireWorkbookInternals().handleCellPointerMove(
								props.workbook.sheetKey,
								address,
								event,
							)
						: false;
					if (handledByWorkbook) return true;
					return props.onCellPointerMove?.(address, event) ?? false;
				}}
				controllerRef={(controller) => {
					if (props.workbook) {
						const internals = requireWorkbookInternals();
						if (attachedController && attachedController !== controller) {
							internals.detachController(props.workbook.sheetKey, attachedController);
						}
						internals.attachController(props.workbook.sheetKey, controller);
						attachedController = controller;
					}
					props.ref?.(controller);
				}}
				formulaBridge={formulaBridge}
				workbook={props.workbook}
				showFormulaBar={showFormulaBar()}
				showReferenceHeaders={showReferenceHeaders()}
				sortBehavior={props.sortBehavior ?? "view"}
				sortState={props.sortState}
				defaultSortState={props.defaultSortState ?? null}
				rootClass={props.class}
				ariaLabel={props.ariaLabel ?? "Spreadsheet"}
				emptyState={props.emptyState}
			/>
		</SheetCustomizationContext>
	);
}
