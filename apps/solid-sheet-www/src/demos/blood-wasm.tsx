import {
	createMemo,
	createSignal,
	flush,
	For,
	Match,
	onCleanup,
	onSettled,
	Show,
	Switch,
	untrack,
} from "solid-js";
import { Result, TaggedError } from "better-result";
import type {
	BloodCellContent,
	BloodChangeSet,
	BloodCommand,
	BloodRowId,
} from "../../../../experiments/blood-engine/ts/binary-protocol";
import {
	createBloodEngineWasm,
	type BloodEngineWasm,
} from "../../../../experiments/blood-engine/ts/blood-wasm-client";
import {
	createBloodViewportBridge,
	type BloodViewportBridge,
} from "../../../../experiments/blood-engine/ts/peculiar-adapter";

// The workbook lives only in WASM memory. JavaScript holds the ~24 rows on
// screen, read as a binary slice, and no matrix of the other 49,976.

const WASM_URL = "/ps_engine.wasm";
const ROW_COUNT = 50_000;
const LOADED_COLS = 4;
const COLUMNS = ["ID", "Qty", "Code", "Base", "A + B × 2", "Status"];
const ROW_HEIGHT = 28;
const TALL_ROW_HEIGHT = 52;
const HEADER_HEIGHT = 28;
const OVERSCAN = 5;
/** The engine keeps this many undo steps. */
const MAX_UNDO = 200;

const SUMMARY = [
	{ label: "SUM", formula: "=SUM(Data!A1:A50000)" },
	{ label: "AVG", formula: "=AVERAGE(Data!A1:A50000)" },
	{ label: "MIN", formula: "=MIN(Data!A1:A50000)" },
	{ label: "MAX", formula: "=MAX(Data!A1:A50000)" },
	{ label: "SUM E", formula: "=SUM(Data!E1:E1000)" },
];

// ── Workbook ────────────────────────────────────────────────

class BloodDemoError extends TaggedError("BloodDemoError")<{ message: string; cause: unknown }> {}

function toDemoError(cause: unknown): BloodDemoError {
	return new BloodDemoError({
		message: cause instanceof Error ? cause.message : String(cause),
		cause,
	});
}

interface Workbook {
	client: BloodEngineWasm;
	data: BloodViewportBridge;
	summary: BloodViewportBridge;
	/** Compile, instantiate and load every cell; excludes the download. */
	bootMs: number;
	dispose(): void;
}

function seedWorkbook(client: BloodEngineWasm) {
	const data = client.createSheet("Data", ROW_COUNT, COLUMNS.length).id;
	const summary = client.createSheet("Summary", SUMMARY.length, 1).id;

	const values = new BigInt64Array(ROW_COUNT * LOADED_COLS);
	for (let r = 0; r < ROW_COUNT; r += 1) {
		values.set([BigInt(r + 1), BigInt((r % 100) + 1), BigInt((r * 3) % 997), 10n], r * LOADED_COLS);
	}
	client.bulkLoadI64(data, ROW_COUNT, LOADED_COLS, values);

	// Formulas for both sheets travel in one binary batch.
	const formulas: BloodCommand[] = [];
	const addFormula = (sheet: number, row: number, col: number, value: string) =>
		formulas.push({ type: "SetCellStr", sheet, row, col, value });
	for (let r = 1; r <= 1000; r += 1) addFormula(data, r - 1, 4, `=A${r}+B${r}*2`);
	for (let r = 1; r <= 100; r += 1) addFormula(data, r - 1, 5, `=IF(E${r}>100, "HIGH", "OK")`);
	for (const [row, { formula }] of SUMMARY.entries()) addFormula(summary, row, 0, formula);
	client.applyBatch(formulas);

	return { data, summary };
}

