import { type CellRef, cellName, type SheetId, type Thread } from "@peculiarnewbie/sheet-core";
import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import type { Controller } from "./controller";
import { Icon } from "./Icon";

const times = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

/** A text box that grows with what is written. Ctrl+Enter sends it. */
function Write(props: {
	label: string;
	action: string;
	/** Take over the keyboard when it appears. */
	focused?: boolean;
	/** True if it was sent, which empties the box. */
	send: (text: string) => boolean;
	cancel?: () => void;
}) {
	let field: HTMLTextAreaElement | undefined;
	const [text, setText] = createSignal("");
	const send = () => {
		if (field && props.send(field.value)) {
			field.value = "";
			setText("");
		}
	};
	createEffect(
		() => props.focused,
		(focused) => {
			if (focused) field?.focus({ preventScroll: true });
		},
	);
	return (
		<div class="write">
			<textarea
				ref={field}
				rows="1"
				maxlength="5000"
				placeholder={props.label}
				aria-label={props.label}
				onInput={(event) => setText(event.currentTarget.value)}
				onKeyDown={(event) => {
					event.stopPropagation();
					if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
						event.preventDefault();
						send();
					}
					if (event.key === "Escape") props.cancel?.();
				}}
			/>
			<Show when={text().trim() !== "" || props.cancel}>
				<div>
					<Show when={props.cancel}>
						{(cancel) => (
							<button type="button" class="button quiet" onClick={() => cancel()()}>
								Cancel
							</button>
						)}
					</Show>
					<button
						type="button"
						class="button primary"
						disabled={text().trim() === ""}
						onClick={send}
					>
						{props.action}
					</button>
				</div>
			</Show>
		</div>
	);
}

function ThreadView(props: {
	controller: Controller;
	sheet: SheetId;
	thread: Thread;
	/** Where the thread is, for lists that show threads from all over. */
	place?: { label: string; go?: () => void };
	focused?: boolean;
	replied?: () => void;
}) {
	const c = props.controller;
	const mayWrite = () => c.session.role() !== "viewer";
	return (
		<article class="thread">
			<header>
				<Show when={props.place} fallback={<span />}>
					{(place) => (
						<Show when={place().go} fallback={<small>{place().label}</small>}>
							{(go) => (
								<button type="button" class="link" onClick={() => go()()}>
									{place().label}
								</button>
							)}
						</Show>
					)}
				</Show>
				<Show when={mayWrite()}>
					<button
						type="button"
						class="link"
						onClick={() => c.resolve(props.sheet, props.thread.id, !props.thread.resolved)}
					>
						{props.thread.resolved ? "Reopen" : "Resolve"}
					</button>
				</Show>
				<Show when={mayWrite() && c.mayRemove(props.thread)}>
					<button
						type="button"
						class="tool"
						title="Delete comment"
						aria-label="Delete comment"
						onClick={() => {
							if (confirm("Delete this comment and its replies? This can't be undone.")) {
								c.removeThread(props.sheet, props.thread.id);
							}
						}}
					>
						<Icon name="trash" />
					</button>
				</Show>
			</header>
			<For each={props.thread.messages} keyed={(message) => message.id}>
				{(message) => (
					<div class="message">
						<b>{message().author.name}</b>
						<time>{times.format(message().at)}</time>
						<p>{message().text}</p>
					</div>
				)}
			</For>
			<Show when={mayWrite()}>
				<Write
					label="Reply"
					action="Reply"
					focused={props.focused ?? false}
					send={(text) => {
						const sent = c.reply(props.sheet, props.thread.id, text);
						if (sent) props.replied?.();
						return sent;
					}}
				/>
			</Show>
		</article>
	);
}

/** Open comments on a cell, next to it. */
export function CommentCard(props: { controller: Controller; cell: CellRef; style: string }) {
	const c = props.controller;
	const threads = createMemo(() => c.openThreadsAt(props.cell));
	const done = () => {
		c.stopComment();
		c.focusGrid();
	};
	return (
		<div
			class="comment-card"
			role="dialog"
			aria-label={`Comments on ${cellName(props.cell)}`}
			style={props.style}
			onPointerDown={(event) => event.stopPropagation()}
			onClick={(event) => event.stopPropagation()}
			onDblClick={(event) => event.stopPropagation()}
			onContextMenu={(event) => event.stopPropagation()}
		>
			<For each={threads()} keyed={(thread) => thread.id}>
				{(thread, index) => (
					<ThreadView
						controller={c}
						sheet={c.sheet()}
						thread={thread()}
						focused={c.composing() !== undefined && index() === threads().length - 1}
						replied={done}
					/>
				)}
			</For>
			<Show when={c.composing() && threads().length === 0}>
				<div class="thread">
					<Write
						label={`Comment on ${cellName(props.cell)}`}
						action="Comment"
						focused
						send={(text) => {
							c.comment(text);
							const sent = c.composing() === undefined;
							if (sent) c.focusGrid();
							return sent;
						}}
						cancel={done}
					/>
				</div>
			</Show>
		</div>
	);
}

/** Every comment in the document, including those whose cell is gone. */
export function CommentsPanel(props: { controller: Controller; close: () => void }) {
	const c = props.controller;
	const [showResolved, setShowResolved] = createSignal(false);
	const all = createMemo(() => {
		c.session.version();
		const book = c.session.book();
		return book.sheets().flatMap(({ id, name }) =>
			book
				.extras(id)
				.threads.toSorted(
					(a, b) =>
						(a.cell?.row ?? Number.POSITIVE_INFINITY) - (b.cell?.row ?? Number.POSITIVE_INFINITY),
				)
				.map((thread) => ({ sheet: id, name, thread })),
		);
	});
	const listed = createMemo(() => all().filter(({ thread }) => showResolved() || !thread.resolved));
	const resolvedCount = () => all().filter(({ thread }) => thread.resolved).length;
	const placeOf = (sheet: SheetId, name: string, { cell }: Thread) => {
		if (!cell) return { label: `${name}, on a cell that was deleted` };
		return {
			label: `${name}, ${cellName(cell)}`,
			go: () => {
				c.setSheet(sheet);
				c.goTo(cell, cell);
				c.focusGrid();
			},
		};
	};
	return (
		<aside class="side-panel" aria-label="Comments">
			<header>
				<h2>Comments</h2>
				<button class="tool" type="button" aria-label="Close" onClick={() => props.close()}>
					✕
				</button>
			</header>
			<div class="panel-body">
				<Show when={resolvedCount() > 0}>
					<label class="check panel-options">
						<input
							type="checkbox"
							checked={showResolved()}
							onChange={(event) => setShowResolved(event.currentTarget.checked)}
						/>
						Show resolved ({resolvedCount()})
					</label>
				</Show>
				<For
					each={listed()}
					keyed={({ thread }) => thread.id}
					fallback={
						<p class="panel-note">
							No open comments. Right-click a cell, or press Ctrl+Alt+M, to add one.
						</p>
					}
				>
					{(entry) => (
						<ThreadView
							controller={c}
							sheet={entry().sheet}
							thread={entry().thread}
							place={placeOf(entry().sheet, entry().name, entry().thread)}
						/>
					)}
				</For>
			</div>
		</aside>
	);
}
