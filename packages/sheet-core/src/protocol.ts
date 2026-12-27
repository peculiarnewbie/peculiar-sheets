import type { Commit, Submission } from "./authority";
import type { Area, SheetId } from "./ops";

export type Role = "owner" | "editor" | "viewer";

/** WebSocket close codes with a meaning of their own. */
export const CLOSE = {
	/** Reconnect; what this person may do has changed. */
	reconnect: 4000,
	/** This copy cannot catch up; load the document again. */
	reload: 4001,
	/** Somebody went back to an earlier version, which replaces this copy. */
	restored: 4002,
	noAccess: 4403,
} as const;

/** Outside of the messages below: the Room's runtime answers this without waking the Room. */
export const HEARTBEAT = { ask: "ping", answer: "pong" } as const;

/**
 * Comes with a snapshot that nothing was committed after, as a header holding
 * URI-encoded JSON. Such a document can be shown before its Room was reached.
 */
export interface Opening {
	title: string;
	role: Role;
}
export const OPENING_HEADER = "x-opening";

export interface Peer {
	id: string;
	name: string;
	color: string;
	cursor?: { sheet: SheetId; area: Area };
}

/** A script that is kept with a document. */
export interface Script {
	name: string;
	code: string;
	/** Goes up by one with every change. */
	version: number;
}
/** A script in a list, without its code. */
export interface ScriptInfo {
	id: string;
	name: string;
	version: number;
	editedAt: number;
}

export type ClientMessage =
	/** `since` is the revision this copy has: from a snapshot, or from before a dropped connection. */
	| { t: "hello"; since: number }
	| ({ t: "submit" } & Submission)
	| { t: "cursor"; sheet: SheetId; area: Area };

export type ServerMessage =
	| {
			t: "welcome";
			self: string;
			role: Role;
			title: string;
			peers: Peer[];
			/** Only for people who may edit. */
			scripts?: ScriptInfo[];
	  }
	/** All missed commits were sent; the client may submit again. */
	| { t: "ready" }
	| { t: "commit"; commit: Commit }
	| { t: "rejected"; id: string; message: string }
	| { t: "peer"; peer: Peer }
	| { t: "left"; id: string }
	| { t: "document"; title: string }
	/** All scripts there are now. Only for people who may edit. */
	| { t: "scripts"; scripts: ScriptInfo[] };
