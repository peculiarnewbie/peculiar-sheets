import type { BorderKind, StylePath } from "@peculiarnewbie/sheet-core";
import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";
import { MenuButton } from "../Menu";
import type { Controller } from "./controller";
import { Icon } from "./Icon";
import { freezeMenu, sortMenu } from "./menus";
import { changeDecimals, NUMBER_FORMATS } from "./numberFormats";
import { createSummary, formatNumber } from "./summary";

const FONT_SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 24, 30, 36, 48];
const COLORS = [
	..."#000000 #434343 #666666 #999999 #b7b7b7 #d9d9d9 #efefef #ffffff".split(" "),
	..."#c62828 #e65100 #f9a825 #2e7d32 #00838f #1565c0 #4527a0 #ad1457".split(" "),
	..."#ef9a9a #ffcc80 #fff59d #a5d6a7 #80deea #90caf9 #b39ddb #f48fb1".split(" "),
	..."#fdecea #fff3e0 #fffde7 #e8f5e9 #e0f7fa #e3f2fd #ede7f6 #fce4ec".split(" "),
];
const BORDERS: readonly { label: string; kind: BorderKind }[] = [
	{ label: "All borders", kind: "All" },
	{ label: "Inner borders", kind: "Inner" },
	{ label: "Outer borders", kind: "Outer" },
	{ label: "Top border", kind: "Top" },
	{ label: "Bottom border", kind: "Bottom" },
	{ label: "Left border", kind: "Left" },
	{ label: "Right border", kind: "Right" },
	{ label: "No borders", kind: "None" },
];

