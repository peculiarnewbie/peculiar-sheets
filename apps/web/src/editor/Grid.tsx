import { type Area, type Axis, type CellRef, columnName } from "@peculiarnewbie/sheet-core";
import { createEffect, createMemo, createSignal, For, onSettled, Show } from "solid-js";
import { MenuList } from "../Menu";
import { CellInput } from "./CellInput";
import { CommentCard } from "./Comments";
import type { Controller } from "./controller";
import { FilterMenu } from "./FilterMenu";
import { areaRect, contains } from "./geometry";
import { gridMenu } from "./menus";
import { memoTrack, Pane, type Track } from "./Pane";

const HEADER_WIDTH = 48;
const HEADER_HEIGHT = 24;
const OVERSCAN = 4;
const CARD_WIDTH = 290;
const MIN_SIZE: Record<Axis, number> = { row: 10, col: 20 };

type Hit = { part: "cells" | "row" | "col" | "corner"; cell: CellRef };

export function Grid(props: { controller: Controller }) {
	const c = props.controller;
	const { session } = c;
	let scroller: HTMLDivElement | undefined;
	let stage: HTMLDivElement | undefined;
	const [view, setView] = createSignal({ width: 0, height: 0 });
	const [scroll, setScroll] = createSignal({ left: 0, top: 0 });
	const [fillTarget, setFillTarget] = createSignal<Area | undefined>(undefined);
	const [resizing, setResizing] = createSignal<{ axis: Axis; at: number; px: number } | undefined>(
		undefined,
	);
	const [filtering, setFiltering] = createSignal<
		{ col: number; left: number; top: number } | undefined
	>(undefined);
	const [menu, setMenu] = createSignal<{ x: number; y: number; part: Hit["part"] } | undefined>(
		undefined,
	);

	onSettled(() => {
		if (!scroller) return;
		const element = scroller;
		const observer = new ResizeObserver(() =>
			setView({ width: element.clientWidth, height: element.clientHeight }),
		);
		observer.observe(element);
		c.focusGrid();
		return () => observer.disconnect();
	});

	// ── What is on screen ──────────────────────────────────────────────────

	const frozenWidth = createMemo(() => c.cols().start(c.frozen().cols + 1));
	const frozenHeight = createMemo(() => c.rows().start(c.frozen().rows + 1));
	const frozenTrack = (axis: Axis) =>
		memoTrack((): Track => {
			const count = axis === "row" ? c.frozen().rows : c.frozen().cols;
			return {
				range: { from: 1, to: count },
				offset: axis === "row" ? HEADER_HEIGHT : HEADER_WIDTH,
				length: axis === "row" ? frozenHeight() : frozenWidth(),
				shift: 0,
			};
		});
	const scrolledTrack = (axis: Axis) =>
		memoTrack((): Track => {
			const isRow = axis === "row";
			const layout = isRow ? c.rows() : c.cols();
			const frozen = isRow ? frozenHeight() : frozenWidth();
			const header = isRow ? HEADER_HEIGHT : HEADER_WIDTH;
			const shift = frozen + (isRow ? scroll().top : scroll().left);
			const length = Math.max(0, (isRow ? view().height : view().width) - header - frozen);
			const first = (isRow ? c.frozen().rows : c.frozen().cols) + 1;
			const overscan = isRow ? OVERSCAN : 1;
			return {
				range: {
					from: Math.max(first, layout.at(shift) - overscan),
					to: length === 0 ? 0 : Math.min(layout.count, layout.at(shift + length) + overscan),
				},
				offset: header + frozen,
				length,
				shift,
			};
		});
	const frozenRows = frozenTrack("row");
	const frozenCols = frozenTrack("col");
	const mainRows = scrolledTrack("row");
	const mainCols = scrolledTrack("col");

	function onScroll(): void {
		if (!scroller) return;
		setScroll({ left: scroller.scrollLeft, top: scroller.scrollTop });
		if (scroller.scrollTop + scroller.clientHeight > scroller.scrollHeight - 200) c.grow("row");
		if (scroller.scrollLeft + scroller.clientWidth > scroller.scrollWidth - 200) c.grow("col");
	}

	createEffect(c.reveal, () => {
		if (!scroller) return;
		const { focus } = c.selection();
		const { left, top, width, height } = areaRect(
			{ ...focus, rows: 1, cols: 1 },
			c.rows(),
			c.cols(),
		);
		const visibleWidth = scroller.clientWidth - HEADER_WIDTH;
		const visibleHeight = scroller.clientHeight - HEADER_HEIGHT;
		if (focus.col > c.frozen().cols) {
			const x = scroller.scrollLeft;
			if (left < x + frozenWidth()) scroller.scrollLeft = left - frozenWidth();
			else if (left + width > x + visibleWidth) {
				scroller.scrollLeft = Math.min(left - frozenWidth(), left + width - visibleWidth);
			}
		}
		if (focus.row > c.frozen().rows) {
			const y = scroller.scrollTop;
			if (top < y + frozenHeight()) scroller.scrollTop = top - frozenHeight();
			else if (top + height > y + visibleHeight) {
				scroller.scrollTop = Math.min(top - frozenHeight(), top + height - visibleHeight);
			}
		}
	});

	// ── Pointer ────────────────────────────────────────────────────────────

	function hit(clientX: number, clientY: number): Hit {
		const bounds = stage?.getBoundingClientRect();
		if (!bounds || !scroller) return { part: "corner", cell: { row: 1, col: 1 } };
		const x = clientX - bounds.left - HEADER_WIDTH;
		const y = clientY - bounds.top - HEADER_HEIGHT;
		// Dragging past an edge means the last cell shown there.
		const insideX = Math.min(Math.max(x, 0), bounds.width - HEADER_WIDTH - 1);
		const insideY = Math.min(Math.max(y, 0), bounds.height - HEADER_HEIGHT - 1);
		const col = c.cols().at(insideX < frozenWidth() ? insideX : insideX + scroller.scrollLeft);
		const row = c.rows().at(insideY < frozenHeight() ? insideY : insideY + scroller.scrollTop);
		const part = x < 0 ? (y < 0 ? "corner" : "row") : y < 0 ? "col" : "cells";
		return { part, cell: { row, col } };
	}

	/** Follow the pointer until it is released, scrolling when it leaves the grid. */
	function drag(event: PointerEvent, move: (cell: CellRef) => void, end?: () => void): void {
		if (!stage || !scroller) return;
		const target = stage;
		const area = scroller;
		target.setPointerCapture(event.pointerId);
		let last = event;
		const update = () => move(hit(last.clientX, last.clientY).cell);
		const onMove = (next: PointerEvent) => {
			last = next;
			update();
		};
		const timer = setInterval(() => {
			const bounds = target.getBoundingClientRect();
			const past = (value: number, low: number, high: number) =>
				value < low ? value - low : value > high ? value - high : 0;
			const dx = past(last.clientX, bounds.left + HEADER_WIDTH, bounds.right);
			const dy = past(last.clientY, bounds.top + HEADER_HEIGHT, bounds.bottom);
			if (dx === 0 && dy === 0) return;
			const step = (value: number) => Math.sign(value) * Math.min(60, 4 + Math.abs(value) / 2);
			area.scrollBy(dx && step(dx), dy && step(dy));
			update();
		}, 30);
		const stop = () => {
			clearInterval(timer);
			target.removeEventListener("pointermove", onMove);
			target.removeEventListener("lostpointercapture", stop);
			end?.();
		};
		target.addEventListener("pointermove", onMove);
		target.addEventListener("lostpointercapture", stop);
	}

	function onPointerDown(event: PointerEvent): void {
		if (event.button !== 0 || event.pointerType === "touch") return;
		if (event.target instanceof HTMLTextAreaElement) return;
		event.preventDefault(); // Focus stays where typing goes.
		const { part, cell } = hit(event.clientX, event.clientY);
		if (part === "cells" && c.isPointing()) {
			c.pointAt(cell, cell);
			drag(event, (to) => c.pointAt(cell, to));
			return;
		}
		c.commit();
		c.focusGrid();
		press(part, cell, event.shiftKey);
		if (part === "corner") return;
		const { anchor } = c.selection();
		drag(event, (to) => {
			if (part === "cells") c.select(anchor, to, { reveal: false });
			else c.selectLines(part, anchor[part], to[part]);
		});
	}

	function press(part: Hit["part"], cell: CellRef, extend: boolean): void {
		const { anchor } = c.selection();
		if (part === "corner") c.selectAll();
		else if (part === "cells") c.select(extend ? anchor : cell, cell);
		else c.selectLines(part, extend ? anchor[part] : cell[part], cell[part]);
	}

	function onClick(event: MouseEvent): void {
		if (!(event instanceof PointerEvent) || event.pointerType !== "touch") return;
		if (event.target instanceof HTMLTextAreaElement) return;
		const { part, cell } = hit(event.clientX, event.clientY);
		if (part === "cells" && c.isPointing()) c.pointAt(cell, cell);
		else {
			c.commit();
			press(part, cell, false);
		}
	}

	function onDblClick(event: MouseEvent): void {
		if (event.target instanceof HTMLTextAreaElement || c.editing()) return;
		if (hit(event.clientX, event.clientY).part !== "cells") return;
		c.focusGrid();
		c.startEditing();
	}

	function onFillStart(event: PointerEvent): void {
		if (event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		const source = c.area();
		const bottom = source.row + source.rows - 1;
		const right = source.col + source.cols - 1;
		let target: Area | undefined;
		drag(
			event,
			(cell) => {
				const down = Math.max(cell.row - bottom, 0) || Math.min(cell.row - source.row, 0);
				const across = Math.max(cell.col - right, 0) || Math.min(cell.col - source.col, 0);
				const vertical = Math.abs(down) >= Math.abs(across);
				const steps = vertical ? down : across;
				target =
					steps === 0
						? undefined
						: vertical
							? {
									...source,
									row: Math.min(source.row, source.row + steps),
									rows: source.rows + Math.abs(steps),
								}
							: {
									...source,
									col: Math.min(source.col, source.col + steps),
									cols: source.cols + Math.abs(steps),
								};
				setFillTarget(target);
			},
			() => {
				setFillTarget(undefined);
				if (target) c.fill(target);
			},
		);
	}

	function onResizeStart(event: PointerEvent, axis: Axis, at: number): void {
		if (event.button !== 0 || session.role() === "viewer") return;
		event.preventDefault();
		event.stopPropagation();
		const layout = axis === "row" ? c.rows() : c.cols();
		const original = layout.end(at) - layout.start(at);
		const start = axis === "row" ? event.clientY : event.clientX;
		let px = original;
		const onMove = (next: PointerEvent) => {
			px = Math.max(
				MIN_SIZE[axis],
				original + (axis === "row" ? next.clientY : next.clientX) - start,
			);
			setResizing({ axis, at, px });
		};
		const target = stage;
		if (!target) return;
		target.setPointerCapture(event.pointerId);
		target.addEventListener("pointermove", onMove);
		target.addEventListener(
			"lostpointercapture",
			() => {
				target.removeEventListener("pointermove", onMove);
				setResizing(undefined);
				if (px !== original) c.resize(axis, at, px);
			},
			{ once: true },
		);
	}

	function onContextMenu(event: MouseEvent): void {
		event.preventDefault();
		const { part, cell } = hit(event.clientX, event.clientY);
		c.commit();
		const { row, col, rows, cols } = c.area();
		const covered =
			part === "cells"
				? contains(c.area(), cell)
				: part === "row"
					? cell.row >= row && cell.row < row + rows && cols === c.cols().count
					: cell.col >= col && cell.col < col + cols && rows === c.rows().count;
		if (!covered) press(part, cell, false);
		setMenu({ x: event.clientX, y: event.clientY, part });
	}

	createEffect(menu, (open) => {
		if (!open) return;
		const close = (event: Event) => {
			if (!(event.target instanceof Element && event.target.closest(".context-menu"))) {
				setMenu(undefined);
			}
		};
		document.addEventListener("pointerdown", close, true);
		document.querySelector<HTMLElement>(".context-menu button:enabled")?.focus();
		return () => document.removeEventListener("pointerdown", close, true);
	});

	// ── The cell editor ────────────────────────────────────────────────────

	const editorStyle = createMemo(() => {
		const editing = c.editing();
		const cell = editing?.cell ?? c.selection().anchor;
		const merge = c.merges().find((entry) => entry.row === cell.row && entry.col === cell.col);
		const rect = areaRect(merge ?? { ...cell, rows: 1, cols: 1 }, c.rows(), c.cols());
		const left = rect.left + HEADER_WIDTH - (cell.col <= c.frozen().cols ? 0 : scroll().left);
		const top = rect.top + HEADER_HEIGHT - (cell.row <= c.frozen().rows ? 0 : scroll().top);
		if (!editing || editing.sheet !== c.sheet()) {
			// Invisible, but in place so that input methods open next to the cell.
			const x = Math.min(Math.max(left, 0), Math.max(0, view().width - 20));
			const y = Math.min(Math.max(top, 0), Math.max(0, view().height - 20));
			return `left:${x}px;top:${y}px;width:1px;height:20px;opacity:0;pointer-events:none`;
		}
		const size = Number(c.activeStyle().font.sz) || 12;
		return `left:${left - 1}px;top:${top - 1}px;min-width:${rect.width + 1}px;min-height:${rect.height + 1}px;max-width:${Math.max(rect.width + 1, view().width - left)}px;font-size:${size}px`;
	});

	// ── Comments ───────────────────────────────────────────────────────────

	/** The comments to show next to their cell: those being written, or on the active cell. */
	const commented = createMemo(() => {
		const composing = c.composing();
		if (composing?.sheet === c.sheet()) return composing.cell;
		const { anchor, focus } = c.selection();
		const isSingle = anchor.row === focus.row && anchor.col === focus.col;
		return isSingle && !c.editing() && c.openThreadsAt(anchor).length > 0 ? anchor : undefined;
	});
	const cardStyle = (cell: CellRef) => {
		const rect = areaRect({ ...cell, rows: 1, cols: 1 }, c.rows(), c.cols());
		const left = rect.left + HEADER_WIDTH - (cell.col <= c.frozen().cols ? 0 : scroll().left);
		const top = rect.top + HEADER_HEIGHT - (cell.row <= c.frozen().rows ? 0 : scroll().top);
		const right = left + rect.width + 6;
		const x = right + CARD_WIDTH < view().width ? right : left - CARD_WIDTH - 6;
		const y = Math.min(top, view().height - 180);
		return `left:${Math.max(4, x)}px;top:${Math.max(4, y)}px;width:${CARD_WIDTH}px;max-height:${view().height - Math.max(4, y) - 8}px`;
	};

	return (
		<div class="grid" role="region" aria-label="Spreadsheet" ref={scroller} onScroll={onScroll}>
			<div
				class="sizer"
				style={`width:${HEADER_WIDTH + c.cols().total}px;height:${HEADER_HEIGHT + c.rows().total}px`}
			>
				<div
					class="stage"
					ref={stage}
					style={`width:${view().width}px;height:${view().height}px`}
					onPointerDown={onPointerDown}
					onClick={onClick}
					onDblClick={onDblClick}
					onContextMenu={onContextMenu}
				>
					<For each={[mainRows, frozenRows]}>
						{(rows) => (
							<For each={[mainCols, frozenCols]}>
								{(cols) => (
									<Show when={rows().length > 0 && cols().length > 0}>
										<Pane
											controller={c}
											rows={rows()}
											cols={cols()}
											fillTarget={fillTarget()}
											onFillStart={onFillStart}
											onFilter={(col, button) => {
												c.commit();
												const { left, bottom } = button.getBoundingClientRect();
												setFiltering({ col, left, top: bottom + 2 });
											}}
										/>
									</Show>
								)}
							</For>
						)}
					</For>
					<For each={[mainCols, frozenCols]}>
						{(track) => (
							<Header controller={c} axis="col" track={track()} onResizeStart={onResizeStart} />
						)}
					</For>
					<For each={[mainRows, frozenRows]}>
						{(track) => (
							<Header controller={c} axis="row" track={track()} onResizeStart={onResizeStart} />
						)}
					</For>
					<div class="corner" style={`width:${HEADER_WIDTH}px;height:${HEADER_HEIGHT}px`} />
					<Show when={frozenWidth() > 0}>
						<div class="frozen-edge col" style={`left:${HEADER_WIDTH + frozenWidth() - 1}px`} />
					</Show>
					<Show when={frozenHeight() > 0}>
						<div class="frozen-edge row" style={`top:${HEADER_HEIGHT + frozenHeight() - 1}px`} />
					</Show>
					<Show when={resizing()}>
						{(current) => {
							const line = () => {
								const { axis, at, px } = current();
								return axis === "row"
									? `left:0;right:0;height:2px;top:${HEADER_HEIGHT + c.rows().start(at) + px - (at <= c.frozen().rows ? 0 : scroll().top) - 1}px`
									: `top:0;bottom:0;width:2px;left:${HEADER_WIDTH + c.cols().start(at) + px - (at <= c.frozen().cols ? 0 : scroll().left) - 1}px`;
							};
							return <div class="resize-line" style={line()} />;
						}}
					</Show>
					<CellInput
						controller={c}
						place="cell"
						class="cell-editor"
						label={`Cell ${c.addressLabel()}`}
						style={editorStyle()}
						pageRows={Math.max(1, Math.floor(view().height / 21) - 2)}
					/>
					<Show when={commented()}>
						{(cell) => <CommentCard controller={c} cell={cell()} style={cardStyle(cell())} />}
					</Show>
				</div>
			</div>
			<Show when={menu()}>
				{(open) => (
					<div
						class="context-menu"
						style={`left:${Math.min(open().x, window.innerWidth - 240)}px;top:${Math.min(open().y, window.innerHeight - 330)}px`}
					>
						<MenuList
							label="Cell actions"
							items={gridMenu(c, open().part)}
							close={() => {
								setMenu(undefined);
								c.focusGrid();
							}}
						/>
					</div>
				)}
			</Show>
			<Show when={filtering()}>
				{(open) => (
					<FilterMenu
						controller={c}
						col={open().col}
						left={open().left}
						top={open().top}
						close={() => {
							setFiltering(undefined);
							c.focusGrid();
						}}
					/>
				)}
			</Show>
			<div class="visually-hidden" aria-live="polite">
				{c.editing() ? "" : `${c.addressLabel()} ${c.activeContent()}`}
			</div>
		</div>
	);
}

interface HeaderProps {
	controller: Controller;
	axis: Axis;
	track: Track;
	onResizeStart: (event: PointerEvent, axis: Axis, at: number) => void;
}

function Header(props: HeaderProps) {
	const c = props.controller;
	const isRow = () => props.axis === "row";
	const layout = () => (isRow() ? c.rows() : c.cols());
	const from = createMemo(() => props.track.range.from);
	const to = createMemo(() => props.track.range.to);
	const positions = createMemo(() =>
		Array.from({ length: Math.max(0, to() - from() + 1) }, (_, index) => from() + index).filter(
			(at) => !layout().isHidden(at),
		),
	);
	const isFiltered = (at: number) => {
		const filter = isRow() ? c.filter() : undefined;
		if (!filter || filter.columns.length === 0) return false;
		return at > filter.area.row && at < filter.area.row + filter.area.rows;
	};
	const selected = (at: number) => {
		const { row, col, rows, cols } = c.area();
		return isRow() ? at >= row && at < row + rows : at >= col && at < col + cols;
	};
	const frame = () => {
		const { offset, length } = props.track;
		return isRow()
			? `left:0;width:${HEADER_WIDTH}px;top:${offset}px;height:${length}px`
			: `top:0;height:${HEADER_HEIGHT}px;left:${offset}px;width:${length}px`;
	};
	const place = (at: number) => {
		const start = layout().start(at);
		const size = layout().end(at) - start;
		return isRow() ? `top:${start}px;height:${size}px` : `left:${start}px;width:${size}px`;
	};
	return (
		<div class={`headers ${props.axis}`} style={frame()}>
			<div
				class="layer"
				style={`transform:translate${isRow() ? "Y" : "X"}(${-props.track.shift}px)`}
			>
				<For each={positions()}>
					{(at) => (
						<div
							class={{ header: true, selected: selected(at), filtered: isFiltered(at) }}
							style={place(at)}
						>
							{isRow() ? at : columnName(at)}
							<div
								class="resizer"
								onPointerDown={(event) => props.onResizeStart(event, props.axis, at)}
								onDblClick={(event) => {
									event.stopPropagation();
									c.fitSize(props.axis, at);
								}}
							/>
						</div>
					)}
				</For>
			</div>
		</div>
	);
}
