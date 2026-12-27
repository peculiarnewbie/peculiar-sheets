import type { Script } from "@peculiarnewbie/sheet-core";
import { createEffect, createMemo, onCleanup } from "solid-js";
import { call } from "../api";
import { createState } from "../state";
import type { Session } from "./session";

const SAVE_AFTER = 800;
const RETRY_AFTER = 5_000;

export type ScriptText = Omit<Script, "version">;

/** A script that was opened or written here. */
export interface HeldScript {
	text: ScriptText;
	/** As the server has it. Not there for a new script. */
	saved?: Script;
	/** What somebody else made of it while it changed here, too. Only one of the two can stay. */
	theirs?: Script;
	isSaving?: true;
	/** This text could not be saved. `isFinal`: nor will it be by trying again. */
	refused?: { text: ScriptText; message: string; isFinal: boolean };
}

export type Scripts = ReturnType<typeof createScripts>;

const EXAMPLE = `// Doubles every number in A1:A10.
const sheet = book.sheet();
const cells = sheet.range("A1:A10");
cells.values = cells.values.map(([value]) =>
  [typeof value === "number" ? value * 2 : value]);
`;

const isChanged = ({ text, saved }: HeldScript) =>
	saved?.name !== text.name || saved.code !== text.code;
const canSave = (script: HeldScript) =>
	isChanged(script) &&
	!script.theirs &&
	!script.isSaving &&
	!(script.refused?.isFinal && script.refused.text === script.text);

/**
 * The scripts that are kept with a document. What is written here is saved by itself, a moment
 * later. This outlives the panel that shows it, so that closing that loses nothing.
 */
