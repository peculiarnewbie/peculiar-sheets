import {
	type Chart,
	DEFAULT_LOCALE,
	describeMoment,
	type Locale,
} from "@peculiarnewbie/sheet-core";
import { type ChartData, type Series, seriesColor } from "./chartData";

/** Where everything in a chart goes, worked out without a browser. */
export interface Drawing {
	/** Hairlines to read values by, and the darker line that marks begin on. */
	grid: Shape[];
	shapes: Shape[];
	labels: Label[];
	/** Series that need a legend, because nothing in the chart names them. */
	legend: Series[];
	/** What is under the pointer. */
	find(x: number, y: number): Found | undefined;
}
export interface Shape {
	path: string;
	fill?: string;
	/** Drawn 2px wide unless `width` says otherwise. */
	stroke?: string;
	width?: number;
	opacity?: number;
}
export interface Label {
	x: number;
	y: number;
	text: string;
	anchor: "start" | "middle" | "end";
}
export interface Found {
	heading: string;
	values: { series: Series; name: string; point: number; share?: number }[];
	/** Drawn while the pointer is there, behind and in front of everything else. */
	behind?: Shape[];
	marks: Shape[];
}
export type Measure = (text: string) => number;

export const LEGEND_HEIGHT = 22;
const SURFACE = "#ffffff";
const HAIRLINE = "#e4e6ec";
const BASELINE = "#a9afbd";
const TEXT_HEIGHT = 14;
const MAX_BAR = 24;
const GAP = 2;
const DOT = 4;
const MAX_SLICES = 6;

interface Frame {
	left: number;
	top: number;
	width: number;
	height: number;
}
interface Scale {
	ticks: number[];
	/** 0 at the smallest tick, 1 at the largest. */
	at(value: number): number;
}

const round = (value: number) => Math.round(value * 10) / 10;
const present = (values: readonly (number | undefined)[]) =>
	values.filter((value) => value !== undefined);

export function drawChart(
	chart: Pick<Chart, "kind" | "stacked">,
	data: ChartData,
	width: number,
	height: number,
	measure: Measure,
): Drawing {
	if (chart.kind === "pie") return drawPie(data, width, height, measure);
	const below = { left: 0, top: LEGEND_HEIGHT, width, height: height - LEGEND_HEIGHT };
	if (chart.kind === "scatter") {
		const needsLegend = data.series.length > 1;
		return drawDots(data, needsLegend ? below : { left: 0, top: 0, width, height }, measure);
	}
	if (data.series.length > 1) {
		const named = chart.kind === "line" ? endLabels(data, width, height, measure) : undefined;
		if (!named) return drawSeries(chart, data, below, measure, undefined);
		return drawSeries(chart, data, { left: 0, top: 0, width, height }, measure, named);
	}
	return drawSeries(chart, data, { left: 0, top: 0, width, height }, measure, undefined);
}

// ── Scales ─────────────────────────────────────────────────────────────────

/** Round numbers that cover the values, about `wanted` steps apart. */
export function niceTicks(from: number, to: number, wanted: number): number[] {
	const high = to > from ? to : from + (Math.abs(from) || 1);
	const rough = (high - from) / Math.max(1, wanted);
	const power = 10 ** Math.floor(Math.log10(rough));
	const step = ([1, 2, 2.5, 5].find((factor) => factor * power >= rough) ?? 10) * power;
	const first = Math.floor(from / step + 1e-9);
	const last = Math.ceil(high / step - 1e-9);
	return Array.from({ length: last - first + 1 }, (_, index) =>
		Number(((first + index) * step).toPrecision(12)),
	);
}

function createScale(low: number, high: number, length: number, perTick: number): Scale {
	const ticks = niceTicks(low, high, Math.floor(length / perTick));
	const [first = 0] = ticks;
	const span = (ticks.at(-1) ?? 1) - first;
	return { ticks, at: (value) => (value - first) / span };
}

/** What a cell shows next to its digits, such as "$" or "kg". */
const UNIT_BEFORE = /^[-(]?\s*((?:\p{Sc}|\p{L}){1,3}[./]?\s?)(?=\d)/u;
const UNIT_AFTER = /\d(\s?(?:\p{Sc}|\p{L}){1,3}\.?)\)?$/u;

