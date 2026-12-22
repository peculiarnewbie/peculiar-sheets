import engineUrl from "@ironcalc/wasm/wasm_bg.wasm?url";
import { type CellInput, initEngine, parseDelimited, Workbook } from "@peculiarnewbie/sheet-core";
import initXlsx, { exportXlsx, importXlsx } from "@peculiarnewbie/sheet-xlsx";
import xlsxUrl from "@peculiarnewbie/sheet-xlsx/wasm?url";
import type { Conversion, ConversionResult } from "./convert";

/** Runs off the main thread, one conversion per worker, so a bad file cannot freeze the page. */
async function convert({ task, input }: Conversion): Promise<Uint8Array> {
	if (task !== "import-csv") {
		await initXlsx({ module_or_path: xlsxUrl });
		return task === "import-xlsx" ? importXlsx(input) : exportXlsx(input);
	}
	await initEngine(fetch(engineUrl));
	const workbook = Workbook.create("Imported", { evaluate: false });
	const sheet = workbook.sheets()[0]?.id ?? 1;
	const cells = parseDelimited(new TextDecoder().decode(input), ",").flatMap((row, r) =>
		row.flatMap((text, c): CellInput[] => (text === "" ? [] : [[r + 1, c + 1, text]])),
	);
	if (cells.length > 0) workbook.apply([{ t: "input", sheet, cells }]);
	return workbook.snapshot().bytes;
}

self.onmessage = (event: MessageEvent<Conversion>) => {
	convert(event.data).then(
		(output) => self.postMessage({ output } satisfies ConversionResult),
		(cause) => self.postMessage({ error: String(cause) } satisfies ConversionResult),
	);
};
