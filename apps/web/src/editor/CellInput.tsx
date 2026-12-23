import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { Controller } from "./controller";
import { editingKey, gridKey } from "./keys";
import { colorText } from "./references";
import { COPIED_TYPE } from "./transfer";

interface CellInputProps {
	controller: Controller;
	/** "cell" also receives everything typed while nothing is being edited. */
	place: "cell" | "bar";
	label: string;
	style?: string;
	class?: string;
	pageRows?: number;
}

/** A text box showing the cell being edited. The one in the grid and the formula bar stay in step. */
export function CellInput(props: CellInputProps) {
	let input: HTMLTextAreaElement | undefined;
	const c = props.controller;
	const inCell = props.place === "cell";
	/** Whether the keys being pressed ask for values only. The paste itself doesn't say. */
	let valuesOnly = false;
	const [index, setIndex] = createSignal(0);
	const [chosen, setChosen] = createSignal(false);

	const text = createMemo(() => c.editing()?.text ?? (inCell ? "" : c.activeContent()));
	const parts = createMemo(() => colorText(text(), c.references(), c.currentReference()));

	createEffect(
		() => ({ editing: c.editing(), text: text() }),
		({ editing, text }) => {
			if (!input) return;
			const caret = editing?.caret ?? text.length;
			const moved = input.value !== text || (editing?.pointing && input.selectionStart !== caret);
			if (input.value !== text) input.value = text;
			if (moved && document.activeElement === input) input.setSelectionRange(caret, caret);
		},
	);
	createEffect(c.suggestions, () => {
		setIndex(0);
		setChosen(false);
	});

	const caretMoved = () => {
		if (input && c.editing()) c.setText(input.value, input.selectionStart);
	};

	return (
		<>
			<div class={`text-box ${props.class ?? ""}`} style={props.style}>
				{/* A text field has one colour, so the text people see is drawn behind it. */}
				<div class="written" aria-hidden="true">
					<For each={parts()}>
						{(part) => (
							<span
								class={{ current: Boolean(part.isCurrent) }}
								style={part.color && `color:${part.color}`}
							>
								{part.text}
							</span>
						)}
					</For>
				</div>
				<textarea
					ref={(element) => {
						input = element;
						if (inCell) c.setFocusTarget(element);
					}}
					rows="1"
					spellcheck="false"
					autocomplete="off"
					autocapitalize="off"
					aria-label={props.label}
					readonly={!inCell && c.session.role() === "viewer"}
					onFocus={() => {
						if (!inCell && !c.editing() && c.session.role() !== "viewer") c.startEditing();
					}}
					onInput={(event) => {
						const { value, selectionStart } = event.currentTarget;
						if (c.editing()) c.setText(value, selectionStart);
						else {
							c.startEditing({ text: value, mode: "enter" });
							if (!c.editing()) event.currentTarget.value = "";
						}
					}}
					onKeyDown={(event) => {
						valuesOnly = event.shiftKey && event.key.toLowerCase() === "v";
						if (event.isComposing) return;
						if (c.editing()) {
							editingKey(c, event, {
								index: index(),
								chosen: chosen(),
								move: (step) => {
									const count = c.suggestions().length;
									setIndex((current) => (current + step + count) % count);
									setChosen(true);
								},
							});
						} else if (inCell) gridKey(c, event, props.pageRows ?? 20);
					}}
					onKeyUp={caretMoved}
					onClick={caretMoved}
					onCopy={(event) => copy(event, false)}
					onCut={(event) => copy(event, true)}
					onPaste={(event) => {
						if (c.editing() || !inCell) return;
						event.preventDefault();
						const read = (type: string) => event.clipboardData?.getData(type) ?? "";
						const text = read("text/plain");
						const pasted = { text, html: read("text/html"), data: read(COPIED_TYPE) };
						if (text || pasted.html) c.paste(pasted, valuesOnly);
						valuesOnly = false;
					}}
				/>
			</div>
			<Show when={inCell && c.suggestions().length > 0}>
				<div class="suggestions" style={props.style} aria-hidden="true">
					<For each={c.suggestions()}>
						{(suggestion, position) => (
							<button
								type="button"
								tabindex="-1"
								class={{ active: position() === index() }}
								onPointerDown={(event) => {
									event.preventDefault();
									event.stopPropagation();
									c.acceptSuggestion(suggestion);
								}}
							>
								{suggestion.text}
								<Show when={suggestion.kind === "name"}>
									<small>Named range</small>
								</Show>
							</button>
						)}
					</For>
				</div>
			</Show>
		</>
	);

	function copy(event: ClipboardEvent, cut: boolean): void {
		if (c.editing() || !inCell) return;
		event.preventDefault();
		const copied = c.copy(cut);
		if (!copied) return;
		event.clipboardData?.setData("text/plain", copied.text);
		event.clipboardData?.setData(COPIED_TYPE, copied.data);
		if (copied.html) event.clipboardData?.setData("text/html", copied.html);
	}
}
