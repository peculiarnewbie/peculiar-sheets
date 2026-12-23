/* tslint:disable */
/* eslint-disable */

export class Import {
    private constructor();
    free(): void;
    [Symbol.dispose](): void;
    get document(): Uint8Array;
    set document(value: Uint8Array | number[]);
    /**
     * What the file holds that the document cannot, such as "charts", for people to read.
     */
    dropped: string[];
    /**
     * What was hidden and no longer is, because nobody could bring it back.
     */
    revealed: string[];
    /**
     * What the document holds and gives back to Excel, but the app does not show.
     */
    unseen: string[];
}

export function exportXlsx(document: Uint8Array | number[]): Uint8Array;

export function importXlsx(file: Uint8Array | number[]): Import;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_get_import_document: (a: number) => [number, number];
    readonly __wbg_get_import_dropped: (a: number) => [number, number];
    readonly __wbg_get_import_revealed: (a: number) => [number, number];
    readonly __wbg_get_import_unseen: (a: number) => [number, number];
    readonly __wbg_import_free: (a: number, b: number) => void;
    readonly __wbg_set_import_document: (a: number, b: number, c: number) => void;
    readonly __wbg_set_import_dropped: (a: number, b: number, c: number) => void;
    readonly __wbg_set_import_revealed: (a: number, b: number, c: number) => void;
    readonly __wbg_set_import_unseen: (a: number, b: number, c: number) => void;
    readonly exportXlsx: (a: number, b: number) => [number, number, number, number];
    readonly importXlsx: (a: number, b: number) => [number, number, number];
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __externref_drop_slice: (a: number, b: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
