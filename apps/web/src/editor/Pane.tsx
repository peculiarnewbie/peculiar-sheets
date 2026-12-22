import {
	type Area,
	type CellRef,
	type Chart,
	columnName,
	type Peer,
} from "@peculiarnewbie/sheet-core";
import { createMemo, For, Show } from "solid-js";
import { type CellBox, cellBox } from "./boxes";
import { ChartFrame, type Handle } from "./Charts";
import type { ChartData } from "./chartData";
import type { Controller } from "./controller";
import { areaRect, type Rect } from "./geometry";
import { Icon } from "./Icon";

export interface Range {
	from: number;
	to: number;
}
/** One axis of a pane: which positions it shows, where, and how far it is scrolled. */
export interface Track {
	range: Range;
	offset: number;
	length: number;
	shift: number;
}

const OVERFLOW_COLUMNS = 4;
const span = ({ from, to }: Range) =>
	Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => from + index);

const sameTrack = (a: Track, b: Track) =>
	a.offset === b.offset &&
	a.length === b.length &&
	a.shift === b.shift &&
	a.range.from === b.range.from &&
	a.range.to === b.range.to;
const sameRange = (a: Range, b: Range) => a.from === b.from && a.to === b.to;

export const memoTrack = (compute: () => Track) => createMemo(compute, { equals: sameTrack });

interface PaneProps {
	controller: Controller;
	rows: Track;
	cols: Track;
	fillTarget: Area | undefined;
	onFillStart: (event: PointerEvent) => void;
	onFilter: (col: number, button: HTMLElement) => void;
	/** Charts with their places on the sheet. */
	charts: readonly { chart: Chart; rect: Rect }[];
	readChart: (chart: Chart) => ChartData;
	onChartDrag: (event: PointerEvent, chart: Chart, handle: Handle | undefined) => void;
	onChartMenu: (event: MouseEvent, chart: Chart) => void;
}