/** Writes the numbers on an axis the way the cells show them, but shorter. */
export function tickText(
	ticks: readonly number[],
	sample: string,
	locale = DEFAULT_LOCALE,
): (value: number) => string {
	const step = Math.abs((ticks[1] ?? 1) - (ticks[0] ?? 0));
	const largest = Math.max(...ticks.map(Math.abs));
	const decimals = Math.min(12, Math.max(0, 1 - Math.floor(Math.log10(step))));
	const isPercent = sample.trim().endsWith("%");
	const before = UNIT_BEFORE.exec(sample.trim())?.[1] ?? "";
	const after = before ? "" : (UNIT_AFTER.exec(sample.trim())?.[1] ?? "");
	const format = new Intl.NumberFormat(locale, {
		...(isPercent
			? { style: "percent", maximumFractionDigits: Math.max(0, decimals - 2) }
			: largest >= 10_000
				? { notation: "compact", maximumFractionDigits: 2 }
				: { maximumFractionDigits: decimals }),
	});
	return (value) => (value < 0 ? "-" : "") + before + format.format(Math.abs(value)) + after;
}

/** A spreadsheet's day number as a date. */
function dayText(value: number, locale: Locale): string {
	if (locale.id !== DEFAULT_LOCALE) return describeMoment(Math.floor(value), locale);
	return new Date((value - 25_569) * 86_400_000).toISOString().slice(0, 10);
}

export function shorten(text: string, width: number, measure: Measure): string {
	const line = text.replaceAll("\n", " ");
	if (measure(line) <= width) return line;
	const chars = Array.from(line);
	let low = 0;
	let high = chars.length;
	while (low < high) {
		const middle = (low + high + 1) >> 1;
		if (measure(`${chars.slice(0, middle).join("")}…`) <= width) low = middle;
		else high = middle - 1;
	}
	return low === 0 ? "" : `${chars.slice(0, low).join("").trimEnd()}…`;
}

// ── Columns, bars, lines and areas ─────────────────────────────────────────

/** Where each value begins and ends; stacked values continue where the last one ended. */
function spans(data: ChartData, stacked: boolean): (readonly [number, number] | undefined)[][] {
	const up = data.rows.map(() => 0);
	const down = data.rows.map(() => 0);
	return data.series.map(({ values }) =>
		values.map((value, point) => {
			if (value === undefined) return undefined;
			if (!stacked) return [0, value];
			const totals = value < 0 ? down : up;
			const from = totals[point] ?? 0;
			totals[point] = from + value;
			return [from, from + value];
		}),
	);
}

/** Names for the right end of each line, if every line gets there well apart from the others. */
function endLabels(data: ChartData, width: number, height: number, measure: Measure) {
	const ends = data.series.map(({ name, values }) => ({ name, value: values.at(-1) }));
	if (ends.length > 4 || width < 260) return undefined;
	const all = present(data.series.flatMap(({ values }) => values));
	const reach = Math.max(...all, 0) - Math.min(...all, 0);
	const sorted = present(ends.map(({ value }) => value)).sort((a, b) => a - b);
	if (sorted.length < ends.length) return undefined;
	const apart = ((TEXT_HEIGHT + 2) / Math.max(1, height - 50)) * reach;
	if (sorted.some((value, index) => index > 0 && value - (sorted[index - 1] ?? 0) < apart)) {
		return undefined;
	}
	const texts = ends.map(({ name }) => shorten(name, width * 0.25, measure));
	return { texts, width: Math.max(...texts.map(measure)) + 10 };
}

