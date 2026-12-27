import {
	type Area,
	CLOSE,
	type ClientMessage,
	decodeSnapshot,
	HEARTBEAT,
	type Message,
	OPENING_HEADER,
	type Op,
	type Opening,
	type Peer,
	Replica,
	type Role,
	type ScriptInfo,
	type ServerMessage,
	type SheetId,
	type Workbook,
} from "@peculiarnewbie/sheet-core";
import { type Accessor, createSignal, onCleanup } from "solid-js";
import { call, type User } from "../api";
import { startEngine } from "../engine";
import { takeNews } from "../navigation";
import { createState } from "../state";

const CURSOR_INTERVAL = 100;
const HEARTBEAT_INTERVAL = 10_000;

/** "connecting": the document is up to date and usable, but the server hasn't answered yet. */
export type Status = "loading" | "connecting" | "online" | "offline" | "denied" | "failed";

export interface Session {
	/** Who comments from here are by. */
	author: Message["author"];
	status: Accessor<Status>;
	title: Accessor<string>;
	role: Accessor<Role>;
	peers: Accessor<Peer[]>;
	/** Undefined for people who may not edit, and until the server has said. */
	scripts: Accessor<ScriptInfo[] | undefined>;
	saving: Accessor<boolean>;
	notice: Accessor<string>;
	setNotice(text: string): void;
	/**
	 * Changes whenever anything in the document may have changed. The workbook is
	 * not reactive itself: read this first, then ask `book()`.
	 */
	version: Accessor<number>;
	book(): Workbook;
	canUndo(): boolean;
	canRedo(): boolean;
	/** False if nothing changed; the reason is shown as a notice. */
	edit(ops: Op[]): boolean;
	/** For creating and arranging sheets; see Replica.request. */
	request(ops: Op[]): void;
	undo(): void;
	redo(): void;
	setCursor(sheet: SheetId, area: Area): void;
	/** Hear about edits made by others, until the calling component is disposed. */
	onRemoteEdit(listener: (ops: readonly Op[]) => void): void;
	rename(title: string): void;
}

