import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, For, Show } from "solid-js";

export interface MenuItem {
	label: string;
	/** Less important words after the label. */
	detail?: string;
	run: () => void;
	disabled?: boolean;
	danger?: boolean;
	checked?: boolean;
	/** Draw a line above this item. */
	separated?: boolean;
}

export function MenuList(props: { items: MenuItem[]; close: () => void; label: string }) {
	let list: HTMLDivElement | undefined;
	function onKeyDown(event: KeyboardEvent): void {
		event.stopPropagation();
		const items = [...(list?.querySelectorAll<HTMLButtonElement>("button:enabled") ?? [])];
		const current = items.findIndex((item) => item === document.activeElement);
		if (event.key === "Escape") props.close();
		else if (event.key === "ArrowDown") items[(current + 1) % items.length]?.focus();
		else if (event.key === "ArrowUp") items.at(current <= 0 ? -1 : current - 1)?.focus();
		else return;
		event.preventDefault();
	}
	return (
		<div class="menu" role="menu" aria-label={props.label} ref={list} onKeyDown={onKeyDown}>
			<For each={props.items}>
				{(item) => (
					<button
						type="button"
						role="menuitem"
						class={{ danger: Boolean(item.danger), separated: Boolean(item.separated) }}
						disabled={item.disabled}
						onClick={() => {
							props.close();
							item.run();
						}}
					>
						<span class="menu-check">{item.checked ? "✓" : ""}</span>
						{item.label}
						<Show when={item.detail}>
							<small>{item.detail}</small>
						</Show>
					</button>
				)}
			</For>
		</div>
	);
}

interface MenuButtonProps {
	label: string;
	title?: string;
	class?: string;
	disabled?: boolean;
	items?: MenuItem[];
	/** Custom panel content instead of a list of items. */
	panel?: (close: () => void) => JSX.Element;
	children: JSX.Element;
}

export function MenuButton(props: MenuButtonProps) {
	const [open, setOpen] = createSignal(false);
	let root: HTMLDivElement | undefined;
	let button: HTMLButtonElement | undefined;
	const close = () => {
		setOpen(false);
		if (root?.contains(document.activeElement)) button?.focus();
	};
	createEffect(open, (isOpen) => {
		if (!isOpen) return;
		const onPointerDown = (event: PointerEvent) => {
			if (event.target instanceof Node && !root?.contains(event.target)) setOpen(false);
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === "Escape") close();
		};
		document.addEventListener("pointerdown", onPointerDown, true);
		document.addEventListener("keydown", onKeyDown);
		root?.querySelector<HTMLElement>(".menu button:enabled, .panel button")?.focus();
		return () => {
			document.removeEventListener("pointerdown", onPointerDown, true);
			document.removeEventListener("keydown", onKeyDown);
		};
	});
	return (
		<div class="menu-root" ref={root}>
			<button
				ref={button}
				type="button"
				class={props.class ?? "tool"}
				title={props.title ?? props.label}
				aria-label={props.label}
				aria-haspopup="menu"
				aria-expanded={open() ? "true" : "false"}
				disabled={props.disabled}
				onClick={() => setOpen((value) => !value)}
			>
				{props.children}
			</button>
			<Show when={open()}>
				<Show
					when={props.panel}
					fallback={<MenuList items={props.items ?? []} close={close} label={props.label} />}
				>
					{(panel) => <div class="menu panel">{panel()(close)}</div>}
				</Show>
			</Show>
		</div>
	);
}