export function Toolbar(props: { controller: Controller; onCustomSort: () => void }) {
	const c = props.controller;
	const { session } = c;
	const style = c.activeStyle;
	const canUndo = createMemo(() => session.version() >= 0 && session.canUndo());
	const canRedo = createMemo(() => session.version() >= 0 && session.canRedo());
	const horizontal = () => style().alignment?.horizontal ?? "general";
	const vertical = () => style().alignment?.vertical ?? "bottom";
	const numberFormat = () =>
		NUMBER_FORMATS.find(({ format }) => format === style().num_fmt)?.label ?? "Custom";

	/** Finish typing first, so that the action applies to what is on screen. */
	const act = (action: () => void) => () => {
		c.commit();
		action();
		c.focusGrid();
	};
	const set = (path: StylePath, value: string) => act(() => c.setStyle(path, value));

	function Tool(tool: {
		label: string;
		run: () => void;
		pressed?: boolean;
		disabled?: boolean;
		children: JSX.Element;
	}) {
		return (
			<button
				type="button"
				class={{ tool: true, pressed: Boolean(tool.pressed) }}
				title={tool.label}
				aria-label={tool.label}
				aria-pressed={tool.pressed === undefined ? undefined : tool.pressed ? "true" : "false"}
				disabled={tool.disabled}
				onClick={act(tool.run)}
			>
				{tool.children}
			</button>
		);
	}
	const toggle = (path: StylePath, on: boolean) => () => c.setStyle(path, on ? "false" : "true");

	return (
		<div class="toolbar" role="toolbar" aria-label="Formatting">
			<Tool label="Undo (Ctrl+Z)" run={session.undo} disabled={!canUndo()}>
				<Icon name="undo" />
			</Tool>
			<Tool label="Redo (Ctrl+Y)" run={session.redo} disabled={!canRedo()}>
				<Icon name="redo" />
			</Tool>
			<hr />
			<MenuButton
				label="Number format"
				class="tool wide"
				items={NUMBER_FORMATS.map(({ label, format, example }) => ({
					label: example ? `${label}  ${example}` : label,
					checked: numberFormat() === label,
					run: set("num_fmt", format),
				}))}
			>
				<span class="tool-text">{numberFormat()}</span>
			</MenuButton>
			<Tool
				label="Fewer decimals"
				run={() => c.setStyle("num_fmt", changeDecimals(style().num_fmt, -1))}
			>
				.0
			</Tool>
			<Tool
				label="More decimals"
				run={() => c.setStyle("num_fmt", changeDecimals(style().num_fmt, 1))}
			>
				.00
			</Tool>
			<hr />
			<MenuButton
				label="Font size"
				items={FONT_SIZES.map((size) => ({
					label: String(size),
					checked: Number(style().font.sz) === size,
					run: set("font.size", String(size)),
				}))}
			>
				{style().font.sz}
			</MenuButton>
			<Tool label="Bold (Ctrl+B)" pressed={style().font.b} run={toggle("font.b", style().font.b)}>
				<b>B</b>
			</Tool>
			<Tool label="Italic (Ctrl+I)" pressed={style().font.i} run={toggle("font.i", style().font.i)}>
				<i>I</i>
			</Tool>
			<Tool
				label="Underline (Ctrl+U)"
				pressed={style().font.u}
				run={toggle("font.u", style().font.u)}
			>
				<u>U</u>
			</Tool>
			<Tool
				label="Strikethrough"
				pressed={style().font.strike}
				run={toggle("font.strike", style().font.strike)}
			>
				<s>S</s>
			</Tool>
			<ColorButton
				label="Text colour"
				current={session.book().color(style().font.color)}
				clear="Black"
				choose={(color) => set("font.color", color || "#000000")()}
			>
				<b>A</b>
			</ColorButton>
			<ColorButton
				label="Fill colour"
				current={session.book().color(style().fill.color)}
				clear="No fill"
				choose={(color) => set("fill.color", color)()}
			>
				<Icon name="fill" />
			</ColorButton>
			<MenuButton
				label="Borders"
				items={BORDERS.map(({ label, kind }) => ({
					label,
					separated: kind === "None",
					run: act(() => c.setBorder(kind)),
				}))}
			>
				<Icon name="borders" />
			</MenuButton>
			<Tool label="Merge cells" pressed={c.selectionIsMerged()} run={c.toggleMerge}>
				<Icon name="merge" />
			</Tool>
			<hr />
			<For each={["left", "center", "right"] as const}>
				{(side) => (
					<Tool
						label={`Align ${side}`}
						pressed={horizontal() === side}
						run={() => c.setStyle("alignment.horizontal", horizontal() === side ? "general" : side)}
					>
						<Icon name={side} />
					</Tool>
				)}
			</For>
			<MenuButton
				label="Vertical alignment"
				items={(["top", "center", "bottom"] as const).map((side) => ({
					label: { top: "Top", center: "Middle", bottom: "Bottom" }[side],
					checked: vertical() === side,
					run: set("alignment.vertical", side),
				}))}
			>
				<Icon name={vertical() === "top" ? "top" : vertical() === "center" ? "middle" : "bottom"} />
			</MenuButton>
			<Tool
				label="Wrap text"
				pressed={style().alignment?.wrap_text === true}
				run={toggle("alignment.wrap_text", style().alignment?.wrap_text === true)}
			>
				<Icon name="wrap" />
			</Tool>
			<hr />
			<MenuButton
				label="Freeze rows and columns"
				items={freezeMenu(c).map((item) => ({ ...item, run: act(item.run) }))}
			>
				<Icon name="freeze" />
			</MenuButton>
			<MenuButton
				label="Sort and filter"
				class={c.filter() ? "tool pressed" : "tool"}
				items={sortMenu(c, props.onCustomSort).map((item) => ({ ...item, run: act(item.run) }))}
			>
				<Icon name="filter" />
			</MenuButton>
			<button
				type="button"
				class="tool"
				title="Comment (Ctrl+Alt+M)"
				aria-label="Comment"
				onClick={() => c.startComment()}
			>
				<Icon name="addComment" />
			</button>
			<Tool label="Insert chart" run={c.insertChart}>
				<Icon name="column" />
			</Tool>
		</div>
	);
}