async function openWorkbook(signal: AbortSignal): Promise<Workbook> {
	const response = await fetch(WASM_URL, { signal });
	// A missing file may come back as the site's index.html with status 200.
	if (!response.ok || response.headers.get("content-type")?.includes("text/html")) {
		throw new Error(`${WASM_URL} was not found (HTTP ${response.status}).`);
	}
	const bytes = await response.arrayBuffer();

	const started = performance.now();
	const client = await createBloodEngineWasm(bytes);
	try {
		const sheets = seedWorkbook(client);
		const bootMs = performance.now() - started;
		const data = createBloodViewportBridge(client, sheets.data);
		const summary = createBloodViewportBridge(client, sheets.summary);
		return {
			client,
			data,
			summary,
			bootMs,
			dispose() {
				data.dispose();
				summary.dispose();
				client.dispose();
			},
		};
	} catch (cause) {
		client.dispose();
		throw cause;
	}
}

// ── Cells ───────────────────────────────────────────────────

const columnLetter = (col: number) => String.fromCharCode(65 + col);

function cellText({ value }: BloodCellContent): string {
	if (value === null) return "";
	return typeof value === "boolean" ? String(value).toUpperCase() : String(value);
}

/** Turn typed text into a command; the engine parses `=...` itself. */
function editCommand(sheet: number, row: number, col: number, text: string): BloodCommand {
	const trimmed = text.trim();
	const at = { sheet, row, col };
	if (trimmed === "") return { type: "SetCellEmpty", ...at };
	if (/^(true|false)$/i.test(trimmed)) {
		return { type: "SetCellBool", ...at, value: trimmed.toLowerCase() === "true" };
	}
	if (/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(trimmed)) {
		const value = Number(trimmed);
		if (Number.isSafeInteger(value)) return { type: "SetCellI64", ...at, value };
		if (Number.isFinite(value)) return { type: "SetCellF64", ...at, value };
	}
	return { type: "SetCellStr", ...at, value: trimmed.startsWith("=") ? trimmed : text };
}

/** Offset and height of one row, without reading any cells. */
function rowBox(client: BloodEngineWasm, sheet: number, row: number) {
	return client.readViewport(sheet, row, 1, 0, 0).rows[0];
}

/** Binary-search the engine's row metrics, so resized rows are exact. */
function findRowAt(client: BloodEngineWasm, sheet: number, offset: number): number {
	let low = 0;
	let high = Math.max(0, client.getSheetRowCount(sheet) - 1);
	while (low < high) {
		const middle = Math.ceil((low + high) / 2);
		if ((rowBox(client, sheet, middle)?.top ?? Infinity) <= offset) low = middle;
		else high = middle - 1;
	}
	return low;
}

// ── Timings ─────────────────────────────────────────────────

/** Browsers coarsen `performance.now()`, often to 100 µs; measure one step. */
function measureClockStep(): number {
	const started = performance.now();
	let now = started;
	while (now === started) now = performance.now();
	return now - started;
}

function formatDuration(ms: number): string {
	return ms < 1 ? `${Math.round(ms * 1000)} µs` : `${ms.toFixed(1)} ms`;
}

// ── Live grid ───────────────────────────────────────────────

interface CellRef {
	/** Stable identity: the selection follows its row through inserts and reorders. */
	rowId: BloodRowId;
	col: number;
}

interface CellEdit extends CellRef {
	draft: string;
	inCell: boolean;
}

interface Operation {
	name: string;
	ms: number;
	changes: BloodChangeSet;
}