function drawSeries(
	chart: Pick<Chart, "kind" | "stacked">,
	data: ChartData,
	space: Frame,
	measure: Measure,
	named: { texts: string[]; width: number } | undefined,
): Drawing {
	const { series, labels: names } = data;
	const isBar = chart.kind === "bar";
	const isLine = chart.kind === "line";
	const isSolid = isBar || chart.kind === "column";
	const placed = spans(data, chart.stacked && !isLine);
	const ends = placed.flat().flatMap((span) => span ?? []);
	const low = Math.min(...(isLine ? present(series.flatMap(({ values }) => values)) : ends));
	const high = Math.max(...(isLine ? present(series.flatMap(({ values }) => values)) : ends));
	// Bars mean nothing without zero. Lines far away from it may do without.
	const isFar = isLine && (low > 0 ? low > high / 2 : high < low / 2);
	const [from, to] = isFar ? [low, high] : [Math.min(0, low), Math.max(0, high)];

	const widest = Math.max(0, ...names.map(measure));
	const bottom = isBar ? TEXT_HEIGHT + 6 : TEXT_HEIGHT + 8;
	const along = isBar ? space.width - 30 : space.height - bottom - 6;
	const scale = createScale(from, to, along, isBar ? 80 : 44);
	const tick = tickText(scale.ticks, data.sample, data.locale.id);
	const side = isBar
		? Math.min(widest, space.width * 0.35) + 8
		: Math.max(...scale.ticks.map((value) => measure(tick(value)))) + 8;
	const lastTick = isBar ? measure(tick(scale.ticks.at(-1) ?? 0)) / 2 : 4;
	const plot: Frame = {
		left: space.left + side,
		top: space.top + 6,
		width: Math.max(20, space.width - side - Math.max(lastTick, named?.width ?? 0)),
		height: Math.max(20, space.height - bottom - 6),
	};
	const right = plot.left + plot.width;
	const floor = plot.top + plot.height;

	/** Pixels along the axis of values. */
	const value = (amount: number) =>
		isBar ? plot.left + scale.at(amount) * plot.width : floor - scale.at(amount) * plot.height;
	/** Pixels along the axis of points: each has a slot of the same size. */
	const slot = (isBar ? plot.height : plot.width) / Math.max(1, names.length);
	const start = isBar ? plot.top : plot.left;
	const centre = (point: number) => start + (point + 0.5) * slot;

	const labels: Label[] = [];
	const grid: Shape[] = [];
	for (const amount of scale.ticks) {
		const at = round(value(amount));
		const path = isBar ? `M${at} ${plot.top}V${floor}` : `M${plot.left} ${at}H${round(right)}`;
		grid.push({ path, stroke: amount === 0 ? BASELINE : HAIRLINE, width: 1 });
		labels.push(
			isBar
				? { x: at, y: floor + TEXT_HEIGHT + 2, text: tick(amount), anchor: "middle" }
				: { x: plot.left - 8, y: at + 4, text: tick(amount), anchor: "end" },
		);
	}
	const every = isBar
		? Math.ceil(TEXT_HEIGHT / slot)
		: Math.max(1, Math.ceil((Math.min(widest, 80) + 10) / slot));
	for (let point = 0; point < names.length; point += every) {
		const text = names[point] ?? "";
		labels.push(
			isBar
				? {
						x: plot.left - 8,
						y: centre(point) + 4,
						text: shorten(text, side - 8, measure),
						anchor: "end",
					}
				: {
						x: centre(point),
						y: floor + TEXT_HEIGHT + 4,
						text: shorten(text, every * slot - 8, measure),
						anchor: "middle",
					},
		);
	}

	const shapes: Shape[] = [];
	if (isSolid) {
		const lanes = chart.stacked ? 1 : series.length;
		const gap = slot / lanes > 8 ? GAP : 0;
		const room = slot * (slot > 6 ? 0.76 : 0.9);
		const thick = Math.max(0.5, Math.min(MAX_BAR, (room - gap * (lanes - 1)) / lanes));
		const group = thick * lanes + gap * (lanes - 1);
		series.forEach(({ color }, index) => {
			const path = placed[index]?.map((span, point) => {
				if (!span || span[0] === span[1]) return "";
				const lane = chart.stacked ? 0 : index;
				const across = centre(point) - group / 2 + lane * (thick + gap);
				const isOutermost = !placed.some(
					(other, later) => later > index && chart.stacked && other[point]?.[0] === span[1],
				);
				const base = value(span[0]);
				const end = value(span[1]);
				const inner = chart.stacked && span[0] !== 0 && Math.abs(end - base) > 2 * GAP;
				return bar(
					isBar,
					across,
					thick,
					inner ? base + Math.sign(end - base) * GAP : base,
					Math.abs(end - base) < 1 ? base + (Math.sign(end - base) || 1) : end,
					isOutermost,
				);
			});
			shapes.push({ path: path?.join("") ?? "", fill: color });
		});
	} else {
		const lines: Shape[] = [];
		series.forEach(({ color }, index) => {
			const span = placed[index] ?? [];
			const { line, fill, lone } = trace(span, centre, value);
			if (!isLine) shapes.push({ path: fill, fill: color, opacity: chart.stacked ? 0.25 : 0.1 });
			lines.push({ path: line, stroke: color }, { path: lone, fill: color });
		});
		shapes.push(...lines);
	}
	if (named) {
		series.forEach(({ values }, index) => {
			const y = value(values.at(-1) ?? 0) + 4;
			labels.push({ x: right + 6, y, text: named.texts[index] ?? "", anchor: "start" });
		});
	}

	return {
		grid,
		shapes,
		labels,
		legend: series.length > 1 && !named ? series : [],
		find(x, y) {
			const isInside = x >= plot.left && x <= right && y >= plot.top && y <= floor;
			const point = Math.floor(((isBar ? y : x) - start) / slot);
			if (!isInside || point < 0 || point >= names.length) return undefined;
			const values = series.flatMap((entry) =>
				entry.values[point] === undefined ? [] : [{ series: entry, name: entry.name, point }],
			);
			const at = round(centre(point));
			const band = isBar
				? `M${plot.left} ${at - slot / 2}H${right}v${slot}H${plot.left}Z`
				: `M${at - slot / 2} ${plot.top}h${slot}V${floor}h${-slot}Z`;
			const heading = names[point] ?? "";
			if (isSolid) {
				const behind = [{ path: band, fill: "#1f2330", opacity: 0.06 }];
				return { heading, values, behind, marks: [] };
			}
			const marks = [
				{ path: `M${at} ${plot.top}V${floor}`, stroke: BASELINE, width: 1 },
				...series.flatMap(({ color }, index) => {
					const span = placed[index]?.[point];
					return span ? dot(at, value(span[1]), color) : [];
				}),
			];
			return { heading, values, marks };
		},
	};
}

