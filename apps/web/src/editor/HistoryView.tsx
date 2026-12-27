import { decodeSnapshot, Workbook } from "@peculiarnewbie/sheet-core";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { call } from "../api";
import { createController } from "./controller";
import { Grid } from "./Grid";
import { Icon } from "./Icon";
import type { Session } from "./session";
import { SheetTabs } from "./Toolbar";

/** As the server lists them, newest first. */
interface Version {
	revision: number;
	to?: number;
	people: string[];
	restored?: { revision: number; at?: number };
}

const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "long" });
const moment = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const describe = (at: number | undefined) =>
	at === undefined ? "the beginning" : moment.format(at);

function dayName(at: number): string {
	const today = new Date();
	const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
	const name = day.format(at);
	if (name === day.format(today)) return "Today";
	return name === day.format(yesterday) ? "Yesterday" : name;
}

/** Look at earlier versions of a document, and go back to one. */
export function HistoryView(props: { id: string; session: Session; close: () => void }) {
	const [versions, setVersions] = createSignal<Version[]>([]);
	const [next, setNext] = createSignal<number | undefined>(undefined);
	const [chosen, setChosen] = createSignal<Version | undefined>(undefined);
	const [book, setBook] = createSignal<Workbook | undefined>(undefined);
	const [problem, setProblem] = createSignal("");
	const [busy, setBusy] = createSignal(false);
	let latest = 0;
	onCleanup(() => {
		latest = -1;
	});

	async function list(before?: number): Promise<void> {
		const query = before === undefined ? "" : `?before=${before}`;
		const page = await call<{ versions: Version[]; next?: number }>(
			"GET",
			`/documents/${props.id}/versions${query}`,
		);
		if (latest < 0) return;
		if (page.isErr()) {
			setProblem(page.error.message);
			return;
		}
		setVersions((known) => [...known, ...page.value.versions]);
		setNext(page.value.next);
		const [first] = page.value.versions;
		if (before === undefined && first) await show(first);
	}

	async function show(version: Version): Promise<void> {
		const request = ++latest;
		setChosen(version);
		setProblem("");
		const path = `/api/documents/${props.id}/versions/${version.revision}`;
		const response = await fetch(path).catch(() => undefined);
		const buffer = response?.ok ? await response.arrayBuffer().catch(() => undefined) : undefined;
		if (request !== latest) return;
		if (!buffer) setProblem("This version could not be loaded.");
		setBook(buffer && Workbook.load(decodeSnapshot(buffer)));
	}

	async function restore(version: Version): Promise<void> {
		setBusy(true);
		const path = `/documents/${props.id}/versions/${version.revision}/restore`;
		const result = await call("POST", path);
		// Everyone now has to load the document again. That may have begun before
		// this answer came, which took this page away; it must not come back.
		if (result.isOk()) props.close();
		if (latest < 0) return;
		setBusy(false);
		if (result.isErr()) setProblem(result.error.message);
	}

	void list();
	const days = createMemo(() => {
		const groups: { name: string; versions: Version[] }[] = [];
		for (const version of versions()) {
			const name = version.to === undefined ? "The beginning" : dayName(version.to);
			const last = groups.at(-1);
			if (last?.name === name) last.versions.push(version);
			else groups.push({ name, versions: [version] });
		}
		return groups;
	});
	const isCurrent = (version: Version | undefined) => version === versions()[0];
	const label = (version: Version | undefined) => {
		if (!version) return "";
		if (isCurrent(version)) return "Current version";
		return version.to === undefined ? "As it was created" : moment.format(version.to);
	};

	return (
		<div class="editor">
			<header class="editor-header">
				<button class="button" type="button" onClick={() => props.close()}>
					<Icon name="back" /> Back
				</button>
				<b class="history-title">{props.session.title()}</b>
				<span class="save-state" role="status">
					{label(chosen())}
				</span>
				<Show when={!isCurrent(chosen()) ? chosen() : undefined}>
					{(version) => (
						<button
							class="button primary restore"
							type="button"
							disabled={busy()}
							onClick={() => void restore(version())}
						>
							Restore this version
						</button>
					)}
				</Show>
			</header>
			<div class="workspace">
				<div class="history-main">
					<Show when={problem()}>
						<p class="page-message" role="alert">
							{problem()}
						</p>
					</Show>
					<Show when={book()} keyed>
						{(contents) => <Preview book={contents} />}
					</Show>
				</div>
				<aside class="side-panel" aria-label="Version history">
					<header>
						<h2>Version history</h2>
					</header>
					<div class="panel-body history-list">
						<For each={days()}>
							{(group) => (
								<section>
									<h3>{group.name}</h3>
									<For each={group.versions}>
										{(version) => (
											<button
												type="button"
												class={{ version: true, current: chosen() === version }}
												aria-current={chosen() === version ? "true" : undefined}
												onClick={() => void show(version)}
											>
												<b>
													{version.to === undefined
														? "As it was created"
														: clock.format(version.to)}
													{isCurrent(version) ? ", current version" : ""}
												</b>
												<Show when={version.restored}>
													{(source) => <span>Went back to {describe(source().at)}</span>}
												</Show>
												<span>{version.people.join(", ")}</span>
											</button>
										)}
									</For>
								</section>
							)}
						</For>
						<Show when={next()}>
							{(before) => (
								<button type="button" class="button" onClick={() => void list(before())}>
									Older versions
								</button>
							)}
						</Show>
					</div>
				</aside>
			</div>
		</div>
	);
}

/** The grid as people know it, with a document that nothing can change. */
function Preview(props: { book: Workbook }) {
	const { book } = props;
	const nothing = () => {};
	const c = createController({
		author: { name: "" },
		status: () => "online",
		title: () => "",
		role: () => "viewer",
		peers: () => [],
		scripts: () => undefined,
		saving: () => false,
		notice: () => "",
		setNotice: nothing,
		version: () => 0,
		book: () => book,
		canUndo: () => false,
		canRedo: () => false,
		edit: () => false,
		request: nothing,
		undo: nothing,
		redo: nothing,
		setCursor: nothing,
		onRemoteEdit: nothing,
		rename: nothing,
	});
	// Not before everything that reads it is gone.
	onCleanup(() => setTimeout(() => book.dispose()));
	return (
		<>
			<Grid controller={c} keepFocus />
			<SheetTabs controller={c} />
		</>
	);
}
