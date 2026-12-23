import { createSignal, For, Show } from "solid-js";
import { call } from "../api";
import type { Controller } from "./controller";

interface Outcome {
	changes: { count: number; cells: { cell: string; before: string; after: string }[] };
	logs: string[];
	result?: unknown;
	error?: string;
	line?: number;
	/** The revision that the edit became. */
	revision?: number;
}

const EXAMPLE = `// Doubles every number in A1:A10.
const sheet = book.sheet();
const cells = sheet.range("A1:A10");
cells.values = cells.values.map(([value]) =>
  [typeof value === "number" ? value * 2 : value]);
`;

/** Not kept in the document yet: a script is gone when the page is. */
const [code, setCode] = createSignal(EXAMPLE);

/** Runs a script on the server, or tries what it would do. */
export function ScriptPanel(props: { controller: Controller; id: string; close: () => void }) {
	const { session } = props.controller;
	const [running, setRunning] = createSignal(false);
	const [outcome, setOutcome] = createSignal<Outcome | undefined>(undefined);
	const [problem, setProblem] = createSignal("");
	/** The script reads what the server has. */
	const waits = () => running() || session.saving() || session.status() === "offline";

	async function run(dryRun: boolean): Promise<void> {
		setRunning(true);
		setProblem("");
		setOutcome(undefined);
		const answer = await call<Outcome>("POST", `/documents/${props.id}/scripts`, {
			code: code(),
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
		<aside class="side-panel script-panel" aria-label="Script">
			<header>
				<h2>Script</h2>
				<button class="tool" type="button" aria-label="Close" onClick={() => props.close()}>
					✕
				</button>
			</header>
			<div class="panel-body chart-form">
				<textarea
					class="script-code"
					aria-label="Script"
					spellcheck="false"
					value={code()}
					onInput={(event) => setCode(event.currentTarget.value)}
				/>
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
		</aside>
	);
}
