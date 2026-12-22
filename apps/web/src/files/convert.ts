import { Result, type Result as ResultType, TaggedError } from "better-result";

export class ConversionError extends TaggedError("ConversionError")<{ message: string }> {}

export interface Conversion {
	task: "import-xlsx" | "import-csv" | "export-xlsx";
	input: Uint8Array;
}
export type ConversionResult = { output: Uint8Array } | { error: string };

/** Convert between files and engine bytes in a worker that lives only for this file. */
export function convert(
	task: Conversion["task"],
	input: Uint8Array,
): Promise<ResultType<Uint8Array<ArrayBuffer>, ConversionError>> {
	return new Promise((resolve) => {
		const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
		const finish = (result: ConversionResult) => {
			worker.terminate();
			if ("output" in result) {
				resolve(Result.ok(new Uint8Array(result.output)));
				return;
			}
			console.warn(`${task} failed:`, result.error);
			const message =
				task === "export-xlsx"
					? "This spreadsheet could not be converted to .xlsx."
					: "This file could not be read. It may be damaged or use an unsupported format.";
			resolve(Result.err(new ConversionError({ message })));
		};
		worker.onmessage = (event: MessageEvent<ConversionResult>) => finish(event.data);
		worker.onerror = (event) => finish({ error: event.message });
		worker.postMessage({ task, input } satisfies Conversion);
	});
}

export function download(name: string, contents: BlobPart, type: string): void {
	const url = URL.createObjectURL(new Blob([contents], { type }));
	const link = document.createElement("a");
	link.href = url;
	link.download = name;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
