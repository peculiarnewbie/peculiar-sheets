import initialize, { type InitInput } from "@peculiarnewbie/ironcalc-wasm";

let ready: Promise<void> | undefined;

/**
 * Load the IronCalc WASM engine once per process. Browsers pass the asset URL
 * their bundler produced; servers pass the file's bytes.
 */
export function initEngine(wasm: InitInput | Promise<InitInput>): Promise<void> {
	ready ??= initialize({ module_or_path: wasm }).then(() => undefined);
	return ready;
}
