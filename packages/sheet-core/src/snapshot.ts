import type { WorkbookSnapshot } from "./workbook";

export interface StoredSnapshot extends WorkbookSnapshot {
	revision: number;
}

// Layout: header length (u32, little endian), JSON header, engine bytes.

/** The form snapshots take in storage and on their way to the browser. */
export function encodeSnapshot({
	bytes,
	extents,
	revision,
}: StoredSnapshot): Uint8Array<ArrayBuffer> {
	const header = new TextEncoder().encode(JSON.stringify({ revision, extents }));
	const result = new Uint8Array(4 + header.length + bytes.length);
	new DataView(result.buffer).setUint32(0, header.length, true);
	result.set(header, 4);
	result.set(bytes, 4 + header.length);
	return result;
}

export function decodeSnapshot(buffer: ArrayBuffer): StoredSnapshot {
	const start = 4 + new DataView(buffer).getUint32(0, true);
	const header = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 4, start - 4)));
	return { ...header, bytes: new Uint8Array(buffer, start) };
}
