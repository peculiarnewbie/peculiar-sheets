import {
	type CellRef,
	cellName,
	type Link,
	linkText,
	safeTarget,
} from "@peculiarnewbie/sheet-core";
import { createSignal, onSettled, Show } from "solid-js";
import { CopyButton } from "../CopyButton";
import type { Controller } from "./controller";
import { Icon } from "./Icon";

/** The link on a cell, or the form to write one. Shown next to the cell. */
export function LinkCard(props: { controller: Controller; cell: CellRef; style: string }) {
	const c = props.controller;
	const link = () => c.linkAt(props.cell);
	return (
		<div
			class="link-card"
			role="dialog"
			aria-label={`Link in ${cellName(props.cell)}`}
			style={props.style}
			onPointerDown={(event) => event.stopPropagation()}
			onClick={(event) => event.stopPropagation()}
			onDblClick={(event) => event.stopPropagation()}
			onContextMenu={(event) => event.stopPropagation()}
			onKeyDown={(event) => event.stopPropagation()}
		>
			<Show
				when={c.linking()}
				fallback={
					<Show when={link()}>
						{(shown) => <ShownLink controller={c} cell={props.cell} link={shown()} />}
					</Show>
				}
			>
				<LinkForm controller={c} cell={props.cell} />
			</Show>
		</div>
	);
}

function ShownLink(props: { controller: Controller; cell: CellRef; link: Link }) {
	const c = props.controller;
	const mayChange = () => c.session.role() !== "viewer" && c.isOwnLink(props.cell);
	const text = () => linkText(props.link).replace(/^#|^mailto:/, "");
	const place = () => (props.link.type === "Internal" ? props.link.location : undefined);
	return (
		<div class="shown-link">
			<Show
				when={safeTarget(props.link)}
				fallback={
					<Show
						when={place()}
						fallback={
							<span class="target" title="This kind of address can't be opened from here.">
								{text()}
							</span>
						}
					>
						{(location) => (
							<button
								type="button"
								class="link target"
								onClick={() => {
									c.followLink(location());
									c.focusGrid();
								}}
							>
								{text()}
							</button>
						)}
					</Show>
				}
			>
				{(target) => (
					<a class="link target" href={target()} target="_blank" rel="noopener noreferrer">
						{text()}
					</a>
				)}
			</Show>
			<CopyButton text={linkText(props.link)} compact />
			<Show when={mayChange()}>
				<button
					type="button"
					class="tool"
					title="Edit link (Ctrl+K)"
					aria-label="Edit link"
					onClick={() => c.startLink()}
				>
					<Icon name="edit" />
				</button>
				<button
					type="button"
					class="tool"
					title="Remove link"
					aria-label="Remove link"
					onClick={() => {
						c.removeLink(props.cell);
						c.focusGrid();
					}}
				>
					<Icon name="unlink" />
				</button>
			</Show>
		</div>
	);
}

function LinkForm(props: { controller: Controller; cell: CellRef }) {
	const c = props.controller;
	const known = c.linkAt(props.cell);
	const content = c.activeContent();
	const isFormula = content.startsWith("=");
	const [text, setText] = createSignal(content);
	const [address, setAddress] = createSignal(known ? linkText(known) : "");
	const [problem, setProblem] = createSignal("");
	let first: HTMLInputElement | undefined;
	onSettled(() => first?.focus({ preventScroll: true }));
	const close = () => {
		c.stopLink();
		c.focusGrid();
	};
	return (
		<form
			class="chart-form"
			onKeyDown={(event) => {
				if (event.key === "Escape") close();
				// The browser would go to its own search.
				if (event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey)) {
					event.preventDefault();
				}
			}}
			onSubmit={(event) => {
				event.preventDefault();
				const failed = c.saveLink(address(), isFormula ? undefined : text());
				if (failed) setProblem(failed);
				else c.focusGrid();
			}}
		>
			<Show when={!isFormula}>
				<label class="chart-field">
					Text
					<input
						spellcheck={false}
						value={text()}
						onInput={(event) => setText(event.currentTarget.value)}
					/>
				</label>
			</Show>
			<label class="chart-field">
				Link
				<input
					ref={first}
					spellcheck={false}
					autocomplete="off"
					placeholder="Web address, or cells such as Sheet2!B4"
					value={address()}
					onInput={(event) => setAddress(event.currentTarget.value)}
				/>
			</label>
			<Show when={problem()}>
				<p class="error" role="alert">
					{problem()}
				</p>
			</Show>
			<div class="form-actions">
				<button type="button" class="button quiet" onClick={close}>
					Cancel
				</button>
				<button type="submit" class="button primary">
					Apply
				</button>
			</div>
		</form>
	);
}
