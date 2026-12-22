import type {
	Chart,
	ExtraOp,
	Filter,
	Message,
	Op,
	RemoveOp,
	SheetId,
	StructuralOp,
	Thread,
} from "./ops";
import { shiftArea, shiftCell, shiftSpan } from "./shift";

/** What a sheet holds besides cells. The engine knows nothing of these. */
export interface SheetExtras {
	readonly filter?: Filter;
	readonly charts: readonly Chart[];
	readonly threads: readonly Thread[];
}
export type Extras = Record<SheetId, SheetExtras>;

export const NO_EXTRAS: SheetExtras = { charts: [], threads: [] };

function withFilter({ charts, threads }: SheetExtras, filter: Filter | null | undefined) {
	return { ...(filter ? { filter } : {}), charts, threads };
}

function changeThread(
	extras: SheetExtras,
	id: string,
	change: (thread: Thread) => Thread,
): SheetExtras {
	const threads = extras.threads.map((thread) => (thread.id === id ? change(thread) : thread));
	return { ...extras, threads };
}

export function applyExtra(extras: SheetExtras, op: ExtraOp): SheetExtras {
	switch (op.t) {
		case "filter":
			return withFilter(extras, op.filter);
		case "chart": {
			const known = extras.charts.some(({ id }) => id === op.chart.id);
			const charts = known
				? extras.charts.map((chart) => (chart.id === op.chart.id ? op.chart : chart))
				: [...extras.charts, op.chart];
			return { ...extras, charts };
		}
		case "removeChart":
			return { ...extras, charts: extras.charts.filter(({ id }) => id !== op.id) };
		case "comment": {
			// Never replace what somebody else wrote.
			if (extras.threads.some(({ id }) => id === op.thread)) return extras;
			const thread: Thread = {
				id: op.thread,
				...(op.cell ? { cell: op.cell } : {}),
				resolved: false,
				messages: [op.message],
			};
			return { ...extras, threads: [...extras.threads, thread] };
		}
		case "reply":
			return changeThread(extras, op.thread, (thread) => ({
				...thread,
				resolved: false,
				messages: [...thread.messages, op.message],
			}));
		case "resolve":
			return changeThread(extras, op.thread, (thread) => ({ ...thread, resolved: op.resolved }));
		case "moveComment":
			return changeThread(extras, op.thread, (thread) => ({ ...thread, cell: op.cell }));
		case "removeComment":
			return { ...extras, threads: extras.threads.filter(({ id }) => id !== op.thread) };
	}
}

/** The operations that undo `op`. Comments are a conversation, which has no undo. */
export function invertExtra(before: SheetExtras, op: ExtraOp): Op[] {
	const { sheet } = op;
	switch (op.t) {
		case "filter":
			return [{ t: "filter", sheet, filter: before.filter ?? null }];
		case "chart":
		case "removeChart": {
			const id = op.t === "chart" ? op.chart.id : op.id;
			const chart = before.charts.find((entry) => entry.id === id);
			if (chart) return [{ t: "chart", sheet, chart }];
			return op.t === "chart" ? [{ t: "removeChart", sheet, id }] : [];
		}
		case "moveComment": {
			const cell = before.threads.find(({ id }) => id === op.thread)?.cell;
			return cell ? [{ t: "moveComment", sheet, thread: op.thread, cell }] : [];
		}
		default:
			return [];
	}
}

// ── Inserted and removed rows and columns ──────────────────────────────────

export function shiftFilter(filter: Filter, change: StructuralOp): Filter | undefined {
	const area = shiftArea(filter.area, change);
	if (!area || change.axis === "row") return area && { ...filter, area };
	const columns = filter.columns.flatMap((column) => {
		const span = shiftSpan({ from: column.col, to: column.col }, change);
		return span ? [{ ...column, col: span.from }] : [];
	});
	return { area, columns };
}

export function shiftChart(chart: Chart, change: StructuralOp): Chart {
	const { area: old, cell, ...rest } = chart;
	const area = old && shiftArea(old, change);
	// When the cell under its corner goes, the chart moves to what takes its place.
	const place = shiftCell(cell, change) ?? { ...cell, [change.axis]: change.at };
	return { ...rest, ...(area ? { area } : {}), cell: place };
}

function shiftThread(thread: Thread, change: StructuralOp): Thread {
	const { cell: old, ...rest } = thread;
	const cell = old && shiftCell(old, change);
	return cell ? { ...rest, cell } : rest;
}

export function shiftExtras(extras: SheetExtras, change: StructuralOp): SheetExtras {
	return withFilter(
		{
			charts: extras.charts.map((chart) => shiftChart(chart, change)),
			threads: extras.threads.map((thread) => shiftThread(thread, change)),
		},
		extras.filter && shiftFilter(extras.filter, change),
	);
}

/** What inserting the rows or columns again does not bring back by itself. */
export function repairExtras(before: SheetExtras, removal: RemoveOp): Op[] {
	const { sheet } = removal;
	const after = shiftExtras(shiftExtras(before, removal), { ...removal, t: "insert" });
	const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
	const charts = before.charts.filter(
		(chart) =>
			!same(
				shiftChart(chart, { ...removal, t: "insert", count: 0 }),
				after.charts.find(({ id }) => id === chart.id),
			),
	);
	const threads = before.threads.flatMap(({ id, cell }) =>
		cell && !after.threads.find((thread) => thread.id === id)?.cell ? [{ thread: id, cell }] : [],
	);
	return [
		...(before.filter && !same(before.filter, after.filter)
			? [{ t: "filter" as const, sheet, filter: before.filter }]
			: []),
		...charts.map((chart): Op => ({ t: "chart", sheet, chart })),
		...threads.map((moved): Op => ({ t: "moveComment", sheet, ...moved })),
	];
}

// ── Comments ───────────────────────────────────────────────────────────────

/**
 * Comments when an earlier version of a document comes back: `now` holds those made
 * so far, `then` where they were. People keep what they told each other since.
 */
export function keepThreads(then: Extras, now: Extras, sheets: readonly SheetId[]): Extras {
	const result: Extras = {};
	const orphans = Object.entries(now)
		.filter(([sheet]) => !sheets.includes(Number(sheet)))
		.flatMap(([, { threads }]) => threads.map(({ cell: _, ...thread }) => thread));
	for (const [index, sheet] of sheets.entries()) {
		const before = then[sheet] ?? NO_EXTRAS;
		// A sheet that is gone by now took its comments along; they return with it.
		const threads = (now[sheet]?.threads ?? before.threads).map((thread) => {
			const cell = before.threads.find(({ id }) => id === thread.id)?.cell;
			return cell ? { ...thread, cell } : thread;
		});
		result[sheet] = { ...before, threads: index === 0 ? [...threads, ...orphans] : threads };
	}
	return result;
}

/** Take over author and time as the server recorded them. */
export function confirmMessages(extras: SheetExtras, ops: readonly Op[]): SheetExtras {
	const confirmed = new Map<string, Message>();
	for (const op of ops) {
		if (op.t === "comment" || op.t === "reply") confirmed.set(op.message.id, op.message);
	}
	if (confirmed.size === 0) return extras;
	const threads = extras.threads.map((thread) => ({
		...thread,
		messages: thread.messages.map((message) => confirmed.get(message.id) ?? message),
	}));
	return { ...extras, threads };
}