function LiveGrid(props: { workbook: Workbook }) {
	const { client, data, summary, bootMs } = untrack(() => props.workbook);
	const sheet = data.sheetId;
	const clockStep = measureClockStep();
	const formatMeasured = (ms: number) =>
		ms > 0 ? formatDuration(ms) : `< ${formatDuration(clockStep)}`;

	let scroller: HTMLDivElement | undefined;
	let disposed = false;
	onCleanup(() => {
		disposed = true;
	});

	const [scrollTop, setScrollTop] = createSignal(0);
	const [viewportHeight, setViewportHeight] = createSignal(320);
	const firstRowId = client.getRowId(sheet, 0);
	const [selection, setSelection] = createSignal<CellRef | undefined>(
		firstRowId === undefined ? undefined : { rowId: firstRowId, col: 0 },
	);
	const [edit, setEdit] = createSignal<CellEdit | undefined>(undefined);
	const [lastOperation, setLastOperation] = createSignal<Operation | undefined>(undefined);
	const [failure, setFailure] = createSignal<string | undefined>(undefined);
	// Counted here so that Undo stops before the batch that loaded the formulas.
	const [history, setHistory] = createSignal({ undo: 0, redo: 0 });

	onSettled(() => {
		if (!scroller) return;
		const element = scroller;
		const observer = new ResizeObserver(() =>
			setViewportHeight(Math.max(0, element.clientHeight - HEADER_HEIGHT)),
		);
		observer.observe(element);
		return () => observer.disconnect();
	});

	// ── Reads: each memo tracks only what it shows ──────────

	const firstVisibleRow = createMemo(() => {
		data.structuralRevision();
		return findRowAt(client, sheet, scrollTop());
	});

	const viewport = createMemo(() => {
		const startRow = Math.max(0, firstVisibleRow() - OVERSCAN);
		const visibleCount = Math.ceil(viewportHeight() / ROW_HEIGHT) + 1 + OVERSCAN * 2;
		const started = performance.now();
		const slice = data.readViewport(startRow, visibleCount, 0, COLUMNS.length);
		return { slice, readMs: performance.now() - started };
	});
	const slice = () => viewport().slice;

	const summaryCells = createMemo(() =>
		summary.readViewport(0, SUMMARY.length, 0, 1).rows.map(({ row, cells }) => {
			const value = cells[0]?.value ?? null;
			return {
				formula: client.getFormulaText(summary.sheetId, row, 0) ?? "",
				text:
					typeof value === "number" || typeof value === "bigint"
						? value.toLocaleString("en-US", { maximumFractionDigits: 4 })
						: String(value ?? ""),
			};
		}),
	);

	const selected = createMemo(() => {
		const cell = selection();
		data.structuralRevision();
		if (!cell) return undefined;
		data.rowRevision(cell.rowId);
		const row = client.getPhysicalRow(sheet, cell.rowId);
		if (row === undefined) return undefined;
		return {
			...cell,
			row,
			address: `${columnLetter(cell.col)}${row + 1}`,
			source: cellSource(row, cell.col),
			height: rowBox(client, sheet, row)?.height ?? ROW_HEIGHT,
		};
	});

	function cellSource(row: number, col: number): string {
		return client.getFormulaText(sheet, row, col) ?? client.getCellDisplay(sheet, row, col);
	}

	// ── Writes: the engine notifies the bridges ─────────────

	function run(
		name: string,
		mutate: () => BloodChangeSet | undefined,
		direction: "edit" | "undo" | "redo" = "edit",
	): void {
		const previousRow = selected()?.row ?? 0;
		const started = performance.now();
		const result = Result.try({ try: mutate, catch: toDemoError });
		const ms = performance.now() - started;
		if (Result.isError(result)) {
			setFailure(`${name} failed: ${result.error.message}`);
			return;
		}
		setFailure(undefined);
		const changes = result.value;
		if (changes) {
			setLastOperation({ name, ms, changes });
			setHistory(({ undo, redo }) => {
				if (direction === "undo") return { undo: undo - 1, redo: redo + 1 };
				return {
					undo: Math.min(MAX_UNDO, undo + 1),
					redo: direction === "redo" ? redo - 1 : 0,
				};
			});
		}
		// Solid 2 batches writes until the next microtask; apply them now.
		flush();
		// The selected row may have been deleted, or its insertion undone.
		if (!selected()) selectRow(previousRow);
	}

	const applyBatch = (name: string, commands: () => BloodCommand[]) =>
		run(name, () => data.applyBatch(commands()));

	function undo() {
		if (history().undo > 0) run("Undo", data.undo, "undo");
	}

	function redo() {
		if (history().redo > 0) run("Redo", data.redo, "redo");
	}

	function insertRow() {
		const target = selected();
		if (!target) return;
		applyBatch("Insert row", () => [{ type: "InsertRows", sheet, atRow: target.row, count: 1 }]);
		selectRow(target.row);
	}

	function deleteRow() {
		const target = selected();
		if (!target) return;
		applyBatch("Delete row", () => [{ type: "DeleteRows", sheet, atRow: target.row, count: 1 }]);
	}

	function reverseRows() {
		applyBatch("Reverse rows", () => {
			const rowIds: BloodRowId[] = [];
			for (let row = client.getSheetRowCount(sheet) - 1; row >= 0; row -= 1) {
				const rowId = client.getRowId(sheet, row);
				if (rowId !== undefined) rowIds.push(rowId);
			}
			return [{ type: "ReorderRows", sheet, rowIds }];
		});
	}

	function toggleRowHeight() {
		const target = selected();
		if (!target) return;
		const height = target.height === ROW_HEIGHT ? TALL_ROW_HEIGHT : null;
		applyBatch("Row height", () => [{ type: "SetRowHeight", sheet, rowId: target.rowId, height }]);
	}

	// ── Selection and editing ───────────────────────────────

	function selectRow(row: number, col = selection()?.col ?? 0) {
		const lastRow = client.getSheetRowCount(sheet) - 1;
		const rowId = client.getRowId(sheet, Math.max(0, Math.min(row, lastRow)));
		setSelection(rowId === undefined ? undefined : { rowId, col });
		flush();
	}

	function moveSelection(rows: number, cols: number) {
		const from = selected();
		if (!from) return;
		selectRow(from.row + rows, Math.max(0, Math.min(from.col + cols, COLUMNS.length - 1)));
		const target = selected();
		const box = target && rowBox(client, sheet, target.row);
		if (!box || !scroller) return;
		const bottom = box.top + box.height;
		if (box.top < scroller.scrollTop) scroller.scrollTop = box.top;
		else if (bottom > scroller.scrollTop + viewportHeight()) {
			scroller.scrollTop = bottom - viewportHeight();
		}
	}

	function startCellEdit(draft?: string) {
		flush();
		const target = selected();
		if (!target) return;
		setEdit({
			rowId: target.rowId,
			col: target.col,
			draft: draft ?? target.source,
			inCell: true,
		});
	}

	function commitEdit() {
		const active = edit();
		if (disposed || !active) return;
		setEdit(undefined);
		const row = client.getPhysicalRow(sheet, active.rowId);
		if (row !== undefined && active.draft !== cellSource(row, active.col)) {
			applyBatch("Edit cell", () => [editCommand(sheet, row, active.col, active.draft)]);
		}
		flush();
	}

	// Blur can fire while Solid is removing the input, so commit just after.
	const commitOnBlur = () => queueMicrotask(commitEdit);

	function setDraft(draft: string, inCell: boolean) {
		const target = edit() ?? selection();
		if (target) setEdit({ rowId: target.rowId, col: target.col, draft, inCell });
	}

	function handleEditorKeys(event: KeyboardEvent) {
		if (event.isComposing) return;
		if (event.key === "Enter") {
			commitEdit();
			scroller?.focus();
			moveSelection(1, 0);
		} else if (event.key === "Escape") {
			setEdit(undefined);
			flush();
			scroller?.focus();
		} else return;
		event.preventDefault();
		event.stopPropagation();
	}

	function handleHistoryKeys(event: KeyboardEvent) {
		// Text inputs keep their own undo.
		if (event.target instanceof HTMLInputElement) return;
		if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
		const key = event.key.toLowerCase();
		if (key === "y" || (key === "z" && event.shiftKey)) redo();
		else if (key === "z") undo();
		else return;
		event.preventDefault();
	}

	function handleGridKeys(event: KeyboardEvent) {
		if (event.target instanceof HTMLInputElement) return;
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		const page = Math.max(1, Math.floor(viewportHeight() / ROW_HEIGHT) - 1);
		if (event.key === "ArrowDown") moveSelection(1, 0);
		else if (event.key === "ArrowUp") moveSelection(-1, 0);
		else if (event.key === "ArrowLeft") moveSelection(0, -1);
		else if (event.key === "ArrowRight") moveSelection(0, 1);
		else if (event.key === "PageDown") moveSelection(page, 0);
		else if (event.key === "PageUp") moveSelection(-page, 0);
		else if (event.key === "Enter" || event.key === "F2") startCellEdit();
		else if (event.key === "Delete" || event.key === "Backspace") {
			const target = selected();
			if (target?.source) {
				applyBatch("Clear cell", () => [editCommand(sheet, target.row, target.col, "")]);
			}
		} else if (event.key.length === 1) startCellEdit(event.key);
		else return;
		event.preventDefault();
	}

	const isSelected = (rowId: BloodRowId, col: number) =>
		selection()?.rowId === rowId && selection()?.col === col;

	const cellEdit = (rowId: BloodRowId, col: number) => {
		const active = edit();
		return active?.inCell && active.rowId === rowId && active.col === col ? active : undefined;
	};

	return (
		<div class="blood-live" onKeyDown={handleHistoryKeys}>
			<div class="blood-toolbar">
				<button type="button" onClick={insertRow} disabled={!selected()}>
					Insert Row
				</button>
				<button type="button" onClick={deleteRow} disabled={!selected()}>
					Delete Row
				</button>
				<button type="button" onClick={reverseRows}>
					Reverse 50k Rows
				</button>
				<button type="button" onClick={toggleRowHeight} disabled={!selected()}>
					Toggle Row Height
				</button>
				<span class="blood-toolbar__gap" />
				<button type="button" onClick={undo} disabled={history().undo === 0} title="Ctrl+Z">
					Undo
				</button>
				<button type="button" onClick={redo} disabled={history().redo === 0} title="Ctrl+Y">
					Redo
				</button>
			</div>

			<div class="blood-summary" aria-label="Summary sheet">
				{SUMMARY.map(({ label }, index) => (
					<div class="blood-summary__item" title={summaryCells()[index]?.formula}>
						<span>{label}</span>
						<strong>{summaryCells()[index]?.text}</strong>
						<code>{summaryCells()[index]?.formula}</code>
					</div>
				))}
			</div>

			<div class="blood-formula-bar">
				<span class="blood-formula-bar__address">{selected()?.address ?? "–"}</span>
				<span class="blood-formula-bar__fx">fx</span>
				<input
					aria-label="Formula bar"
					spellcheck={false}
					disabled={!selected()}
					value={edit()?.draft ?? selected()?.source ?? ""}
					onInput={(event) => setDraft(event.currentTarget.value, false)}
					onKeyDown={handleEditorKeys}
					onBlur={commitOnBlur}
				/>
			</div>

			<div
				ref={(element) => {
					scroller = element;
				}}
				class="blood-grid"
				role="grid"
				aria-label="Data sheet"
				aria-rowcount={slice().totalRows + 1}
				aria-colcount={COLUMNS.length}
				tabindex={0}
				onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
				onKeyDown={handleGridKeys}
			>
				<div class="blood-row blood-row--header" role="row" aria-rowindex={1}>
					<span class="blood-row__number" />
					{COLUMNS.map((name, col) => (
						<span class="blood-cell" role="columnheader">
							<b>{columnLetter(col)}</b> {name}
						</span>
					))}
				</div>
				<div class="blood-grid__spacer" style={{ height: `${slice().totalHeight}px` }}>
					<For each={slice().rows} keyed={(row) => row.rowId}>
						{(row) => (
							<div
								class="blood-row"
								role="row"
								aria-rowindex={row().row + 2}
								style={{
									transform: `translateY(${row().top}px)`,
									height: `${row().height}px`,
								}}
							>
								<span class="blood-row__number">{row().row + 1}</span>
								<For each={row().cells} keyed={false}>
									{(cell, col) => (
										<div
											role="gridcell"
											aria-selected={isSelected(row().rowId, col) ? "true" : "false"}
											class={[
												"blood-cell",
												{
													"blood-cell--selected": isSelected(row().rowId, col),
													"blood-cell--formula": cell().isFormula,
													"blood-cell--error": cell().kind === "error",
													"blood-cell--text": cell().kind === "text",
												},
											]}
											onClick={() => setSelection({ rowId: row().rowId, col })}
											onDblClick={() => {
												if (!cellEdit(row().rowId, col)) startCellEdit();
											}}
										>
											<Show when={cellEdit(row().rowId, col)} fallback={cellText(cell())}>
												{(active) => (
													<input
														ref={(element) => queueMicrotask(() => element.focus())}
														aria-label="Edit cell"
														spellcheck={false}
														value={active().draft}
														onInput={(event) => setDraft(event.currentTarget.value, true)}
														onKeyDown={handleEditorKeys}
														onBlur={commitOnBlur}
													/>
												)}
											</Show>
										</div>
									)}
								</For>
							</div>
						)}
					</For>
				</div>
			</div>

			<div class="blood-telemetry">
				<Show when={failure()}>{(message) => <span class="blood-error">{message()}</span>}</Show>
				<span title="WASM compile, 50,000-row load and formulas; excludes the download">
					boot + load <b>{formatDuration(bootMs)}</b>
				</span>
				<Show when={lastOperation()} fallback={<span>no edits yet</span>}>
					{(operation) => (
						<>
							<span>
								{operation().name} <b>{formatMeasured(operation().ms)}</b>
							</span>
							<span>
								dirtyCells{" "}
								<b>
									{operation().changes.truncated ? "all" : operation().changes.dirtyCells.length}
								</b>
							</span>
							<span>
								dirtyRows{" "}
								<b>
									{operation().changes.truncated ? "all" : operation().changes.dirtyRows.length}
								</b>
							</span>
							<span>
								structuralChanged <b>{String(operation().changes.structuralChanged)}</b>
							</span>
						</>
					)}
				</Show>
				<span>
					rev <b>{String(data.revision())}</b>
				</span>
				<span title="Engine read plus binary decode">
					readViewport <b>{formatMeasured(viewport().readMs)}</b>
				</span>
				<span>
					DOM rows{" "}
					<b>
						{slice().rows.length} / {slice().totalRows.toLocaleString("en-US")}
					</b>
				</span>
			</div>
		</div>
	);
}

