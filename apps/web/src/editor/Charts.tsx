import { areaName, type Chart } from "@peculiarnewbie/sheet-core";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { ChartView } from "./ChartView";
import { type ChartData, readChart } from "./chartData";
import type { Controller } from "./controller";
import type { Rect } from "./geometry";
import { Icon } from "./Icon";

export const CHART_NAMES: Record<Chart["kind"], string> = {
	column: "Column chart",
	bar: "Bar chart",
	line: "Line chart",
	area: "Area chart",
	pie: "Pie chart",
	scatter: "Scatter chart",
};
/** Which sides of a chart a handle moves: -1 the left or top, 1 the right or bottom. */
export interface Handle {
	x: -1 | 0 | 1;
	y: -1 | 0 | 1;
}
const HANDLES = ([-1, 0, 1] as const)
	.flatMap((x) => ([-1, 0, 1] as const).map((y): Handle => ({ x, y })))
	.filter(({ x, y }) => x !== 0 || y !== 0);
const CURSORS = ["nesw-resize", "ew-resize", "nwse-resize"];
const place = (side: number) => `${(side + 1) * 50}%`;

/**
 * Reads the cells that charts show. Charts follow an edit a moment later, and the
 * longer reading them takes the less often they do, so that typing stays quick.
 */
export function createChartReader(c: Controller): (chart: Chart) => ChartData {
	const { session } = c;
	const [version, setVersion] = createSignal(0);
	const known = new Map<string, ChartData>();
	let cost = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	createEffect(session.version, () => {
		timer ??= setTimeout(
			() => {
				timer = undefined;
				known.clear();
				cost = 0;
				setVersion((value) => value + 1);
			},
			Math.min(2_000, cost * 4),
		);
	});
	onCleanup(() => clearTimeout(timer));
	return ({ kind, area, header, labels }) => {
		version();
		const sheet = c.sheet();
		const key = JSON.stringify([sheet, kind === "scatter", area, header, labels]);
		let data = known.get(key);
		if (!data) {
			const start = performance.now();
			data = readChart(
				session.book(),
				sheet,
				{ kind, header, labels, ...(area && { area }) },
				c.hiddenNow(),
			);
			cost += performance.now() - start;
			known.set(key, data);
		}
		return data;
	};
}

export function ChartFrame(props: {
	controller: Controller;
	chart: Chart;
	rect: Rect;
	read: (chart: Chart) => ChartData;
	/** Begins moving the chart, or its sides. */
	onDrag: (event: PointerEvent, chart: Chart, handle: Handle | undefined) => void;
	onMenu: (event: MouseEvent, chart: Chart) => void;
}) {
	const c = props.controller;
	const isSelected = () => c.chart()?.id === props.chart.id;
	const mayEdit = () => c.session.role() !== "viewer";
	const data = createMemo(() => props.read(props.chart));
	const about = () => {
		const { title, kind, area } = props.chart;
		return [title, CHART_NAMES[kind], area && `of ${areaName(area)}`].filter(Boolean).join(", ");
	};
	return (
		<figure
			class={{ chart: true, selected: isSelected() }}
			aria-label={about()}
			style={`left:${props.rect.left}px;top:${props.rect.top}px;width:${props.rect.width}px;height:${props.rect.height}px`}
			onPointerDown={(event) => {
				event.stopPropagation();
				if (event.button !== 0 || !mayEdit()) return;
				// The first touch only selects, so that charts don't get in the way of scrolling.
				if (event.pointerType !== "touch" || isSelected())
					props.onDrag(event, props.chart, undefined);
			}}
			onClick={(event) => {
				event.stopPropagation();
				if (mayEdit()) c.selectChart(props.chart.id);
			}}
			onDblClick={(event) => event.stopPropagation()}
			onContextMenu={(event) => {
				event.stopPropagation();
				event.preventDefault();
				if (mayEdit()) props.onMenu(event, props.chart);
			}}
		>
			<ChartView
				chart={props.chart}
				data={data()}
				width={props.rect.width}
				height={props.rect.height}
				text={(row, col) => c.session.book().displayText(c.sheetNow(), row, col)}
			/>
			<Show when={isSelected()}>
				<button
					type="button"
					class="tool chart-edit"
					title="Edit chart"
					aria-label="Edit chart"
					onPointerDown={(event) => event.stopPropagation()}
					onClick={(event) => {
						event.stopPropagation();
						c.editChart(props.chart.id);
					}}
				>
					<Icon name="edit" />
				</button>
				<For each={HANDLES}>
					{(handle) => (
						<div
							class="chart-handle"
							style={`left:${place(handle.x)};top:${place(handle.y)};cursor:${handle.x === 0 ? "ns-resize" : CURSORS[handle.x * handle.y + 1]}`}
							onPointerDown={(event) => {
								event.stopPropagation();
								if (event.button === 0) props.onDrag(event, props.chart, handle);
							}}
						/>
					)}
				</For>
			</Show>
		</figure>
	);
}
