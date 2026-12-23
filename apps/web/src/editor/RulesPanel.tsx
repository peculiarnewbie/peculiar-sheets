import { cellName, type Rule, type RuleInput } from "@peculiarnewbie/sheet-core";
import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { safeColor } from "./boxes";
import { ColorButton } from "./ColorButton";
import {
	CONDITION_IDS,
	CONDITIONS,
	type Condition,
	type ConditionId,
	conditionOf,
	describeRule,
	EMPTY,
	type Look,
	PERIODS,
	type Period,
	type PointKind,
	pointOf,
	ruleOf,
	SCALES,
	type ScalePoint,
	scaleOf,
	scalePoints,
} from "./conditions";
import type { Controller } from "./controller";
import { Icon } from "./Icon";
import { shortName } from "./names";

const DEFAULT_LOOK: Look = { fill: { color: "#b7e1cd" } };
const MARKS = [
	{ key: "b", label: "Bold", sample: <b>B</b> },
	{ key: "i", label: "Italic", sample: <i>I</i> },
	{ key: "u", label: "Underline", sample: <u>U</u> },
	{ key: "strike", label: "Strikethrough", sample: <s>S</s> },
] as const;
const POINT_KINDS: Record<PointKind, string> = {
	Min: "Lowest value",
	Max: "Highest value",
	Number: "Number",
	Percent: "Percent",
	Percentile: "Percentile",
	Formula: "Formula",
};

const rangeText = ({ areas }: Rule) => areas.map(shortName).join(", ");
const gradient = (colors: readonly (string | undefined)[]) =>
	`background:linear-gradient(90deg,${colors.map((color) => safeColor(color) ?? "#ffffff").join(",")})`;

/** The conditional formatting of the current sheet. */
export function RulesPanel(props: { controller: Controller; close: () => void }) {
	const c = props.controller;
	/** Which rule is being edited, or a new one if it has no id. */
	const [chosen, setChosen] = createSignal<{ sheet: number; id?: string } | undefined>(undefined);
	const mayEdit = () => c.session.role() !== "viewer";
	const open = createMemo(() => {
		const target = chosen();
		if (!target || target.sheet !== c.sheet() || !mayEdit()) return undefined;
		const rule = c.rules().find(({ id }) => id === target.id);
		// Somebody else may have deleted it.
		return target.id === undefined || rule ? { rule } : undefined;
	});
	const color = (value: NonNullable<Look["fill"]>["color"]) =>
		value === undefined ? undefined : safeColor(c.session.book().color(value));

	const lookCss = ({ font, fill }: Look) =>
		[
			fill?.color && `background:${color(fill.color) ?? "transparent"}`,
			font?.color && `color:${color(font.color) ?? "inherit"}`,
			font?.b && "font-weight:700",
			font?.i && "font-style:italic",
			(font?.u || font?.strike) &&
				`text-decoration:${font.u ? "underline " : ""}${font.strike ? "line-through" : ""}`,
		]
			.filter(Boolean)
			.join(";");
	const previewCss = (rule: RuleInput) => {
		if (rule.type === "ColorScale") {
			return gradient(rule.thresholds.map((threshold) => color(threshold.color)));
		}
		if (rule.type === "DataBar") return gradient([color(rule.positive_color), "#ffffff"]);
		return "format" in rule ? lookCss(rule.format) : "";
	};
	const mayOpen = ({ rule }: Rule) =>
		rule.type === "ColorScale" || conditionOf(rule, c.locale()) !== undefined;

	return (
		<aside class="side-panel" aria-label="Conditional formatting">
			<header>
				<h2>Conditional formatting</h2>
				<button class="tool" type="button" aria-label="Close" onClick={() => props.close()}>
					✕
				</button>
			</header>
			<div class="panel-body">
				<Show
					when={open()}
					fallback={
						<>
							<ul class="panel-list">
								<For
									each={c.rules()}
									keyed={({ id }) => id}
									fallback={
										<li class="panel-note">
											No rules on this sheet yet. A rule formats cells by what they hold, such as
											every number above 100.
										</li>
									}
								>
									{(entry, index) => (
										<li>
											<button
												type="button"
												class="panel-item"
												disabled={!mayEdit() || !mayOpen(entry())}
												onClick={() => setChosen({ sheet: c.sheet(), id: entry().id })}
											>
												<span
													class="rule-preview"
													style={previewCss(entry().rule)}
													aria-hidden="true"
												>
													123
												</span>
												<span>
													{describeRule(entry().rule, c.locale())}
													<small>{rangeText(entry())}</small>
												</span>
											</button>
											<Show when={mayEdit()}>
												<div class="panel-actions">
													<button
														type="button"
														class="tool"
														title="Move up"
														aria-label="Move up"
														disabled={index() === 0}
														onClick={() => c.moveRule(entry().id, -1)}
													>
														<Icon name="up" />
													</button>
													<button
														type="button"
														class="tool"
														title="Move down"
														aria-label="Move down"
														disabled={index() === c.rules().length - 1}
														onClick={() => c.moveRule(entry().id, 1)}
													>
														<Icon name="down" />
													</button>
													<button
														type="button"
														class="tool"
														title="Delete rule"
														aria-label="Delete rule"
														onClick={() => c.removeRule(entry().id)}
													>
														<Icon name="trash" />
													</button>
												</div>
											</Show>
										</li>
									)}
								</For>
							</ul>
							<Show when={c.rules().length > 1}>
								<p class="panel-hint">
									Where two rules set the same thing, the first one in this list wins.
								</p>
							</Show>
							<Show when={mayEdit()}>
								<button
									type="button"
									class="button panel-add"
									onClick={() => setChosen({ sheet: c.sheet() })}
								>
									Add a rule
								</button>
							</Show>
						</>
					}
				>
					{(target) => (
						<RuleForm
							controller={c}
							rule={target().rule}
							color={color}
							lookCss={lookCss}
							close={() => setChosen(undefined)}
						/>
					)}
				</Show>
			</div>
		</aside>
	);
}

