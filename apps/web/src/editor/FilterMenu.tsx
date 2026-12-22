import { columnName } from "@peculiarnewbie/sheet-core";
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import type { Controller } from "./controller";

/** More check boxes than this help nobody; searching narrows them down. */
const MAX_SHOWN = 300;
const WIDTH = 260;

interface FilterMenuProps {
	controller: Controller;
	col: number;
	left: number;
	top: number;
	close: () => void;
}

/** Sort by a column of the filter, or choose which of its texts to show. */
export function FilterMenu(props: FilterMenuProps) {
	const c = props.controller;
	let panel: HTMLDivElement | undefined;
	const [query, setQuery] = createSignal("");
	const [hidden, setHidden] = createSignal<ReadonlySet<string>>(
		new Set(c.filter()?.columns.find(({ col }) => col === props.col)?.hidden),
	);
	const texts = createMemo(() => {
		c.session.version();
		return c.columnTexts(props.col);
	});
	const matching = createMemo(() => {
		const words = query().trim().toLowerCase();
		return texts().filter(({ text }) => text.toLowerCase().includes(words));
	});

	onSettled(() => panel?.querySelector<HTMLElement>("input[type=search]")?.focus());
	createEffect(
		() => props.close,
		(close) => {
			const onPointerDown = (event: PointerEvent) => {
				if (event.target instanceof Node && !panel?.contains(event.target)) close();
			};
			document.addEventListener("pointerdown", onPointerDown, true);
			return () => document.removeEventListener("pointerdown", onPointerDown, true);
		},
	);

	const setAll = (show: boolean) =>
		setHidden((current) => {
			const next = new Set(current);
			for (const { text } of matching()) {
				if (show) next.delete(text);
				else next.add(text);
			}
			return next;
		});
	const toggle = (text: string) =>
		setHidden((current) => {
			const next = new Set(current);
			if (!next.delete(text)) next.add(text);
			return next;
		});
	const sort = (descending: boolean) => () => {
		c.sortFiltered(props.col, descending);
		props.close();
	};
	function apply(): void {
		c.filterColumn(props.col, [...hidden()]);
		props.close();
	}

	return (
		<div
			class="filter-menu"
			role="dialog"
			aria-label={`Filter column ${columnName(props.col)}`}
			ref={panel}
			style={`left:${Math.max(4, Math.min(props.left, window.innerWidth - WIDTH - 8))}px;top:${Math.min(props.top, Math.max(4, window.innerHeight - 420))}px;width:${WIDTH}px`}
			onKeyDown={(event) => {
				event.stopPropagation();
				if (event.key === "Escape") props.close();
				if (event.key !== "Enter" || event.target instanceof HTMLButtonElement) return;
				event.preventDefault();
				apply();
			}}
		>
			<button type="button" class="line" onClick={sort(false)}>
				Sort A → Z
			</button>
			<button type="button" class="line" onClick={sort(true)}>
				Sort Z → A
			</button>
			<hr />
			<input
				type="search"
				placeholder="Search"
				aria-label="Search values"
				onInput={(event) => setQuery(event.currentTarget.value)}
			/>
			<div class="filter-links">
				<button type="button" class="link" onClick={() => setAll(true)}>
					Select all
				</button>
				<button type="button" class="link" onClick={() => setAll(false)}>
					Clear
				</button>
			</div>
			<div class="filter-values">
				<For each={matching().slice(0, MAX_SHOWN)} keyed={({ text }) => text}>
					{(entry) => (
						<label>
							<input
								type="checkbox"
								checked={!hidden().has(entry().text)}
								onChange={() => toggle(entry().text)}
							/>
							<span>{entry().text || "(Blanks)"}</span>
							<small>{entry().count}</small>
						</label>
					)}
				</For>
				<Show when={matching().length > MAX_SHOWN}>
					<p>{matching().length - MAX_SHOWN} more. Search to find them.</p>
				</Show>
				<Show when={matching().length === 0}>
					<p>Nothing matches.</p>
				</Show>
			</div>
			<footer>
				<button type="button" class="button" onClick={() => props.close()}>
					Cancel
				</button>
				<button type="button" class="button primary" onClick={apply}>
					Apply
				</button>
			</footer>
		</div>
	);
}
