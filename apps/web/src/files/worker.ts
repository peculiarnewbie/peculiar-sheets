import engineUrl from "@peculiarnewbie/ironcalc-wasm/wasm_bg.wasm?url";
import { type CellInput, initEngine, parseDelimited, Workbook } from "@peculiarnewbie/sheet-core";
import initXlsx, { exportXlsx, importXlsx } from "@peculiarnewbie/sheet-xlsx";
import xlsxUrl from "@peculiarnewbie/sheet-xlsx/wasm?url";
import type { Conversion, ConversionResult, Converted } from "./convert";
import { describeLosses } from "./losses";

/** Runs off the main thread, one conversion per worker, so a bad file cannot freeze the page. */
async function convert({ task, input }: Conversion): Promise<Converted> {
	// Copied out of the engine's memory, so it can be handed over.
	const converted = (output: Uint8Array, news = "") => ({ output: new Uint8Array(output), news });
	if (task !== "import-csv") {
		await initXlsx({ module_or_path: xlsxUrl });
		if (task === "export-xlsx") return converted(exportXlsx(input));
		const { document, dropped, revealed } = importXlsx(input);
		return converted(document, describeLosses(dropped, revealed));
	}
	await initEngine(fetch(engineUrl));
	const workbook = Workbook.create("Imported", { evaluate: false });
	const sheet = workbook.sheets()[0]?.id ?? 1;
	const cells = parseDelimited(new TextDecoder().decode(input), ",").flatMap((row, r) =>
		row.flatMap((text, c): CellInput[] => (text === "" ? [] : [[r + 1, c + 1, text]])),
	);
	if (cells.length > 0) workbook.apply([{ t: "input", sheet, cells }]);
	return converted(workbook.snapshot().bytes);
}

self.onmessage = (event: MessageEvent<Conversion>) => {
	convert(event.data).then(
		(result) => self.postMessage(result satisfies ConversionResult),
		(cause) => self.postMessage({ error: String(cause) } satisfies ConversionResult),
	);
};
