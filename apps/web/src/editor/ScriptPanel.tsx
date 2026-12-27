import { createSignal, For, Show } from "solid-js";
import { call } from "../api";
import type { Controller } from "./controller";
import { Icon } from "./Icon";
import type { HeldScript, Scripts } from "./scripts";

interface Outcome {
	changes: { count: number; cells: { cell: string; before: string; after: string }[] };
	logs: string[];
	result?: unknown;
	error?: string;
	line?: number;
	/** The revision that the edit became. */
	revision?: number;
}

const moment = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

interface ScriptPanelProps {
	controller: Controller;
	id: string;
	scripts: Scripts;
	close: () => void;
}

/** The scripts that are kept with this document, and the one being written. */
export function ScriptPanel(props: ScriptPanelProps) {
	const { scripts } = props;
	return (
		<aside class="side-panel script-panel" aria-label="Scripts">
			<header>
				<Show when={scripts.open()} fallback={<h2>Scripts</h2>}>
					<div class="script-title">
						<button
							class="tool"
							type="button"
							title="All scripts"
							aria-label="All scripts"
							onClick={() => scripts.choose(undefined)}
						>
							<Icon name="back" />
						</button>
						<Show when={scripts.current()}>
							{(script) => <ScriptName scripts={scripts} script={script()} />}
						</Show>
					</div>
				</Show>
				<button class="tool" type="button" aria-label="Close" onClick={() => props.close()}>
					✕
				</button>
			</header>
			<div class="panel-body">
				<Show when={scripts.open()} keyed fallback={<ScriptList scripts={scripts} />}>
					{(open) => (
						<Show when={scripts.current()} fallback={<Unavailable scripts={scripts} open={open} />}>
							{(script) => (
								<ScriptEditor
									controller={props.controller}
									document={props.id}
									scripts={scripts}
									open={open}
									script={script()}
								/>
							)}
						</Show>
					)}
				</Show>
			</div>
		</aside>
	);
}

function ScriptList(props: { scripts: Scripts }) {
	const { scripts } = props;
	return (
		<Show when={scripts.list()} fallback={<p class="panel-note">Loading…</p>}>
			{(list) => (
				<>
					<Show when={scripts.deleted()}>
						{(last) => (
							<div class="script-deleted" role="status">
								Deleted “{last().text.name}”.
								<button type="button" class="button quiet" onClick={() => scripts.bringBack()}>
									Undo
								</button>
							</div>
						)}
					</Show>
					<ul class="panel-list">
						<For
							each={list()}
							keyed={({ id }) => id}
							fallback={
								<li class="panel-note">
									No scripts yet. A script is a bit of JavaScript that reads and changes this
									spreadsheet. Everyone who may edit can see and run it.
								</li>
							}
						>
							{(script) => (
								<li>
									<button
										type="button"
										class="panel-item"
										onClick={() => scripts.choose(script().id)}
									>
										<span>
											{script().name}
											<Show when={script().editedAt}>
												{(at) => <small>Changed {moment.format(at())}</small>}
											</Show>
										</span>
									</button>
									<div class="panel-actions">
										<button
											type="button"
											class="tool"
											title="Delete"
											aria-label={`Delete ${script().name}`}
											onClick={() => void scripts.remove(script().id)}
										>
											<Icon name="trash" />
										</button>
									</div>
								</li>
							)}
						</For>
					</ul>
					<button type="button" class="button panel-add" onClick={() => scripts.add()}>
						New script
					</button>
				</>
			)}
		</Show>
	);
}

function Unavailable(props: { scripts: Scripts; open: string }) {
	return (
		<Show when={props.scripts.problem()} fallback={<p class="panel-note">Loading…</p>}>
			{(problem) => (
				<div class="chart-form">
					<p class="error" role="alert">
						{problem()}
					</p>
					<button type="button" class="button" onClick={() => void props.scripts.load(props.open)}>
						Try again
					</button>
				</div>
			)}
		</Show>
	);
}

function ScriptName(props: { scripts: Scripts; script: HeldScript }) {
	const name = () => props.script.text.name;
	return (
		<input
			aria-label="Script name"
			maxlength="100"
			spellcheck="false"
			value={name()}
			onChange={(event) => {
				const typed = event.currentTarget.value.trim();
				const open = props.scripts.open();
				if (typed && open) props.scripts.write(open, { name: typed });
				else event.currentTarget.value = name();
			}}
			onKeyDown={(event) => {
				if (event.key === "Enter") event.currentTarget.blur();
			}}
		/>
	);
}