function ColorButton(props: {
	label: string;
	current: string | undefined;
	clear: string;
	choose: (color: string) => void;
	children: JSX.Element;
}) {
	return (
		<MenuButton
			label={props.label}
			panel={(close) => (
				<>
					<button
						type="button"
						onClick={() => {
							close();
							props.choose("");
						}}
					>
						{props.clear}
					</button>
					<div class="swatches">
						<For each={COLORS}>
							{(color) => (
								<button
									type="button"
									title={color}
									aria-label={color}
									style={`background:${color}`}
									onClick={() => {
										close();
										props.choose(color);
									}}
								/>
							)}
						</For>
					</div>
				</>
			)}
		>
			<span class="color-tool" style={`--current:${props.current ?? "transparent"}`}>
				{props.children}
			</span>
		</MenuButton>
	);
}

export function SheetTabs(props: { controller: Controller }) {
	const c = props.controller;
	const { session } = c;
	const readOnly = () => session.role() === "viewer";
	const summary = createSummary(c);
	const rename = () => {
		const id = c.sheet();
		const current = session.book().sheetName(id) ?? "";
		const name = prompt("Sheet name", current)?.trim();
		if (name && name !== current) session.edit([{ t: "renameSheet", sheet: id, name }]);
	};
	const position = () => c.sheets().findIndex((sheet) => sheet.id === c.sheet());
	const items = () => {
		const id = c.sheet();
		const name = session.book().sheetName(id) ?? "";
		return [
			{ label: "Rename", run: rename },
			{ label: "Duplicate", run: () => c.createSheet({ t: "duplicateSheet", sheet: id }) },
			{
				label: "Move left",
				disabled: position() === 0,
				run: () => session.request([{ t: "moveSheet", sheet: id, to: position() - 1 }]),
			},
			{
				label: "Move right",
				disabled: position() === c.sheets().length - 1,
				run: () => session.request([{ t: "moveSheet", sheet: id, to: position() + 1 }]),
			},
			{
				label: "Delete",
				danger: true,
				separated: true,
				disabled: c.sheets().length === 1,
				run: () => {
					if (confirm(`Delete “${name}”? You can only get it back from the version history.`)) {
						session.request([{ t: "removeSheet", sheet: id }]);
					}
				},
			},
		];
	};
	return (
		<div class="tabs">
			<Show when={!readOnly()}>
				<button
					class="tool"
					type="button"
					title="Add sheet"
					aria-label="Add sheet"
					onClick={() => c.createSheet({ t: "addSheet" })}
				>
					+
				</button>
			</Show>
			<div class="tab-list" role="tablist" aria-label="Sheets">
				<For each={c.sheets()} keyed={(sheet) => sheet.id}>
					{(sheet) => (
						<button
							type="button"
							role="tab"
							class={{ tab: true, current: sheet().id === c.sheet() }}
							aria-selected={sheet().id === c.sheet() ? "true" : "false"}
							onMouseDown={(event) => event.preventDefault()}
							onClick={() => {
								c.setSheet(sheet().id);
								if (!c.editing()) c.focusGrid();
							}}
							onDblClick={() => {
								if (!readOnly()) rename();
							}}
						>
							{sheet().name}
						</button>
					)}
				</For>
			</div>
			<Show when={!readOnly()}>
				<MenuButton
					label="Sheet actions"
					items={items().map((item) => ({
						...item,
						run: () => {
							item.run();
							c.focusGrid();
						},
					}))}
				>
					⋯
				</MenuButton>
			</Show>
			<Show when={summary()}>
				{(selected) => (
					<div class="summary" role="status" aria-label="Selected cells">
						<Show when={selected().numbers > 0}>
							<span>Sum {formatNumber(selected().sum)}</span>
							<span>Average {formatNumber(selected().average)}</span>
							<span class="extra">Min {formatNumber(selected().min)}</span>
							<span class="extra">Max {formatNumber(selected().max)}</span>
						</Show>
						<span>Count {formatNumber(selected().count)}</span>
					</div>
				)}
			</Show>
		</div>
	);
}
