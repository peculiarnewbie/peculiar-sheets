import { formatDelimited } from "@peculiarnewbie/sheet-core";
import { createEffect, createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { AuthPage } from "../AuthPage";
import type { Me } from "../api";
import { convert, download } from "../files/convert";
import { MenuButton } from "../Menu";
import { followLink } from "../navigation";
import { CellInput } from "./CellInput";
import { ChartPanel } from "./ChartPanel";
import { CommentsPanel } from "./Comments";
import { createController } from "./controller";
import { FindPanel } from "./FindPanel";
import { Grid } from "./Grid";
import { HistoryView } from "./HistoryView";
import { Icon } from "./Icon";
import { NameBox, NamesPanel } from "./NamesPanel";
import { RulesPanel } from "./RulesPanel";
import { ScriptPanel } from "./ScriptPanel";
import { SettingsDialog } from "./SettingsDialog";
import { ShareDialog } from "./ShareDialog";
import { SortDialog } from "./SortDialog";
import { createScripts, type Scripts } from "./scripts";
import { createSession, type Session } from "./session";
import { SheetTabs, Toolbar } from "./Toolbar";

const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

/** `me` is undefined until the server has said who this is. */
export function Editor(props: { id: string; me: Me | undefined }) {
	const session = createSession(props.id, () => props.me?.user ?? null);
	createEffect(session.title, (title) => {
		document.title = title || "Peculiar Sheets";
	});
	const scripts = createScripts(props.id, session);
	const [showsHistory, setShowsHistory] = createSignal(false);
	const isLoading = () => !props.me || session.status() === "loading";
	const isOpen = () => ["connecting", "online", "offline"].includes(session.status());
	const openedBy = () => (isOpen() ? props.me : undefined);
	/** Somebody without an account, who may have access after signing in. */
	const visitor = () => (session.status() === "denied" && !props.me?.user ? props.me : undefined);
	return (
		<Switch>
			<Match when={session.status() === "failed"}>
				<p class="page-message">
					The spreadsheet engine could not start. This browser may not support WebAssembly.
				</p>
			</Match>
			<Match when={isLoading()}>
				<p class="page-message">Loading…</p>
			</Match>
			<Match when={openedBy() && showsHistory()}>
				<HistoryView id={props.id} session={session} close={() => setShowsHistory(false)} />
			</Match>
			<Match when={openedBy()}>
				{(me) => (
					<Workspace
						id={props.id}
						me={me()}
						session={session}
						scripts={scripts}
						showHistory={() => setShowsHistory(true)}
					/>
				)}
			</Match>
			<Match when={visitor()}>
				{(me) => (
					<AuthPage me={me()} invite={undefined} onSignedIn={async () => location.reload()} />
				)}
			</Match>
			<Match when={session.status() === "denied"}>
				<div class="page-message">
					<p>This spreadsheet doesn't exist, or it hasn't been shared with you.</p>
					<a href="/" onClick={followLink}>
						Your spreadsheets
					</a>
				</div>
			</Match>
		</Switch>
	);
}

function Workspace(props: {
	id: string;
	me: Me;
	session: Session;
	scripts: Scripts;
	showHistory: () => void;
}) {
	const { session } = props;
	const c = createController(session);
	const [sharing, setSharing] = createSignal(false);
	const [sorting, setSorting] = createSignal(false);
	const [setting, setSetting] = createSignal(false);
	const [finding, setFinding] = createSignal<{ replace: boolean } | undefined>(undefined);
	const showsComments = () => c.panel()?.kind === "comments";
	const showsScripts = () => c.panel()?.kind === "scripts" && session.role() !== "viewer";
	/**
	 * The chart being edited, unless somebody deleted it. The same until the chart changes, so
	 * that other edits don't undo what is being typed about it.
	 */
	const edited = createMemo(
		() => {
			session.version();
			const panel = c.panel();
			if (panel?.kind !== "chart" || !session.book().sheetName(panel.sheet)) return undefined;
			const { charts } = session.book().extras(panel.sheet);
			const chart = charts.find(({ id }) => id === panel.chart);
			return chart && { sheet: panel.sheet, chart };
		},
		{ equals: (before, now) => before?.chart === now?.chart && before?.sheet === now?.sheet },
	);
	const closePanel = () => {
		c.setPanel(undefined);
		c.focusGrid();
	};
	const openFind = (replace: boolean) => {
		c.commit();
		setFinding({ replace: replace || (finding()?.replace ?? false) });
	};
	const saveState = () =>
		session.status() === "offline"
			? session.saving()
				? "Offline. Your changes will be saved when you reconnect."
				: "Offline"
			: session.saving()
				? "Saving…"
				: session.role() === "viewer"
					? "View only"
					: "Saved";

	async function exportXlsx(): Promise<void> {
		c.commit();
		session.setNotice("Preparing the file…");
		const result = await convert("export-xlsx", session.book().snapshot().bytes);
		session.setNotice(result.isErr() ? result.error.message : "");
		if (result.isOk()) download(`${session.title()}.xlsx`, result.value.output, XLSX);
	}
	function exportCsv(): void {
		c.commit();
		const book = session.book();
		const { rows, cols } = book.used(c.sheet());
		const text = Array.from({ length: rows }, (_, row) =>
			Array.from({ length: cols }, (_, col) => book.displayText(c.sheet(), row + 1, col + 1)),
		);
		download(`${session.title()}.csv`, formatDelimited(text, ","), "text/csv");
	}

	return (
		<div
			class="editor"
			onKeyDown={(event) => {
				const key = event.key.toLowerCase();
				if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
				if (key === "f" || key === "h") {
					// The browser's own search only sees the cells that are on screen.
					event.preventDefault();
					openFind(key === "h");
				} else if (key === "k" && !event.shiftKey) {
					event.preventDefault();
					c.startLink();
				}
			}}
		>
			<header class="editor-header">
				<Show when={props.me.user}>
					<a
						class="tool"
						href="/"
						title="Your spreadsheets"
						aria-label="Your spreadsheets"
						onClick={followLink}
					>
						<Icon name="home" />
					</a>
				</Show>
				<input
					class="title"
					aria-label="Spreadsheet name"
					value={session.title()}
					readonly={session.role() === "viewer"}
					onChange={(event) => {
						const title = event.currentTarget.value.trim();
						if (title) session.rename(title);
						else event.currentTarget.value = session.title();
					}}
					onKeyDown={(event) => {
						if (event.key !== "Enter") return;
						event.preventDefault(); // or the grid, now focused, would receive it
						c.focusGrid();
					}}
				/>
				<span class="save-state" role="status">
					{saveState()}
				</span>
				<div class="people">
					<For each={session.peers()} keyed={(peer) => peer.id}>
						{(peer) => (
							<span class="avatar" title={peer().name} style={`background:${peer().color}`}>
								{Array.from(peer().name)[0]?.toUpperCase()}
							</span>
						)}
					</For>
				</div>
				<button
					class="tool"
					type="button"
					title="Find and replace (Ctrl+F)"
					aria-label="Find and replace"
					onClick={() => openFind(true)}
				>
					<Icon name="find" />
				</button>
				<button
					class={{ tool: true, pressed: showsComments() }}
					type="button"
					title="All comments"
					aria-label="All comments"
					aria-pressed={showsComments() ? "true" : "false"}
					onClick={() => c.setPanel(showsComments() ? undefined : { kind: "comments" })}
				>
					<Icon name="comment" />
				</button>
				<Show when={session.role() !== "viewer"}>
					<button
						class={{ tool: true, pressed: showsScripts() }}
						type="button"
						title="Scripts"
						aria-label="Scripts"
						aria-pressed={showsScripts() ? "true" : "false"}
						onClick={() => {
							c.commit();
							c.setPanel(showsScripts() ? undefined : { kind: "scripts" });
						}}
					>
						<Icon name="script" />
					</button>
					<button
						class="tool"
						type="button"
						title="Version history"
						aria-label="Version history"
						onClick={() => {
							c.commit();
							props.showHistory();
						}}
					>
						<Icon name="history" />
					</button>
					<button
						class="tool"
						type="button"
						title="Settings"
						aria-label="Settings"
						onClick={() => {
							c.commit();
							setSetting(true);
						}}
					>
						<Icon name="settings" />
					</button>
				</Show>
				<MenuButton
					label="Download"
					class="button"
					items={[
						{ label: "Excel (.xlsx)", run: () => void exportXlsx() },
						{ label: "This sheet as .csv", run: exportCsv },
					]}
				>
					Download
				</MenuButton>
				<Show when={session.role() === "owner"}>
					<button class="button primary" type="button" onClick={() => setSharing(true)}>
						<Icon name="share" /> Share
					</button>
				</Show>
			</header>
			<Show when={session.role() !== "viewer"}>
				<Toolbar controller={c} onCustomSort={() => setSorting(true)} />
			</Show>
			<div class="formula-bar">
				<NameBox controller={c} />
				<CellInput controller={c} place="bar" class="formula" label="Contents of the active cell" />
			</div>
			<div class="workspace">
				<Grid controller={c} />
				<Show when={finding()}>
					{(request) => (
						<FindPanel
							controller={c}
							request={request()}
							close={() => {
								setFinding(undefined);
								c.focusGrid();
							}}
						/>
					)}
				</Show>
				<Show when={showsComments()}>
					<CommentsPanel controller={c} close={closePanel} />
				</Show>
				<Show when={c.panel()?.kind === "names"}>
					<NamesPanel controller={c} close={closePanel} />
				</Show>
				<Show when={c.panel()?.kind === "rules"}>
					<RulesPanel controller={c} close={closePanel} />
				</Show>
				<Show when={showsScripts()}>
					<ScriptPanel controller={c} id={props.id} scripts={props.scripts} close={closePanel} />
				</Show>
				<Show when={edited()}>
					{(open) => (
						<ChartPanel
							controller={c}
							sheet={open().sheet}
							chart={open().chart}
							close={closePanel}
						/>
					)}
				</Show>
			</div>
			<SheetTabs controller={c} />
			<Show when={session.notice()}>
				<div class="toast" role="alert">
					{session.notice()}
					<button type="button" aria-label="Dismiss" onClick={() => session.setNotice("")}>
						✕
					</button>
				</div>
			</Show>
			<Show when={sharing()}>
				<ShareDialog id={props.id} close={() => setSharing(false)} />
			</Show>
			<Show when={setting()}>
				<SettingsDialog
					controller={c}
					close={() => {
						setSetting(false);
						c.focusGrid();
					}}
				/>
			</Show>
			<Show when={sorting()}>
				<SortDialog
					controller={c}
					close={() => {
						setSorting(false);
						c.focusGrid();
					}}
				/>
			</Show>
		</div>
	);
}
