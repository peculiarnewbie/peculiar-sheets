import type { Op } from "@peculiarnewbie/sheet-core";
import { createEffect, createSignal, onCleanup, onSettled, Show } from "solid-js";
import type { Controller } from "./controller";
import { hiddenRows } from "./filter";
import { type FindOptions, findCells, type Match, replaceCells } from "./find";

const DELAY = 150;

/** Searches the sheet, or all of them, and steps through what it found. */
export function FindPanel(props: {
	controller: Controller;
	/** Bumped when Ctrl+F or Ctrl+H is pressed again. */
	request: { replace: boolean };
	close: () => void;
}) {
	const c = props.controller;
	const { session } = c;
	let field: HTMLInputElement | undefined;
	const [query, setQuery] = createSignal("");
	const [replacement, setReplacement] = createSignal("");
	const [everywhere, setEverywhere] = createSignal(false);
	const [options, setOptions] = createSignal<FindOptions>({
		matchCase: false,
		wholeCell: false,
		formulas: false,
	});
	const [outcome, setOutcome] = createSignal("");
	const mayReplace = () => session.role() !== "viewer";

	onSettled(() => field?.focus());
	createEffect(
		() => props.request,
		() => field?.select(),
		{ defer: true },
	);
	onCleanup(() => c.setFound([]));

	function search(): readonly Match[] {
		const book = session.book();
		const active = c.sheetNow();
		const sheets = everywhere() ? book.sheets().map(({ id }) => id) : [active];
		return sheets.flatMap((sheet) => {
			const hidden = sheet === active ? c.hiddenNow() : hiddenRows(book, sheet);
			return findCells(book, sheet, query(), options(), hidden);
		});
	}
	createEffect(
		() => {
			session.version();
			c.sheet();
			return [query(), everywhere(), options()] as const;
		},
		() => {
			const timer = setTimeout(() => c.setFound(search()), DELAY);
			return () => clearTimeout(timer);
		},
	);

	const position = () => {
		const { row, col } = c.selection().anchor;
		return c
			.found()
			.findIndex((match) => match.sheet === c.sheet() && match.row === row && match.col === col);
	};
	const status = () => {
		if (query() === "") return "";
		const { length } = c.found();
		if (length === 0) return "Not found";
		return position() >= 0 ? `${position() + 1} of ${length}` : `${length} found`;
	};

	/** Go to the match after the active cell, or before it, starting over at the end. */
	function step(direction: 1 | -1): void {
		const matches = search();
		c.setFound(matches);
		const order = new Map(
			session
				.book()
				.sheets()
				.map(({ id }, index) => [id, index]),
		);
		const { row, col } = c.selection().anchor;
		const here = { sheet: c.sheetNow(), row, col };
		const compare = (match: Match) =>
			(order.get(match.sheet) ?? 0) - (order.get(here.sheet) ?? 0) ||
			match.row - here.row ||
			match.col - here.col;
		const next =
			direction === 1
				? (matches.find((match) => compare(match) > 0) ?? matches[0])
				: (matches.findLast((match) => compare(match) < 0) ?? matches.at(-1));
		if (!next) return;
		c.setSheet(next.sheet);
		c.goTo(next, next);
	}

	function replace(matches: readonly Match[]): void {
		const changes = replaceCells(session.book(), matches, query(), replacement(), options());
		const ops = [...changes].map(([sheet, cells]): Op => ({ t: "input", sheet, cells }));
		const count = [...changes.values()].reduce((sum, cells) => sum + cells.length, 0);
		if (count > 0 && !session.edit(ops)) return;
		const skipped = matches.length - count;
		setOutcome(
			`${count === 1 ? "1 cell" : `${count} cells`} changed.${
				skipped > 0
					? ` ${skipped} left alone: the text comes from a formula or a number's format.`
					: ""
			}`,
		);
	}
	function replaceOne(): void {
		c.commit();
		const { row, col } = c.selection().anchor;
		const sheet = c.sheetNow();
		const here = search().find(
			(match) => match.sheet === sheet && match.row === row && match.col === col,
		);
		if (here) replace([here]);
		step(1);
	}

	const option = (key: keyof FindOptions, label: string) => (
		<label class="check">
			<input
				type="checkbox"
				checked={options()[key]}
				onChange={(event) => setOptions({ ...options(), [key]: event.currentTarget.checked })}
			/>
			{label}
		</label>
	);

	return (
		<div
			class="find-panel"
			role="search"
			aria-label="Find and replace"
			onKeyDown={(event) => {
				if (event.key !== "Escape") return;
				event.preventDefault();
				props.close();
			}}
		>
			<div class="find-row">
				<input
					ref={field}
					placeholder="Find"
					aria-label="Find"
					onInput={(event) => {
						setQuery(event.currentTarget.value);
						setOutcome("");
					}}
					onKeyDown={(event) => {
						if (event.key !== "Enter") return;
						event.preventDefault();
						step(event.shiftKey ? -1 : 1);
					}}
				/>
				<span class="find-status" role="status">
					{status()}
				</span>
				<button type="button" class="tool" aria-label="Previous match" onClick={() => step(-1)}>
					↑
				</button>
				<button type="button" class="tool" aria-label="Next match" onClick={() => step(1)}>
					↓
				</button>
				<button type="button" class="tool" aria-label="Close" onClick={() => props.close()}>
					✕
				</button>
			</div>
			<Show when={props.request.replace && mayReplace()}>
				<div class="find-row">
					<input
						placeholder="Replace with"
						aria-label="Replace with"
						onInput={(event) => setReplacement(event.currentTarget.value)}
						onKeyDown={(event) => {
							if (event.key !== "Enter") return;
							event.preventDefault();
							replaceOne();
						}}
					/>
					<button type="button" class="button" disabled={query() === ""} onClick={replaceOne}>
						Replace
					</button>
					<button
						type="button"
						class="button"
						disabled={query() === ""}
						onClick={() => replace(search())}
					>
						Replace all
					</button>
				</div>
			</Show>
			<div class="find-options">
				{option("matchCase", "Match case")}
				{option("wholeCell", "Whole cell")}
				{option("formulas", "In formulas")}
				<label class="check">
					<input
						type="checkbox"
						checked={everywhere()}
						onChange={(event) => setEverywhere(event.currentTarget.checked)}
					/>
					All sheets
				</label>
			</div>
			<Show when={outcome()}>
				<p role="status">{outcome()}</p>
			</Show>
		</div>
	);
}