/** A rectangle of cells: the whole grid, or one part of it when rows or columns are frozen. */
export function Pane(props: PaneProps) {
	const c = props.controller;
	const { session } = c;
	const rowRange = createMemo(() => props.rows.range, { equals: sameRange });
	const colRange = createMemo(() => props.cols.range, { equals: sameRange });

	// While scrolling, only rows that come into view are read from the engine.
	const rowCache = createMemo(() => {
		session.version();
		const context = {
			book: session.book(),
			sheet: c.sheet(),
			rows: c.rows(),
			cols: c.cols(),
			merges: c.merges(),
		};
		const { from, to } = colRange();
		const known = new Map<number, CellBox[]>();
		return {
			context,
			row(row: number): CellBox[] {
				let boxes = known.get(row);
				if (!boxes) {
					boxes = [];
					if (context.rows.isHidden(row)) return boxes;
					for (let col = Math.max(1, from - OVERFLOW_COLUMNS); col <= to; col++) {
						const box = cellBox(context, row, col);
						if (box) boxes.push(box);
					}
					known.set(row, boxes);
				}
				return boxes;
			},
		};
	});
	const boxes = createMemo(() => {
		const { context, row } = rowCache();
		const { from, to } = rowRange();
		const result = span(rowRange()).flatMap(row);
		// Merged cells that begin above or left of what is shown, or in a hidden row.
		const left = Math.max(1, colRange().from - OVERFLOW_COLUMNS);
		for (const merge of context.merges) {
			const begins = merge.row >= from && merge.col >= left && !context.rows.isHidden(merge.row);
			const reaches = merge.row <= to && merge.row + merge.rows > from;
			const across = merge.col <= colRange().to && merge.col + merge.cols > left;
			const box = !begins && reaches && across && cellBox(context, merge.row, merge.col);
			if (box) result.push(box);
		}
		return result;
	});

	const at = (area: Area) => {
		const { left, top, width, height } = areaRect(area, c.rows(), c.cols());
		return `left:${left}px;top:${top}px;width:${width}px;height:${height}px`;
	};
	/** One cell, or all of a merged one. */
	const whole = ({ row, col }: CellRef): Area =>
		c.merges().find((entry) => entry.row === row && entry.col === col) ?? {
			row,
			col,
			rows: 1,
			cols: 1,
		};
	const active = createMemo(() => whole(c.selection().anchor));
	/** Not outlined while typing, where it would look like part of the formula. */
	const copied = createMemo(() => {
		const cells = c.copied();
		return cells?.sheet === c.sheet() && !c.editing() ? cells : undefined;
	});
	const references = createMemo(() => {
		const current = c.currentReference()?.place;
		const places = new Set(c.references().map((reference) => reference.place));
		return [...places].flatMap((place) => {
			if (place.sheet !== c.sheet()) return [];
			const area = place.area.rows * place.area.cols === 1 ? whole(place.area) : place.area;
			const { width, height } = areaRect(area, c.rows(), c.cols());
			// Hidden rows, and cells past the end of what the grid shows.
			if (width === 0 || height === 0) return [];
			return [{ area, color: place.color, isCurrent: place === current }];
		});
	});
	const found = createMemo(() => {
		const { from, to } = rowRange();
		return c
			.found()
			.filter(
				({ sheet, row, col }) =>
					sheet === c.sheet() &&
					row >= from &&
					row <= to &&
					col >= colRange().from &&
					col <= colRange().to,
			);
	});
	/** Columns of the filter whose headings are in this pane. */
	const headings = createMemo(() => {
		const area = c.filter()?.area;
		if (!area || area.row < rowRange().from || area.row > rowRange().to) return [];
		return span({
			from: Math.max(area.col, colRange().from),
			to: Math.min(area.col + area.cols - 1, colRange().to),
		}).filter((col) => !c.cols().isHidden(col));
	});
	const comments = createMemo(() => {
		const { from, to } = rowRange();
		const cells = c.threads().flatMap(({ cell, resolved }) => {
			const isShown =
				cell &&
				!resolved &&
				cell.row >= from &&
				cell.row <= to &&
				cell.col >= colRange().from &&
				cell.col <= colRange().to &&
				!c.rows().isHidden(cell.row) &&
				!c.cols().isHidden(cell.col);
			return isShown ? [cell] : [];
		});
		return cells;
	});
	/** A chart that reaches across frozen rows or columns is drawn in several panes. */
	const charts = createMemo(() => {
		const { rows, cols } = props;
		const touches = (start: number, size: number, track: Track) =>
			start < track.shift + track.length && start + size > track.shift;
		return props.charts.filter(
			({ rect }) => touches(rect.top, rect.height, rows) && touches(rect.left, rect.width, cols),
		);
	});
	const isRange = () => c.area().rows !== active().rows || c.area().cols !== active().cols;
	const cursors = createMemo(() =>
		session
			.peers()
			.flatMap((peer) =>
				peer.cursor?.sheet === c.sheet() ? [{ peer, area: peer.cursor.area }] : [],
			),
	);

	return (
		<div
			class="pane"
			style={`left:${props.cols.offset}px;top:${props.rows.offset}px;width:${props.cols.length}px;height:${props.rows.length}px`}
		>
			<div
				class="layer"
				style={`transform:translate(${-props.cols.shift}px,${-props.rows.shift}px)`}
			>
				<For each={span(rowRange()).filter((row) => !c.rows().isHidden(row))}>
					{(row) => (
						<div
							class="line-row"
							style={`top:${c.rows().end(row) - 1}px;width:${c.cols().total}px`}
						/>
					)}
				</For>
				<For each={span(colRange()).filter((col) => !c.cols().isHidden(col))}>
					{(col) => (
						<div
							class="line-col"
							style={`left:${c.cols().end(col) - 1}px;height:${c.rows().total}px`}
						/>
					)}
				</For>
				<For each={boxes()} keyed={(box) => box.key}>
					{(box) => (
						<div class={box().class} style={box().css} data-cell={cellLabel(box().key)}>
							{box().text}
						</div>
					)}
				</For>
				<For each={found()}>
					{(match) => <div class="found" style={at({ ...match, rows: 1, cols: 1 })} />}
				</For>
				<For each={comments()}>
					{(cell) => (
						<div
							class="comment-mark"
							style={`left:${c.cols().end(cell.col) - 9}px;top:${c.rows().start(cell.row)}px`}
						/>
					)}
				</For>
				<For each={headings()}>
					{(col) => {
						const isActive = () => c.filter()?.columns.some((column) => column.col === col);
						return (
							<button
								type="button"
								class={{ "filter-button": true, on: Boolean(isActive()) }}
								style={`left:${c.cols().end(col) - 20}px;top:${c.rows().end(c.filter()?.area.row ?? 1) - 20}px`}
								aria-label={`Filter column ${columnName(col)}`}
								aria-haspopup="dialog"
								disabled={session.role() === "viewer"}
								onPointerDown={(event) => event.stopPropagation()}
								onClick={(event) => {
									event.stopPropagation();
									props.onFilter(col, event.currentTarget);
								}}
							>
								<Icon name={isActive() ? "filter" : "down"} />
							</button>
						);
					}}
				</For>
				<Show when={isRange()}>
					<div class="selected" style={at(c.area())} />
				</Show>
				<For each={cursors()} keyed={(entry) => entry.peer.id}>
					{(entry) => <PeerCursor peer={entry().peer} style={at(entry().area)} />}
				</For>
				<Show when={copied()}>{(cells) => <div class="copied" style={at(cells().area)} />}</Show>
				<Show when={!c.editing()}>
					<div class="active" style={at(active())} />
					<Show when={session.role() !== "viewer"}>
						<div
							class="fill-handle"
							style={`left:${c.cols().end(c.area().col + c.area().cols - 1)}px;top:${c.rows().end(c.area().row + c.area().rows - 1)}px`}
							onPointerDown={(event) => props.onFillStart(event)}
						/>
					</Show>
				</Show>
				<Show when={props.fillTarget}>
					{(target) => <div class="copied" style={at(target())} />}
				</Show>
				<For each={references()}>
					{({ area, color, isCurrent }) => (
						<div
							class={{ reference: true, current: isCurrent }}
							style={`${at(area)};--reference:${color}`}
						/>
					)}
				</For>
				<For each={charts()} keyed={({ chart }) => chart.id}>
					{(entry) => (
						<ChartFrame
							controller={c}
							chart={entry().chart}
							rect={entry().rect}
							read={props.readChart}
							onDrag={props.onChartDrag}
							onMenu={props.onChartMenu}
						/>
					)}
				</For>
			</div>
		</div>
	);
}

const cellLabel = (key: number) => `${columnName(key % 20_000)}${Math.floor(key / 20_000)}`;

function PeerCursor(props: { peer: Peer; style: string }) {
	return (
		<div class="peer" style={`${props.style};--peer:${props.peer.color}`}>
			<span>{props.peer.name}</span>
		</div>
	);
}
