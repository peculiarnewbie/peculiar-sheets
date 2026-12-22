import { createMemo, createSignal, For, onSettled } from "solid-js";
import type { Controller } from "./controller";

interface Level {
	id: number;
	col: number;
	descending: boolean;
}

/** Sort the table around the selection by several columns. */
export function SortDialog(props: { controller: Controller; close: () => void }) {
	const c = props.controller;
	let dialog: HTMLDialogElement | undefined;
	const { area, header: looksLikeHeader } = c.table();
	const inside = c.selection().anchor.col;
	const start = inside >= area.col && inside < area.col + area.cols ? inside : area.col;
	const [header, setHeader] = createSignal(looksLikeHeader);
	const [levels, setLevels] = createSignal<Level[]>([{ id: 0, col: start, descending: false }]);
	let lastId = 0;

	onSettled(() => dialog?.showModal());

	const columns = createMemo(() => {
		const book = c.session.book();
		return Array.from({ length: area.cols }, (_, index) => {
			const col = area.col + index;
			const title = header() ? book.displayText(c.sheetNow(), area.row, col) : "";
			return { col, label: title || `Column ${c.columnName(col)}` };
		});
	});
	const change = (id: number, next: Partial<Level>) =>
		setLevels((list) => list.map((level) => (level.id === id ? { ...level, ...next } : level)));
	function add(): void {
		const used = new Set(levels().map(({ col }) => col));
		const free = columns().find(({ col }) => !used.has(col));
		if (free) setLevels((list) => [...list, { id: ++lastId, col: free.col, descending: false }]);
	}

	return (
		<dialog class="dialog" ref={dialog} onClose={() => props.close()} aria-label="Sort">
			<header>
				<h2>Sort</h2>
				<button class="tool" type="button" aria-label="Close" onClick={() => dialog?.close()}>
					✕
				</button>
			</header>
			<label class="check">
				<input
					type="checkbox"
					checked={header()}
					onChange={(event) => setHeader(event.currentTarget.checked)}
				/>
				The first row holds headings
			</label>
			<ul class="sort-levels">
				<For each={levels()} keyed={({ id }) => id}>
					{(level, index) => (
						<li>
							<span>{index() === 0 ? "Sort by" : "then by"}</span>
							<select
								aria-label={index() === 0 ? "Sort by" : "Then by"}
								onChange={(event) => change(level().id, { col: Number(event.currentTarget.value) })}
							>
								<For each={columns()}>
									{({ col, label }) => (
										<option value={col} selected={col === level().col}>
											{label}
										</option>
									)}
								</For>
							</select>
							<select
								aria-label="Order"
								onChange={(event) =>
									change(level().id, { descending: event.currentTarget.value === "down" })
								}
							>
								<option value="up">A → Z</option>
								<option value="down">Z → A</option>
							</select>
							<button
								type="button"
								class="tool"
								aria-label="Remove"
								disabled={levels().length === 1}
								onClick={() => setLevels((list) => list.filter(({ id }) => id !== level().id))}
							>
								✕
							</button>
						</li>
					)}
				</For>
			</ul>
			<footer class="dialog-actions">
				<button
					type="button"
					class="button quiet"
					disabled={levels().length >= area.cols}
					onClick={add}
				>
					Add another column
				</button>
				<button
					type="button"
					class="button primary"
					onClick={() => {
						c.sort({ area, header: header() }, levels());
						dialog?.close();
					}}
				>
					Sort
				</button>
			</footer>
		</dialog>
	);
}
