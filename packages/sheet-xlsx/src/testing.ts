import { crc32 } from "node:zlib";

const encoder = new TextEncoder();

/** A zip file with these parts, uncompressed. */
function zip(parts: Record<string, string>): Uint8Array {
	const files: Uint8Array[] = [];
	const directory: Uint8Array[] = [];
	let offset = 0;
	const header = (size: number, fields: [at: number, bytes: 2 | 4, value: number][]) => {
		const view = new DataView(new ArrayBuffer(size));
		for (const [at, bytes, value] of fields) {
			if (bytes === 2) view.setUint16(at, value, true);
			else view.setUint32(at, value, true);
		}
		return new Uint8Array(view.buffer);
	};
	for (const [path, text] of Object.entries(parts)) {
		const name = encoder.encode(path);
		const body = encoder.encode(text);
		const about = (at: number): [number, 2 | 4, number][] => [
			[at, 2, 20],
			[at + 10, 4, crc32(body)],
			[at + 14, 4, body.length],
			[at + 18, 4, body.length],
			[at + 22, 2, name.length],
		];
		files.push(header(30, [[0, 4, 0x04034b50], ...about(4)]), name, body);
		directory.push(header(46, [[0, 4, 0x02014b50], ...about(6), [42, 4, offset]]), name);
		offset += 30 + name.length + body.length;
	}
	const count = Object.keys(parts).length;
	const size = directory.reduce((sum, { length }) => sum + length, 0);
	const end = header(22, [
		[0, 4, 0x06054b50],
		[8, 2, count],
		[10, 2, count],
		[12, 4, size],
		[16, 4, offset],
	]);
	return new Uint8Array(Buffer.concat([...files, ...directory, end]));
}

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const OFFICE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE = "http://schemas.openxmlformats.org/package/2006/relationships";

function relationships(targets: Record<string, [type: string, target: string]>): string {
	const list = Object.entries(targets).map(
		([id, [type, target]]) =>
			`<Relationship Id="${id}" Type="${OFFICE}/${type}" Target="${target}"/>`,
	);
	return `<Relationships xmlns="${PACKAGE}">${list.join("")}</Relationships>`;
}

export interface TestSheet {
	name: string;
	/** What goes inside <worksheet>. */
	xml: string;
	state?: "hidden" | "veryHidden";
	relationships?: Record<string, [type: string, target: string]>;
}

/** An Excel file written by hand, for what this app's own files never contain. */
export function makeXlsx(sheets: TestSheet[], extra: Record<string, string> = {}): Uint8Array {
	const parts: Record<string, string> = {
		"_rels/.rels": relationships({ rId1: ["officeDocument", "xl/workbook.xml"] }),
		"xl/workbook.xml": `<workbook xmlns="${MAIN}" xmlns:r="${OFFICE}"><sheets>${sheets
			.map(({ name, state }, index) => {
				const visibility = state ? ` state="${state}"` : "";
				return `<sheet name="${name}" sheetId="${index + 1}"${visibility} r:id="rId${index + 1}"/>`;
			})
			.join("")}</sheets></workbook>`,
		"xl/_rels/workbook.xml.rels": relationships({
			...Object.fromEntries(
				sheets.map((_, index) => [
					`rId${index + 1}`,
					["worksheet", `worksheets/sheet${index + 1}.xml`] as [string, string],
				]),
			),
			rId99: ["styles", "styles.xml"],
		}),
		"xl/styles.xml": `<styleSheet xmlns="${MAIN}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
		...extra,
	};
	sheets.forEach((sheet, index) => {
		const file = `sheet${index + 1}.xml`;
		parts[`xl/worksheets/${file}`] =
			`<worksheet xmlns="${MAIN}" xmlns:r="${OFFICE}">${sheet.xml}</worksheet>`;
		if (sheet.relationships) {
			parts[`xl/worksheets/_rels/${file}.rels`] = relationships(sheet.relationships);
		}
	});
	return zip(parts);
}