// ── Demo ────────────────────────────────────────────────────

export default function BloodWasmDemo() {
	const [workbook, setWorkbook] = createSignal<Workbook | undefined>(undefined);
	const [bootError, setBootError] = createSignal<string | undefined>(undefined);
	const abort = new AbortController();
	let opened: Workbook | undefined;

	void Result.tryPromise({ try: () => openWorkbook(abort.signal), catch: toDemoError }).then(
		(result) => {
			if (Result.isError(result)) {
				if (!abort.signal.aborted) setBootError(result.error.message);
			} else if (abort.signal.aborted) {
				result.value.dispose();
			} else {
				opened = result.value;
				setWorkbook(opened);
			}
		},
	);

	onCleanup(() => {
		abort.abort();
		opened?.dispose();
	});

	return (
		<div class="blood-demo">
			<Switch
				fallback={
					<div class="blood-status" role="status">
						<span class="blood-spinner" aria-hidden="true" />
						Starting the Blood engine and loading 50,000 rows…
					</div>
				}
			>
				<Match when={bootError()}>
					{(message) => (
						<div class="blood-status blood-error" role="alert">
							The Blood engine could not start: {message()}
						</div>
					)}
				</Match>
				<Match when={workbook()}>{(ready) => <LiveGrid workbook={ready()} />}</Match>
			</Switch>
		</div>
	);
}
