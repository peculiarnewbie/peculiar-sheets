import wasmUrl from "@peculiarnewbie/ironcalc-wasm/wasm_bg.wasm?url";
import { initEngine } from "@peculiarnewbie/sheet-core";

let engine: Promise<void> | undefined;

/**
 * Download and start the spreadsheet engine, once per page. It is by far the largest
 * file, so pages that lead to a spreadsheet call this before it is needed.
 */
export function startEngine(): Promise<void> {
	engine ??= initEngine(fetch(wasmUrl));
	return engine;
}
