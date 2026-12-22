import type { DefinedName } from "@peculiarnewbie/sheet-core";
import { createSignal, For, onSettled, Show } from "solid-js";
import { MenuButton } from "../Menu";
import type { Controller } from "./controller";
import { Icon } from "./Icon";

/** Names on different sheets can be the same. */
const keyOf = ({ name, scope }: DefinedName) => `${scope ?? ""}!${name}`;

/** Shows the selected cells. An address or a name typed there goes there; a new one is given. */
export function NameBox(props: { controller: Controller }) {
	const c = props.controller;
	const label = () => c.selectedName() ?? c.addressLabel();
	const mayEdit = () => c.session.role() !== "viewer";
	const items = () => [
		...c.names().map((known) => {
			const place = c.placeOf(known);
			return {
				label: known.name,
				detail: c.meaningOf(known),
				disabled: !place,
				run: () => {
					if (place) c.goToPlace(place);
					c.focusGrid();
				},
			};
		}),
		...(mayEdit()
			? [
					{
						label: "Manage named ranges…",
						separated: c.names().length > 0,
						run: () => c.setPanel({ kind: "names" }),
					},
				]
			: []),
	];
	return (
		<div class="name-box">
			<input
				aria-label="Go to cell"
				spellcheck={false}
				autocomplete="off"
				value={label()}
				onFocus={(event) => event.currentTarget.select()}
				onBlur={(event) => {
					event.currentTarget.value = label();
				}}
				onKeyDown={(event) => {
					if (event.key === "Escape") c.focusGrid();
					if (event.key !== "Enter") return;
					event.preventDefault(); // or the grid, now focused, would receive it
					c.useName(event.currentTarget.value);
					c.focusGrid();
				}}
			/>
			<Show when={items().length > 0}>
				<MenuButton label="Named ranges" items={items()}>
					<Icon name="down" />
				</MenuButton>
			</Show>
		</div>
	);
}

/** Every named range in the document. */
export function NamesPanel(props: { controller: Controller; close: () => void }) {
	const c = props.controller;
	/** The name being edited, or a new one. */
	const [chosen, setChosen] = createSignal<string | undefined>(undefined);
	const mayEdit = () => c.session.role() !== "viewer";
	const sheetOf = ({ scope }: DefinedName) =>
		scope === undefined ? undefined : c.sheets().find(({ id }) => id === scope)?.name;
	const form = (known?: DefinedName) => (
		<NameForm controller={c} known={known} close={() => setChosen(undefined)} />
	);
	return (
		<aside class="side-panel" aria-label="Named ranges">
			<header>
				<h2>Named ranges</h2>
				<button class="tool" type="button" aria-label="Close" onClick={() => props.close()}>
					✕
				</button>
			</header>
			<div class="panel-body">
				<ul class="panel-list">
					<For
						each={c.names()}
						keyed={keyOf}
						fallback={
							<li class="panel-note">
								No named ranges yet. With a name such as “prices” for B2:B20, a formula can say
								=SUM(prices).
							</li>
						}
					>
						{(known) => (
							<li>
								<Show
									when={mayEdit() && chosen() === keyOf(known())}
									fallback={
										<>
											<button
												type="button"
												class="panel-item"
												disabled={!c.placeOf(known())}
												onClick={() => {
													const place = c.placeOf(known());
													if (place) c.goToPlace(place);
													c.focusGrid();
												}}
											>
												<span>
													{known().name}
													<small>{c.meaningOf(known())}</small>
													<Show when={sheetOf(known())}>
														{(sheet) => <small>Only for formulas on {sheet()}</small>}
													</Show>
												</span>
											</button>
											<Show when={mayEdit()}>
												<div class="panel-actions">
													<button
														type="button"
														class="tool"
														title="Edit"
														aria-label={`Edit ${known().name}`}
														onClick={() => setChosen(keyOf(known()))}
													>
														<Icon name="edit" />
													</button>
													<button
														type="button"
														class="tool"
														title="Delete"
														aria-label={`Delete ${known().name}`}
														onClick={() => c.removeName(known())}
													>
														<Icon name="trash" />
													</button>
												</div>
											</Show>
										</>
									}
								>
									{form(known())}
								</Show>
							</li>
						)}
					</For>
				</ul>
				<Show when={mayEdit()}>
					<Show
						when={chosen() === "new"}
						fallback={
							<button type="button" class="button panel-add" onClick={() => setChosen("new")}>
								Add a named range
							</button>
						}
					>
						{form()}
					</Show>
				</Show>
			</div>
		</aside>
	);
}

function NameForm(props: {
	controller: Controller;
	known: DefinedName | undefined;
	close: () => void;
}) {
	const c = props.controller;
	const { known } = props;
	const selected = () => c.meaningOf({ name: "", formula: c.selectedReference() });
	const [name, setName] = createSignal(known?.name ?? "");
	const [meaning, setMeaning] = createSignal(known ? c.meaningOf(known) : selected());
	const [problem, setProblem] = createSignal("");
	let first: HTMLInputElement | undefined;
	onSettled(() => first?.focus());
	return (
		<form
			class="chart-form"
			onSubmit={(event) => {
				event.preventDefault();
				const failed = c.saveName({ name: name(), meaning: meaning() }, known);
				if (failed) setProblem(failed);
				else props.close();
			}}
		>
			<label class="chart-field">
				Name
				<input
					ref={first}
					maxlength="255"
					spellcheck={false}
					value={name()}
					onInput={(event) => setName(event.currentTarget.value)}
				/>
			</label>
			<label class="chart-field">
				Cells, or a formula
				<input
					spellcheck={false}
					value={meaning()}
					onInput={(event) => setMeaning(event.currentTarget.value)}
				/>
			</label>
			<button type="button" class="button" onClick={() => setMeaning(selected())}>
				Use the selected cells
			</button>
			<Show when={problem()}>
				<p class="error" role="alert">
					{problem()}
				</p>
			</Show>
			<div class="form-actions">
				<button type="button" class="button quiet" onClick={() => props.close()}>
					Cancel
				</button>
				<button type="submit" class="button primary">
					Done
				</button>
			</div>
		</form>
	);
}
