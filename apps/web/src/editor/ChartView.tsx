import type { Chart } from "@peculiarnewbie/sheet-core";
import { createMemo, createSignal, For, Show } from "solid-js";
import type { ChartData } from "./chartData";
import { drawChart, LEGEND_HEIGHT, type Shape } from "./chartDrawing";

const TITLE_HEIGHT = 26;
const NOTE_HEIGHT = 16;
const PADDING = 12;

let pen: CanvasRenderingContext2D | null | undefined;
/** Matches .chart-view text in styles.css. */
function measure(text: string): number {
	if (pen === undefined) {
		pen = document.createElement("canvas").getContext("2d");
		if (pen) pen.font = "11px Inter, system-ui, sans-serif";
	}
	return pen?.measureText(text).width ?? text.length * 6;
}

const Shapes = (props: { shapes: Shape[] }) => (
	<For each={props.shapes}>
		{(shape) => (
			<path
				d={shape.path}
				fill={shape.fill ?? "none"}
				stroke={shape.stroke ?? "none"}
				stroke-width={shape.width ?? 2}
				stroke-linejoin="round"
				stroke-linecap={shape.width === 1 ? "butt" : "round"}
				opacity={shape.opacity ?? 1}
			/>
		)}
	</For>
);

export function ChartView(props: {
	chart: Chart;
	data: ChartData;
	width: number;
	height: number;
	/** What a cell shows. */
	text: (row: number, col: number) => string;
}) {
	const [pointer, setPointer] = createSignal<{ x: number; y: number } | undefined>(undefined);
	const top = () => PADDING + (props.chart.title ? TITLE_HEIGHT : 0);
	const width = () => props.width - 2 * PADDING;
	const height = () => props.height - top() - PADDING - (props.data.note ? NOTE_HEIGHT : 0);
	const drawing = createMemo(() => {
		if (props.data.series.length === 0) return undefined;
		const { kind, stacked } = props.chart;
		return drawChart({ kind, stacked }, props.data, width(), height(), measure);
	});
	const found = createMemo(() => {
		const at = pointer();
		const result = at && drawing()?.find(at.x, at.y);
		return result && { ...result, ...at };
	});
	const value = (entry: { series: { col: number }; point: number; share?: number }) => {
		const row = props.data.rows[entry.point];
		const share =
			entry.share === undefined
				? ""
				: entry.share.toLocaleString(props.data.locale.id, {
						style: "percent",
						maximumFractionDigits: 1,
					});
		return [row === undefined ? "" : props.text(row, entry.series.col), share]
			.filter(Boolean)
			.join(" · ");
	};
	const tipPlace = (x: number, y: number) => {
		const across = x < width() / 2 ? `left:${x + 14}px` : `right:${width() - x + 14}px`;
		const down = y < height() / 2 ? `top:${y}px` : `bottom:${height() - y}px`;
		return `${across};${down}`;
	};
	return (
		<div class="chart-view" style={`padding:${PADDING}px`}>
			<Show when={props.chart.title}>
				<div class="chart-title" title={props.chart.title}>
					{props.chart.title}
				</div>
			</Show>
			<Show
				when={drawing()}
				fallback={<p class="chart-empty">Choose cells with numbers to see them here.</p>}
			>
				{(scene) => (
					<div
						class="chart-plot"
						style={`width:${width()}px;height:${height()}px`}
						onPointerMove={(event) => {
							const { left, top: above } = event.currentTarget.getBoundingClientRect();
							setPointer({ x: event.clientX - left, y: event.clientY - above });
						}}
						onPointerLeave={() => setPointer(undefined)}
					>
						<Show when={scene().legend.length > 0}>
							<div class="chart-legend" style={`height:${LEGEND_HEIGHT}px`}>
								<For each={scene().legend}>
									{({ name, color }) => (
										<span title={name}>
											<i style={`background:${color}`} />
											{name}
										</span>
									)}
								</For>
							</div>
						</Show>
						<svg width={Math.max(0, width())} height={Math.max(0, height())} aria-hidden="true">
							<Shapes shapes={found()?.behind ?? []} />
							<Shapes shapes={scene().grid} />
							<Shapes shapes={scene().shapes} />
							<For each={scene().labels}>
								{({ x, y, text, anchor }) => (
									<text x={x} y={y} text-anchor={anchor}>
										{text}
									</text>
								)}
							</For>
							<Shapes shapes={found()?.marks ?? []} />
						</svg>
						<Show when={found()}>
							{(at) => (
								<div class="chart-tip" style={tipPlace(at().x, at().y)}>
									<Show when={at().heading}>
										<div>{at().heading}</div>
									</Show>
									<For each={at().values}>
										{(entry) => (
											<p>
												<i style={`background:${entry.series.color}`} />
												<b>{value(entry)}</b>
												{entry.name}
											</p>
										)}
									</For>
								</div>
							)}
						</Show>
					</div>
				)}
			</Show>
			<Show when={props.data.note}>
				<div class="chart-note">{props.data.note}</div>
			</Show>
		</div>
	);
}