/** Connects to a document and keeps it in sync until the owning component is disposed. */
export function createSession(id: string, user: Accessor<User | null>): Session {
	const [status, setStatus] = createSignal<Status>("loading");
	const [title, setTitle] = createSignal("");
	const [role, setRole] = createSignal<Role>("viewer");
	const [peers, setPeers] = createSignal<Peer[]>([]);
	const [scripts, setScripts] = createSignal<ScriptInfo[] | undefined>(undefined);
	const [saving, setSaving] = createSignal(false);
	const [notice, setNotice] = createSignal(takeNews());
	const [version, setVersion] = createState<number>(0);
	let replica: Replica | undefined;
	let socket: WebSocket | undefined;
	let disposed = false;
	/** Whether anything arrived since the last heartbeat. */
	let isAlive = true;
	/** Bytes that were waiting to be sent at the last heartbeat. */
	let unsent = 0;
	let attempts = 0;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let cursor: { sheet: SheetId; area: Area } | undefined;
	let cursorTimer: ReturnType<typeof setTimeout> | undefined;
	const remoteListeners = new Set<(ops: readonly Op[]) => void>();
	/** Same as role(), readable before pending signal writes are flushed. */
	let currentRole: Role = "viewer";

	function transmit(message: ClientMessage): void {
		if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
	}

	function changed(ops: readonly Op[], origin: "local" | "remote"): void {
		if (origin === "remote") for (const listener of remoteListeners) listener(ops);
		setSaving(replica?.hasUnsavedChanges ?? false);
		setVersion(version() + 1);
	}

	function receive(message: ServerMessage): void {
		switch (message.t) {
			case "welcome":
				currentRole = message.role;
				setRole(message.role);
				setTitle(message.title);
				setPeers(message.peers);
				setScripts(message.scripts);
				return;
			case "ready":
				attempts = 0;
				replica?.reconnected();
				setStatus("online");
				if (cursor) transmit({ t: "cursor", ...cursor });
				return;
			case "commit":
				replica?.receive(message.commit);
				setSaving(replica?.hasUnsavedChanges ?? false);
				return;
			case "rejected":
				setNotice(`That change wasn't saved: ${message.message}`);
				replica?.reject(message.id);
				return;
			case "peer":
				setPeers((list) => [...list.filter((peer) => peer.id !== message.peer.id), message.peer]);
				return;
			case "left":
				setPeers((list) => list.filter((peer) => peer.id !== message.id));
				return;
			case "document":
				setTitle(message.title);
				return;
			case "scripts":
				setScripts(message.scripts);
				return;
		}
	}

	const engine = startEngine().then(
		() => true,
		(cause) => {
			console.error("Could not start the spreadsheet engine", cause);
			return false;
		},
	);

	async function download(): Promise<
		{ buffer: ArrayBuffer; opening: Opening | undefined } | "denied" | "unreachable"
	> {
		const response = await fetch(`/api/documents/${id}/snapshot`).catch(() => undefined);
		if (response?.status === 404) return "denied";
		const buffer = response?.ok ? await response.arrayBuffer().catch(() => undefined) : undefined;
		if (!buffer) return "unreachable";
		const header = response?.headers.get(OPENING_HEADER);
		return { buffer, opening: header ? JSON.parse(decodeURIComponent(header)) : undefined };
	}

	/** Fetch the latest stored version; the socket then delivers whatever came after it. */
	async function load(): Promise<"loaded" | "denied" | "unreachable" | "failed"> {
		const [stored, hasEngine] = await Promise.all([download(), engine]);
		if (!hasEngine) return "failed";
		if (typeof stored === "string") return stored;
		if (disposed) return "loaded";
		const snapshot = decodeSnapshot(stored.buffer);
		replica = new Replica(snapshot, snapshot.revision, {
			send: (submission) => transmit({ t: "submit", ...submission }),
			changed,
		});
		// Until the server is ready, edits wait as they do when offline.
		replica.disconnected();
		changed([], "local");
		if (stored.opening) {
			setTitle(stored.opening.title);
			currentRole = stored.opening.role;
			setRole(currentRole);
			setStatus("connecting");
		}
		return "loaded";
	}

	function forget(): void {
		replica?.dispose();
		replica = undefined;
		cursor = undefined; // The page starts over at A1, too.
	}

	async function connect(): Promise<void> {
		const url = new URL(`/api/documents/${id}/live`, location.href);
		url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
		const current = new WebSocket(url);
		socket = current;
		// The connection is made while the document loads, but the server can only be
		// asked for what came after it, and closing only matters, once that is here.
		let isLoaded = replica !== undefined;
		const greet = () => {
			if (isLoaded) transmit({ t: "hello", since: replica?.revision ?? 0 });
		};
		current.onopen = () => {
			isAlive = true;
			unsent = 0;
			greet();
		};
		current.onmessage = (event) => {
			if (socket !== current) return;
			isAlive = true;
			if (event.data === HEARTBEAT.answer) return;
			try {
				receive(JSON.parse(String(event.data)));
			} catch (cause) {
				// Applying a commit failed, so this copy can no longer be trusted.
				console.error("Lost sync; reloading the document", cause);
				setStatus("loading");
				forget();
				current.close();
			}
		};
		current.onclose = (event) => {
			if (isLoaded && !disposed && socket === current) lost(event.code);
		};
		if (isLoaded) return;
		const outcome = await load();
		if (disposed) return;
		if (outcome !== "loaded") {
			socket = undefined;
			current.close();
			if (outcome === "unreachable") retryLater();
			else setStatus(outcome);
			return;
		}
		isLoaded = true;
		if (current.readyState === WebSocket.OPEN) greet();
		else if (current.readyState !== WebSocket.CONNECTING) lost();
	}

	function lost(code?: number): void {
		socket = undefined;
		replica?.disconnected();
		setPeers([]);
		if (code === CLOSE.reload || code === CLOSE.restored) {
			if (code === CLOSE.restored) {
				setNotice(
					replica?.hasUnsavedChanges
						? "Someone went back to an earlier version. Your last changes could not be kept."
						: "This spreadsheet went back to an earlier version.",
				);
			}
			setStatus("loading");
			forget();
		}
		if (code === CLOSE.noAccess) setStatus("denied");
		else void reconnect();
	}

	/**
	 * After sleep or a change of network the old connection is dead, but the browser
	 * may take many minutes to say so. Until then edits would look like being saved.
	 */
	const heartbeat = setInterval(() => {
		if (!replica || socket?.readyState !== WebSocket.OPEN) return;
		const isUploading = socket.bufferedAmount < unsent;
		if (isAlive || isUploading) {
			isAlive = false;
			unsent = socket.bufferedAmount;
			socket.send(HEARTBEAT.ask);
			return;
		}
		const dead = socket;
		lost();
		dead.close();
	}, HEARTBEAT_INTERVAL);

	async function reconnect(): Promise<void> {
		setStatus(replica ? "offline" : "loading");
		// Browsers hide why an upgrade failed, so ask whether we still have access.
		const access = await call("GET", `/documents/${id}`);
		if (disposed) return;
		if (access.isErr() && access.error.status === 404) {
			setStatus("denied");
			return;
		}
		retryLater();
	}

	function retryLater(): void {
		const delay = Math.min(15_000, 300 * 2 ** attempts++) * (0.75 + Math.random() / 2);
		retry = setTimeout(() => {
			retry = undefined;
			void connect();
		}, delay);
	}

	connect().catch((cause) => {
		console.error("Could not open the spreadsheet", cause);
		setStatus("failed");
	});

	const onOnline = () => {
		if (!retry) return;
		clearTimeout(retry);
		retry = undefined;
		void connect();
	};
	const onBeforeUnload = (event: BeforeUnloadEvent) => {
		if (replica?.hasUnsavedChanges) event.preventDefault();
	};
	window.addEventListener("online", onOnline);
	window.addEventListener("beforeunload", onBeforeUnload);
	onCleanup(() => {
		disposed = true;
		clearTimeout(retry);
		clearTimeout(cursorTimer);
		clearInterval(heartbeat);
		window.removeEventListener("online", onOnline);
		window.removeEventListener("beforeunload", onBeforeUnload);
		socket?.close();
		replica?.dispose();
	});

	function requireReplica(): Replica {
		if (!replica) throw new Error("The document has not loaded yet");
		return replica;
	}
	function mayEdit(): boolean {
		if (currentRole !== "viewer") return true;
		setNotice("You can view this spreadsheet but not edit it.");
		return false;
	}

	return {
		get author() {
			const current = user();
			return current ? { id: current.id, name: current.name } : { name: "Guest" };
		},
		status,
		title,
		role,
		peers,
		scripts,
		saving,
		notice,
		setNotice: (text) => {
			setNotice(text);
		},
		version,
		book: () => requireReplica().view,
		canUndo: () => replica?.canUndo ?? false,
		canRedo: () => replica?.canRedo ?? false,
		edit(ops) {
			if (!mayEdit()) return false;
			const result = requireReplica().edit(ops);
			setNotice(result.isErr() ? result.error.message : "");
			return result.isOk();
		},
		request(ops) {
			if (mayEdit() && !requireReplica().request(ops)) {
				setNotice(
					status() === "connecting"
						? "Still connecting. Please try again in a moment."
						: "You're offline. Sheets can be added or arranged once you're back online.",
				);
			}
		},
		undo() {
			if (mayEdit())
				requireReplica()
					.undo()
					.tapError((error) => setNotice(error.message));
		},
		redo() {
			if (mayEdit())
				requireReplica()
					.redo()
					.tapError((error) => setNotice(error.message));
		},
		setCursor(sheet, area) {
			cursor = { sheet, area };
			cursorTimer ??= setTimeout(() => {
				cursorTimer = undefined;
				if (cursor) transmit({ t: "cursor", ...cursor });
			}, CURSOR_INTERVAL);
		},
		onRemoteEdit(listener) {
			remoteListeners.add(listener);
			onCleanup(() => remoteListeners.delete(listener));
		},
		rename(next) {
			setTitle(next);
			void call("PATCH", `/documents/${id}`, { title: next }).then((result) => {
				if (result.isErr()) setNotice(result.error.message);
			});
		},
	};
}