/** A bar with a rounded far end. `from` and `to` run along its length. */
function bar(
	isLying: boolean,
	across: number,
	thick: number,
	from: number,
	to: number,
	isRounded: boolean,
): string {
	const corner = isRounded ? Math.min(4, thick / 2, Math.abs(to - from)) : 0;
	const before = to - Math.sign(to - from) * corner;
	const at = (along: number, side: number) =>
		isLying ? `${round(along)} ${round(side)}` : `${round(side)} ${round(along)}`;
	const far = across + thick;
	return `M${at(from, across)}L${at(before, across)}Q${at(to, across)} ${at(to, across + corner)}L${at(to, far - corner)}Q${at(to, far)} ${at(before, far)}L${at(from, far)}Z`;
}

/** A line that breaks where values are missing, and the area below it. */
function trace(
	spans: readonly (readonly [number, number] | undefined)[],
	x: (point: number) => number,
	y: (value: number) => number,
): { line: string; fill: string; lone: string } {
	let line = "";
	let fill = "";
	let lone = "";
	let run: { top: string; bottom: string }[] = [];
	const finish = () => {
		const tops = run.map(({ top }) => top).join("L");
		if (run.length > 1) {
			line += `M${tops}`;
			const bottoms = run.map(({ bottom }) => bottom).reverse();
			fill += `M${tops}L${bottoms.join("L")}Z`;
		} else if (run.length === 1) lone += disc(...lonePoint);
		run = [];
	};
	let lonePoint: [number, number] = [0, 0];
	spans.forEach((span, point) => {
		if (!span) finish();
		else {
			const across = round(x(point));
			lonePoint = [across, round(y(span[1]))];
			run.push({ top: `${across} ${lonePoint[1]}`, bottom: `${across} ${round(y(span[0]))}` });
		}
	});
	finish();
	return { line, fill, lone };
}

const disc = (x: number, y: number) =>
	`M${round(x - DOT)} ${round(y)}a${DOT} ${DOT} 0 1 0 ${2 * DOT} 0a${DOT} ${DOT} 0 1 0 ${-2 * DOT} 0Z`;
/** With a ring in the colour of the page, so that dots on top of each other stay apart. */
const dot = (x: number, y: number, color: string): Shape[] => [
	{ path: disc(x, y), fill: color, stroke: SURFACE },
];