interface Draft {
	range: string;
	isScale: boolean;
	condition: Condition;
	look: Look;
	points: ScalePoint[];
}

function RuleForm(props: {
	controller: Controller;
	/** Undefined for a new one. */
	rule: Rule | undefined;
	color: (value: NonNullable<Look["fill"]>["color"]) => string | undefined;
	lookCss: (look: Look) => string;
	close: () => void;
}) {
	const c = props.controller;
	const selected = shortName(c.selectedArea());
	const [problem, setProblem] = createSignal("");
	const [changes, setChanges] = createSignal<Partial<Draft>>({});
	/** The rule as it is now, which others may be changing as well. */
	const saved = createMemo((): Draft => {
		const { rule } = props.rule ?? {};
		const scale = rule?.type === "ColorScale" ? rule.thresholds : undefined;
		return {
			range: props.rule ? rangeText(props.rule) : selected,
			isScale: scale !== undefined,
			condition: (rule && conditionOf(rule, c.locale())) ?? EMPTY,
			look: rule && "format" in rule ? rule.format : DEFAULT_LOOK,
			points:
				scale?.map((threshold) => pointOf(threshold, c.locale(), props.color)) ??
				scalePoints(SCALES[0] ?? []),
		};
	});
	const draft = createMemo((): Draft => ({ ...saved(), ...changes() }));
	const change = (next: Partial<Draft>) => {
		setProblem("");
		setChanges((current) => ({ ...current, ...next }));
	};
	const setCondition = (next: Partial<Condition>) =>
		change({ condition: { ...draft().condition, ...next } });
	const setPoint = (index: number, next: Partial<ScalePoint>) =>
		change({
			points: draft().points.map((point, at) => (at === index ? { ...point, ...next } : point)),
		});
	const setFont = (next: Look["font"]) =>
		change({ look: { ...draft().look, font: { ...draft().look.font, ...next } } });
	/** Without the colour that has been taken away. */
	const colored = <T extends { color?: unknown }>(held: T | undefined, color: string) => {
		const { color: _, ...rest } = held ?? {};
		return color ? { ...rest, color } : rest;
	};

	function save(event: SubmitEvent): void {
		event.preventDefault();
		const { range, isScale, condition, look, points } = draft();
		const known = props.rule;
		const stops = known && "stop_if_true" in known.rule ? known.rule.stop_if_true : false;
		const rule = isScale ? scaleOf(points, c.locale()) : ruleOf(condition, look, c.locale(), stops);
		const failed = typeof rule === "string" ? rule : c.saveRule(known?.id, range, rule);
		if (failed) setProblem(failed);
		else props.close();
	}

	const values = () => CONDITIONS[draft().condition.id].values;
	const valueField = (key: "first" | "second") => (
		<input
			aria-label={key === "first" ? "Value" : "Second value"}
			spellcheck="false"
			value={draft().condition[key]}
			placeholder={
				{ formula: "=A1>B1", top: "10 or 10%", bottom: "10 or 10%" }[
					draft().condition.id as string
				] ?? "Value or formula"
			}
			onInput={(event) => setCondition({ [key]: event.currentTarget.value })}
		/>
	);
	const pointLabel = (index: number) =>
		index === 0 ? "Lowest" : index === draft().points.length - 1 ? "Highest" : "Middle";
	const kindsOf = (index: number, kind: PointKind): PointKind[] => {
		const isMiddle = index > 0 && index < draft().points.length - 1;
		const own: PointKind[] = isMiddle ? [] : [index === 0 ? "Min" : "Max"];
		const all: PointKind[] = [...own, "Number", "Percent", "Percentile", "Formula"];
		return all.includes(kind) ? all : [kind, ...all];
	};

	return (
		<form class="chart-form" onSubmit={save}>
			<label class="chart-field">
				Cells
				<input
					spellcheck="false"
					value={draft().range}
					onInput={(event) => change({ range: event.currentTarget.value })}
				/>
			</label>
			<button
				type="button"
				class="button"
				onClick={() => change({ range: shortName(c.selectedArea()) })}
			>
				Use the selected cells
			</button>
			<div class="choice" role="group" aria-label="Kind of rule">
				<button
					type="button"
					class={{ pressed: !draft().isScale }}
					aria-pressed={draft().isScale ? "false" : "true"}
					onClick={() => change({ isScale: false })}
				>
					Single colour
				</button>
				<button
					type="button"
					class={{ pressed: draft().isScale }}
					aria-pressed={draft().isScale ? "true" : "false"}
					onClick={() => change({ isScale: true })}
				>
					Colour scale
				</button>
			</div>
			<Switch>
				<Match when={!draft().isScale}>
					<label class="chart-field">
						Format cells if
						<select
							onChange={(event) => setCondition({ id: event.currentTarget.value as ConditionId })}
						>
							<For each={CONDITION_IDS}>
								{(id) => (
									<option value={id} selected={id === draft().condition.id}>
										{CONDITIONS[id].label}
									</option>
								)}
							</For>
						</select>
					</label>
					<Show when={draft().condition.id === "period"}>
						<select
							aria-label="Period"
							onChange={(event) => setCondition({ period: event.currentTarget.value as Period })}
						>
							<For each={PERIODS}>
								{({ period, label }) => (
									<option value={period} selected={period === draft().condition.period}>
										{label}
									</option>
								)}
							</For>
						</select>
					</Show>
					<Show when={values() > 0}>{valueField("first")}</Show>
					<Show when={values() > 1}>
						<span class="between">and</span>
						{valueField("second")}
					</Show>
					<Show when={draft().condition.id === "formula"}>
						<p class="panel-hint">
							Write it for the first of the cells, {firstCell(draft().range)}. It moves along to the
							others, except for parts with a $.
						</p>
					</Show>
					<div class="chart-field">
						Format
						<div class="rule-look" role="group" aria-label="Format">
							<span class="rule-preview" style={props.lookCss(draft().look)} aria-hidden="true">
								123
							</span>
							<For each={MARKS}>
								{({ key, label, sample }) => (
									<button
										type="button"
										class={{ tool: true, pressed: Boolean(draft().look.font?.[key]) }}
										title={label}
										aria-label={label}
										aria-pressed={draft().look.font?.[key] ? "true" : "false"}
										onClick={() => setFont({ [key]: !draft().look.font?.[key] })}
									>
										{sample}
									</button>
								)}
							</For>
							<ColorButton
								label="Text colour"
								current={props.color(draft().look.font?.color)}
								clear="As it is"
								choose={(color) =>
									change({ look: { ...draft().look, font: colored(draft().look.font, color) } })
								}
							>
								<b>A</b>
							</ColorButton>
							<ColorButton
								label="Fill colour"
								current={props.color(draft().look.fill?.color)}
								clear="As it is"
								choose={(color) =>
									change({ look: { ...draft().look, fill: colored(draft().look.fill, color) } })
								}
							>
								<Icon name="fill" />
							</ColorButton>
						</div>
					</div>
				</Match>
				<Match when={draft().isScale}>
					<div
						class="scale-preview"
						style={gradient(draft().points.map(({ color }) => color))}
						aria-hidden="true"
					/>
					<div class="scales" role="group" aria-label="Ready-made scales">
						<For each={SCALES}>
							{(colors) => (
								<button
									type="button"
									style={gradient(colors)}
									title={colors.join(" to ")}
									aria-label={`Scale ${colors.join(" to ")}`}
									onClick={() => change({ points: scalePoints(colors) })}
								/>
							)}
						</For>
					</div>
					<For each={draft().points} keyed={false}>
						{(point, index) => (
							<div class="chart-field">
								{pointLabel(index)}
								<div class="scale-point">
									<select
										aria-label={`${pointLabel(index)}: kind`}
										onChange={(event) =>
											setPoint(index, { kind: event.currentTarget.value as PointKind })
										}
									>
										<For each={kindsOf(index, point().kind)}>
											{(kind) => (
												<option value={kind} selected={kind === point().kind}>
													{POINT_KINDS[kind]}
												</option>
											)}
										</For>
									</select>
									<input
										aria-label={`${pointLabel(index)}: value`}
										spellcheck="false"
										disabled={point().kind === "Min" || point().kind === "Max"}
										value={point().value}
										onInput={(event) => setPoint(index, { value: event.currentTarget.value })}
									/>
									<ColorButton
										label={`${pointLabel(index)}: colour`}
										current={point().color}
										choose={(color) => setPoint(index, { color })}
									>
										<Icon name="fill" />
									</ColorButton>
								</div>
							</div>
						)}
					</For>
				</Match>
			</Switch>
			<Show when={problem()}>
				<p class="error" role="alert">
					{problem()}
				</p>
			</Show>
			<div class="form-actions">
				<button type="button" class="button quiet" onClick={() => props.close()}>
					Cancel
				</button>
				<button type="submit" class="button primary">
					Done
				</button>
			</div>
		</form>
	);

	function firstCell(range: string): string {
		const areas = c.areasIn(range);
		if (!areas) return "A1";
		return cellName({
			row: Math.min(...areas.map(({ row }) => row)),
			col: Math.min(...areas.map(({ col }) => col)),
		});
	}
}