export function createScripts(id: string, session: Session) {
	const [held, setHeld] = createState<Readonly<Record<string, HeldScript>>>({});
	const [chosen, setChosen] = createState<string | undefined>(undefined);
	const [deleted, setDeleted] = createState<{ id: string; text: ScriptText } | undefined>(
		undefined,
	);
	const [unreadable, setUnreadable] = createState<{ id: string; message: string } | undefined>(
		undefined,
	);
	/** Saves under way. */
	const saves = new Map<string, Promise<void>>();
	const path = (script: string) => `/documents/${id}/scripts/${script}`;

	function hold(script: string, value: HeldScript): void {
		setHeld({ ...held(), [script]: value });
	}
	function drop(script: string): void {
		const { [script]: _, ...rest } = held();
		setHeld(rest);
	}
	/** Does nothing if the script was deleted here meanwhile. */
	function change(script: string, update: (before: HeldScript) => HeldScript): void {
		const before = held()[script];
		if (before) hold(script, update(before));
	}

	/** Everything there is, or undefined until the server has said. */
	const list = createMemo((): { id: string; name: string; editedAt?: number }[] | undefined => {
		const known = session.scripts();
		if (!known) return undefined;
		const here = held();
		const fresh = Object.entries(here).filter(
			([key]) => !known.some((script) => script.id === key),
		);
		return [
			...known.map((script) => ({ ...script, name: here[script.id]?.text.name ?? script.name })),
			...fresh.map(([key, { text }]) => ({ id: key, name: text.name })),
		].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
	});
	/** The script to show, as long as it exists. */
	const open = createMemo(() => list()?.find((script) => script.id === chosen())?.id);

	/** The open script, if the server has something newer than what is here. */
	const outdated = createMemo(
		() => {
			const known = session.scripts()?.find((script) => script.id === open());
			if (!known || session.status() !== "online") return undefined;
			const here = held()[known.id];
			// If it changed here as well, saving finds out.
			const isBusy = here && (isChanged(here) || here.isSaving);
			return isBusy || known.version <= (here?.saved?.version ?? 0) ? undefined : known;
		},
		{ equals: (a, b) => a?.id === b?.id && a?.version === b?.version },
	);
	createEffect(outdated, (script) => {
		if (script) void load(script.id);
	});
	async function load(script: string): Promise<void> {
		setUnreadable(undefined);
		const answer = await call<Script>("GET", path(script));
		if (answer.isErr()) {
			setUnreadable({ id: script, message: answer.error.message });
			return;
		}
		const here = held()[script];
		if (here && (isChanged(here) || here.isSaving)) return;
		const { name, code } = answer.value;
		hold(script, { text: { name, code }, saved: answer.value });
	}

	/** Somebody deleted scripts. What changed here comes back when that is saved. */
	createEffect(session.scripts, (now, before) => {
		if (!now) return;
		for (const { id: script, name } of before ?? []) {
			const here = held()[script];
			const isBusy = here && (isChanged(here) || here.isSaving);
			if (isBusy || now.some((known) => known.id === script)) continue;
			if (chosen() === script) {
				setChosen(undefined);
				session.setNotice(`Somebody deleted “${name}”.`);
			}
			drop(script);
		}
	});

	createEffect(
		() =>
			session.status() === "online"
				? Object.entries(held()).filter(([, here]) => canSave(here))
				: [],
		(waiting) => {
			if (waiting.length === 0) return;
			const isRetry = waiting.every(([, { refused, text }]) => refused?.text === text);
			const timer = setTimeout(
				() => {
					for (const [script] of waiting) save(script);
				},
				isRetry ? RETRY_AFTER : SAVE_AFTER,
			);
			return () => clearTimeout(timer);
		},
	);
	function save(script: string): void {
		const here = held()[script];
		if (!here || !canSave(here)) return;
		const { refused: _, ...rest } = here;
		hold(script, { ...rest, isSaving: true });
		const saving = send(script, here).finally(() => saves.delete(script));
		saves.set(script, saving);
	}
	async function send(script: string, { text, saved }: HeldScript): Promise<void> {
		const version = saved?.version ?? 0;
		const answer = await call<{ version: number }>("PUT", path(script), { ...text, version });
		const isConflict = answer.isErr() && answer.error.status === 409;
		const theirs = isConflict ? await call<Script>("GET", path(script)) : undefined;
		change(script, ({ isSaving: _, ...here }) => {
			if (answer.isOk()) return { ...here, saved: { ...text, ...answer.value } };
			if (theirs?.isOk()) return { ...here, theirs: theirs.value };
			const { status, message } = answer.error;
			const isFinal = status >= 400 && status < 500 && !isConflict;
			return { ...here, refused: { text, message, isFinal } };
		});
	}

	/** On the way out there is no time to wait. */
	const saveAll = () => {
		for (const script of Object.keys(held())) {
			const underWay = saves.get(script);
			if (underWay) void underWay.then(() => save(script));
			else save(script);
		}
	};
	const onBeforeUnload = (event: BeforeUnloadEvent) => {
		if (!Object.values(held()).some(isChanged)) return;
		saveAll();
		event.preventDefault();
	};
	window.addEventListener("beforeunload", onBeforeUnload);
	onCleanup(() => {
		window.removeEventListener("beforeunload", onBeforeUnload);
		saveAll();
	});

	return {
		list,
		open,
		/** The open script's contents, once they are here. */
		current: () => held()[open() ?? ""],
		/** Why there are none. */
		problem: () => (unreadable()?.id === open() ? unreadable()?.message : undefined),
		/** Undefined shows the list again. */
		choose(script: string | undefined): void {
			setDeleted(undefined);
			setUnreadable(undefined);
			setChosen(script);
		},
		load,
		add(): void {
			const names = new Set(list()?.map(({ name }) => name));
			let number = 1;
			while (names.has(`Script ${number}`)) number++;
			const script = crypto.randomUUID();
			hold(script, { text: { name: `Script ${number}`, code: EXAMPLE } });
			setDeleted(undefined);
			setChosen(script);
		},
		write(script: string, text: Partial<ScriptText>): void {
			change(script, (here) => ({ ...here, text: { ...here.text, ...text } }));
		},
		/** Without waiting for a pause. */
		save,
		/** Settles which version stays when two people changed a script. */
		settle(script: string, keep: "mine" | "theirs"): void {
			change(script, ({ theirs, ...here }) => {
				if (!theirs) return here;
				const { name, code } = theirs;
				return { ...here, saved: theirs, ...(keep === "theirs" ? { text: { name, code } } : {}) };
			});
		},
		/** The script deleted last, until something else is done. */
		deleted,
		async remove(script: string): Promise<void> {
			const here = held()[script];
			if (chosen() === script) setChosen(undefined);
			setDeleted(undefined);
			drop(script);
			await saves.get(script); // or it would come back
			const answer = await call<Script>("DELETE", path(script));
			if (answer.isErr() && (answer.error.status !== 404 || !here)) {
				if (here) hold(script, here);
				session.setNotice(`That script wasn't deleted: ${answer.error.message}`);
				return;
			}
			const text = here?.text ?? answer.unwrapOr(undefined);
			if (text) setDeleted({ id: script, text: { name: text.name, code: text.code } });
		},
		bringBack(): void {
			const last = deleted();
			if (!last) return;
			setDeleted(undefined);
			hold(last.id, { text: last.text });
			save(last.id);
		},
	};
}