// ── Scatter ────────────────────────────────────────────────────────────────

function drawDots(data: ChartData, space: Frame, measure: Measure): Drawing {
	const { series, across } = data;
	const xs = present(across);
	const ys = present(series.flatMap(({ values }) => values));
	const reach = (values: readonly number[]): [number, number] => {
		const low = Math.min(...values);
		const high = Math.max(...values);
		// Leave zero out when it would squeeze the dots into a corner.
		if (low > 0 && low < high / 2) return [0, high];
		return high < 0 && high > low / 2 ? [low, 0] : [low, high];
	};
	const down = createScale(...reach(ys), space.height - 34, 44);
	const tickY = tickText(down.ticks, data.sample, data.locale.id);
	const side = Math.max(...down.ticks.map((value) => measure(tickY(value)))) + 8;
	const width = Math.max(20, space.width - side - 16);
	const wide = createScale(
		...(data.acrossIsDate ? ([Math.min(...xs), Math.max(...xs)] as const) : reach(xs)),
		width,
		90,
	);
	const tickX = data.acrossIsDate
		? (value: number) => dayText(value, data.locale)
		: tickText(wide.ticks, "", data.locale.id);
	const plot = {
		left: space.left + side,
		top: space.top + 8,
		width,
		height: Math.max(20, space.height - 34),
	};
	const floor = plot.top + plot.height;
	const x = (value: number) => plot.left + wide.at(value) * plot.width;
	const y = (value: number) => floor - down.at(value) * plot.height;
	const dots = series.flatMap((entry) =>
		entry.values.flatMap((value, point) => {
			const place = across[point];
			return value === undefined || place === undefined
				? []
				: [{ series: entry, point, x: x(place), y: y(value) }];
		}),
	);
	return {
		grid: [
			...down.ticks.map((value) => ({
				path: `M${plot.left} ${round(y(value))}h${round(plot.width)}`,
				stroke: value === 0 ? BASELINE : HAIRLINE,
				width: 1,
			})),
			...wide.ticks.map((value) => ({
				path: `M${round(x(value))} ${plot.top}V${floor}`,
				stroke: value === 0 ? BASELINE : HAIRLINE,
				width: 1,
			})),
		],
		shapes: series.map((entry) => ({
			path: dots
				.filter((candidate) => candidate.series === entry)
				.map((candidate) => disc(candidate.x, candidate.y))
				.join(""),
			fill: entry.color,
			stroke: SURFACE,
			width: 1,
		})),
		labels: [
			...down.ticks.map((value) => ({
				...{ x: plot.left - 8, y: y(value) + 4, text: tickY(value), anchor: "end" as const },
			})),
			...wide.ticks.map((value) => ({
				...{ x: x(value), y: floor + 18, text: tickX(value), anchor: "middle" as const },
			})),
		],
		legend: series.length > 1 ? series : [],
		find(left, top) {
			let nearest = dots[0];
			const distance = (candidate: { x: number; y: number }) =>
				Math.hypot(candidate.x - left, candidate.y - top);
			for (const candidate of dots) {
				if (nearest && distance(candidate) < distance(nearest)) nearest = candidate;
			}
			if (!nearest || distance(nearest) > 24) return undefined;
			const { series: entry, point } = nearest;
			return {
				heading: data.labels[point] ?? "",
				values: [{ series: entry, name: entry.name, point }],
				marks: dot(nearest.x, nearest.y, entry.color),
			};
		},
	};
}

// ── Pie ────────────────────────────────────────────────────────────────────

