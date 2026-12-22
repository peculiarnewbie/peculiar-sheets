import type { Chart, SheetId } from "@peculiarnewbie/sheet-core";
import { CHART_KINDS } from "@peculiarnewbie/sheet-core";
import { createSignal, For, Show } from "solid-js";
import { CHART_NAMES } from "./Charts";
import type { Controller } from "./controller";
import { areaName, parseArea } from "./geometry";
import { Icon } from "./Icon";

/** Everything about one chart that can't be done with the pointer. */
export function ChartPanel(props: {
	controller: Controller;
	sheet: SheetId;
	chart: Chart;
	close: () => void;
}) {
	const c = props.controller;
	const [problem, setProblem] = createSignal("");
	const change = (next: Partial<Chart>) => {
		setProblem("");
		c.changeChart(props.sheet, props.chart.id, next);
	};
	const stacks = () => ["column", "bar", "area"].includes(props.chart.kind);
	const check = (key: "header" | "labels" | "stacked", label: string) => (
		<label class="check">
			<input
				type="checkbox"
				checked={props.chart[key]}
				onChange={(event) => change({ [key]: event.currentTarget.checked })}
			/>
			{label}
		</label>
	);
	return (
		<aside class="side-panel" aria-label="Chart">
			<header>
				<h2>Chart</h2>
				<button class="tool" type="button" aria-label="Close" onClick={() => props.close()}>
					✕
				</button>
			</header>
			<div class="panel-body chart-form">
				<div class="chart-kinds" role="group" aria-label="Type">
					<For each={CHART_KINDS}>
						{(kind) => (
							<button
								type="button"
								class={{ tool: true, pressed: props.chart.kind === kind }}
								title={CHART_NAMES[kind]}
								aria-label={CHART_NAMES[kind]}
								aria-pressed={props.chart.kind === kind ? "true" : "false"}
								onClick={() => change({ kind })}
							>
								<Icon name={kind} />
							</button>
						)}
					</For>
				</div>
				<label class="chart-field">
					Title
					<input
						maxlength="200"
						value={props.chart.title}
						onChange={(event) => change({ title: event.currentTarget.value.trim() })}
					/>
				</label>
				<label class="chart-field">
					Cells
					<input
						spellcheck={false}
						value={props.chart.area ? areaName(props.chart.area) : ""}
						onChange={(event) => {
							const area = parseArea(event.currentTarget.value);
							if (area) change({ area });
							else setProblem("Write the cells like this: A1:C9");
						}}
					/>
				</label>
				<Show when={problem()}>
					<p class="error" role="alert">
						{problem()}
					</p>
				</Show>
				<button
					type="button"
					class="button"
					disabled={c.sheet() !== props.sheet || c.chart() !== undefined}
					onClick={() => {
						const { area, header, labels } = c.chartCells();
						change({ area, header, labels });
					}}
				>
					Use the selected cells
				</button>
				{check("header", "The first row names the columns")}
				<Show when={props.chart.kind !== "scatter"}>
					{check("labels", "The first column names the rows")}
				</Show>
				<Show when={stacks()}>{check("stacked", "Stacked")}</Show>
				<hr />
				<button
					type="button"
					class="button danger"
					onClick={() => c.removeChart(props.sheet, props.chart.id)}
				>
					Delete chart
				</button>
			</div>
		</aside>
	);
}