function ScriptEditor(props: {
	controller: Controller;
	document: string;
	scripts: Scripts;
	open: string;
	script: HeldScript;
}) {
	const { scripts, open } = props;
	const { session } = props.controller;
	const [running, setRunning] = createSignal(false);
	const [outcome, setOutcome] = createSignal<Outcome | undefined>(undefined);
	const [problem, setProblem] = createSignal("");
	/** The script reads what the server has. */
	const waits = () => running() || session.saving() || session.status() === "offline";

	const saveState = () => {
		const { text, saved, theirs, refused } = props.script;
		if (theirs) return "Not saved";
		if (refused?.text === text) return `Not saved: ${refused.message}`;
		if (saved?.name === text.name && saved.code === text.code) return "Saved";
		return session.status() === "offline"
			? "Offline. This will be saved when you reconnect."
			: "Saving…";
	};

	async function run(dryRun: boolean): Promise<void> {
		scripts.save(open);
		setRunning(true);
		setProblem("");
		setOutcome(undefined);
		const answer = await call<Outcome>("POST", `/documents/${props.document}/run`, {
			code: props.script.text.code,
			dryRun,
			timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
		});
		setRunning(false);
		if (answer.isErr()) return void setProblem(answer.error.message);
		const { error, line } = answer.value;
		if (error !== undefined) setProblem(line === undefined ? error : `Line ${line}: ${error}`);
		setOutcome(answer.value);
	}
	const summary = ({ changes, revision }: Outcome) => {
		if (changes.count === 0) return "Nothing changed";
		const cells = changes.count === 1 ? "1 cell" : `${changes.count.toLocaleString()} cells`;
		return revision === undefined ? `${cells} would change` : `${cells} changed`;
	};

	return (
		<div class="chart-form">
			<Show when={props.script.theirs}>
				{(theirs) => (
					<div class="script-choice" role="alert">
						<p class="panel-hint">
							Somebody else changed this script while you did. Which version should stay?
						</p>
						<details>
							<summary>Show theirs</summary>
							<Show when={theirs().name !== props.script.text.name}>
								<p class="panel-hint">Its name is “{theirs().name}”.</p>
							</Show>
							<pre class="script-log">{theirs().code}</pre>
						</details>
						<div class="form-actions">
							<button type="button" class="button" onClick={() => scripts.settle(open, "theirs")}>
								Use theirs
							</button>
							<button type="button" class="button" onClick={() => scripts.settle(open, "mine")}>
								Keep mine
							</button>
						</div>
					</div>
				)}
			</Show>
			<textarea
				class="script-code"
				aria-label="Code"
				spellcheck="false"
				value={props.script.text.code}
				onInput={(event) => scripts.write(open, { code: event.currentTarget.value })}
			/>
			<div class="script-bar">
				<p class="panel-hint" role="status">
					{saveState()}
				</p>
				<div class="form-actions">
					<button type="button" class="button" disabled={waits()} onClick={() => void run(true)}>
						Try
					</button>
					<button
						type="button"
						class="button primary"
						disabled={waits()}
						onClick={() => void run(false)}
					>
						Run
					</button>
				</div>
			</div>
			<Show when={problem()}>
				<p class="error" role="alert">
					{problem()}
				</p>
			</Show>
			<Show when={outcome()}>
				{(done) => (
					<>
						<Show when={done().logs.length > 0}>
							<pre class="script-log">{done().logs.join("\n")}</pre>
						</Show>
						<Show when={done().result !== undefined}>
							<pre class="script-log">{JSON.stringify(done().result, null, 2)}</pre>
						</Show>
						<Show when={done().error === undefined}>
							<p class="panel-hint">{summary(done())}</p>
							<ul class="script-changes">
								<For each={done().changes.cells} keyed={({ cell }) => cell}>
									{(change) => (
										<li>
											<b>{change().cell}</b> {change().before && `${change().before} `}→{" "}
											{change().after}
										</li>
									)}
								</For>
							</ul>
						</Show>
					</>
				)}
			</Show>
		</div>
	);
}