function drawPie(data: ChartData, width: number, height: number, measure: Measure): Drawing {
	const [first] = data.series;
	const whole = (first?.values ?? []).flatMap((value, point) =>
		value !== undefined && value > 0 ? [{ point, value, name: data.labels[point] ?? "" }] : [],
	);
	const total = whole.reduce((sum, { value }) => sum + value, 0);
	if (!first || total === 0) {
		return { grid: [], shapes: [], labels: [], legend: [], find: () => undefined };
	}
	// Small slices are impossible to compare, so everything past the largest becomes one.
	const largest = whole.toSorted((a, b) => b.value - a.value).slice(0, MAX_SLICES - 1);
	const kept =
		whole.length <= MAX_SLICES ? whole : whole.filter((entry) => largest.includes(entry));
	const others = whole.length - kept.length;
	const rest = total - kept.reduce((sum, { value }) => sum + value, 0);
	const parts = [
		...kept.map((entry, index) => ({ ...entry, color: seriesColor(index) })),
		...(others > 0
			? [{ point: -1, value: rest, name: `${others} others`, color: seriesColor(-1) }]
			: []),
	];
	const percent = new Intl.NumberFormat(data.locale.id, {
		style: "percent",
		maximumFractionDigits: 1,
	});
	const room = Math.min(130, width * 0.3);
	const radius = Math.max(10, Math.min(height / 2 - 14, width / 2 - room - 14));
	const x = width / 2;
	const y = height / 2;
	let angle = -Math.PI / 2;
	const slices = parts.map((part) => {
		const from = angle;
		angle += (part.value / total) * 2 * Math.PI;
		return { ...part, from, to: angle, share: part.value / total };
	});
	const at = (turn: number, distance: number) =>
		`${round(x + Math.cos(turn) * distance)} ${round(y + Math.sin(turn) * distance)}`;
	const wedge = ({ from, to }: { from: number; to: number }) =>
		to - from > 2 * Math.PI - 1e-6
			? `M${x - radius} ${y}a${radius} ${radius} 0 1 0 ${2 * radius} 0a${radius} ${radius} 0 1 0 ${-2 * radius} 0Z`
			: `M${x} ${y}L${at(from, radius)}A${radius} ${radius} 0 ${to - from > Math.PI ? 1 : 0} 1 ${at(to, radius)}Z`;

	const labels = [1, -1].flatMap((side) => {
		const here = slices.flatMap((slice) => {
			const turn = (slice.from + slice.to) / 2;
			return Math.cos(turn) >= 0 === side > 0 ? [{ ...slice, turn }] : [];
		});
		const wanted = here.map(({ turn }) => y + Math.sin(turn) * (radius + 12) + 4);
		return spread(wanted, TEXT_HEIGHT + 1, TEXT_HEIGHT, height - 4).map((top, index): Label => {
			const { name = "", share = 0 } = here[index] ?? {};
			// Follow the circle, so that a label moved up or down does not end up on it.
			const lean = Math.min(1, Math.abs(top - 4 - y) / (radius + 12));
			const reach = Math.sqrt(1 - lean * lean) * (radius + 12);
			const left = x + side * Math.max(reach, 6);
			const number = ` ${percent.format(share)}`;
			const space = (side > 0 ? width - left : left) - measure(number) - 2;
			return {
				x: left,
				y: top,
				text: shorten(name, space, measure) + number,
				anchor: side > 0 ? "start" : "end",
			};
		});
	});
	return {
		grid: [],
		shapes: slices.map((slice) => ({ path: wedge(slice), fill: slice.color, stroke: SURFACE })),
		labels,
		legend: [],
		find(left, top) {
			if (Math.hypot(left - x, top - y) > radius) return undefined;
			let turn = Math.atan2(top - y, left - x);
			if (turn < -Math.PI / 2) turn += 2 * Math.PI;
			const slice = slices.find(({ from, to }) => turn >= from && turn < to) ?? slices.at(-1);
			if (!slice) return undefined;
			const series = { ...first, color: slice.color };
			return {
				heading: slice.name,
				values: [{ series, name: first.name, point: slice.point, share: slice.share }],
				marks: [{ path: wedge(slice), fill: SURFACE, opacity: 0.25 }],
			};
		},
	};
}

/** Move positions apart until no two are closer than `gap`, keeping their order. */
export function spread(
	wanted: readonly number[],
	gap: number,
	low: number,
	high: number,
): number[] {
	const order = wanted.map((_, index) => index).sort((a, b) => (wanted[a] ?? 0) - (wanted[b] ?? 0));
	const result = [...wanted];
	let limit = low;
	for (const index of order) {
		result[index] = Math.max(result[index] ?? 0, limit);
		limit = (result[index] ?? 0) + gap;
	}
	limit = high;
	for (const index of order.reverse()) {
		result[index] = Math.min(result[index] ?? 0, limit);
		limit = (result[index] ?? 0) - gap;
	}
	return result;
}
