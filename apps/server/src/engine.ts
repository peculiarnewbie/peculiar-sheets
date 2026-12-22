import wasm from "@peculiarnewbie/ironcalc-wasm/wasm_bg.wasm";
import { initEngine } from "@peculiarnewbie/sheet-core";

/** Workers only run WebAssembly compiled at deploy time, hence the module import. */
export const loadEngine = (): Promise<void> => initEngine(wasm);
