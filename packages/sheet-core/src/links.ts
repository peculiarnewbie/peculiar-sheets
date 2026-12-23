import type { CellStyle, Link } from "@peculiarnewbie/ironcalc-wasm";
import { type FormulaReference, formulaReferences } from "./refs";

/** What addresses look like that the engine makes into links as they are typed. */
const ADDRESS = /^(?:https?:\/\/|ftp:\/\/|mailto:|www\.)\S+$|^[^\s@]+@[^\s@]+\.[^\s@]+$/i;

export function isAddress(text: string): boolean {
	return ADDRESS.test(text.trim());
}

/**
 * Where a link leads, if it may be opened. Files from elsewhere can hold any address,
 * even code to run. Undefined for places in this document as well.
 */
export function safeTarget(link: Link): string | undefined {
	if (link.type !== "External") return undefined;
	const target = link.target.trim();
	return /^(?:https?|ftp|mailto):/i.test(target) ? target : undefined;
}

/** The place in this document that a link leads to. */
export function linkedPlace(link: Link): FormulaReference | undefined {
	return link.type === "Internal" ? formulaReferences(`=${link.location}`)[0] : undefined;
}

/** Reads what somebody typed as a link's address: a website, an email address, or a place. */
export function readLink(typed: string): Link | undefined {
	const text = typed.trim();
	if (text === "") return undefined;
	const [place] = formulaReferences(`=${text.replace(/^#/, "")}`);
	const location = text.replace(/^#/, "");
	if (place && place.start === 1 && place.end === location.length + 1) {
		return { type: "Internal", location };
	}
	if (/^(?:https?|ftp|mailto):\S/i.test(text)) return { type: "External", target: text };
	if (/^[a-z][a-z\d+.-]*:/i.test(text) && !/^[^/]+:\d+(?:\/|$)/.test(text)) return undefined;
	if (/^[^\s@/]+@[^\s@/]+$/.test(text)) return { type: "External", target: `mailto:${text}` };
	if (/\s/.test(text) || !/[^.]\.[^.]|^localhost\b/i.test(text)) return undefined;
	return { type: "External", target: `https://${text}` };
}

/** What `readLink` reads as this link. */
export function linkText(link: Link): string {
	return link.type === "External" ? link.target : `#${link.location}`;
}

/** Whether a cell looks the way the engine makes linked cells look. */
export function looksLinked({ font }: CellStyle): boolean {
	return font.u && Array.isArray(font.color) && font.color[0] === 10 && font.color[1] === 0;
}
