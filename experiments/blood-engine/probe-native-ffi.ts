import { dlopen, FFIType, ptr } from "bun:ffi";
import { resolve } from "node:path";

const dllPath = resolve(import.meta.dir, "out/ps_engine.dll");
const lib = dlopen(dllPath, {
  blood_thread_enter: { args: [], returns: FFIType.i32 },
  blood_thread_leave: { args: [], returns: FFIType.void },
  blood_last_trap_code: { args: [], returns: FFIType.i32 },
  ps_abi_version: { args: [], returns: FFIType.u32 },
  ps_workbook_new: { args: [], returns: FFIType.u64 },
  ps_workbook_free: { args: [FFIType.u64], returns: FFIType.u32 },
  ps_create_sheet: { args: [FFIType.u64, FFIType.ptr, FFIType.u64, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
  ps_set_cell_i64: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.i64], returns: FFIType.i32 },
  ps_set_cell_str: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
  ps_get_cell_display: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
  ps_get_formula_text: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
  ps_insert_rows: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
  ps_delete_rows: { args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
  ps_undo: { args: [FFIType.u64], returns: FFIType.i32 },
  ps_redo: { args: [FFIType.u64], returns: FFIType.i32 },
  ps_get_revision: { args: [FFIType.u64], returns: FFIType.u64 },
  ps_sheet_row_count: { args: [FFIType.u64, FFIType.u32], returns: FFIType.u32 },
  ps_read_viewport_json: {
    args: [FFIType.u64, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u64],
    returns: FFIType.i32,
  },
});

const enc = new TextEncoder();
const dec = new TextDecoder();
const outBuf = new Uint8Array(64 * 1024);

function assertEq<T>(actual: T, expected: T, label: string) {
  if (actual !== expected) {
    throw new Error(`Assertion failed (${label}): expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

function setStr(wb: bigint, sheet: number, row: number, col: number, s: string): number {
  const bytes = enc.encode(s);
  return lib.symbols.ps_set_cell_str(wb, sheet, row, col, ptr(bytes), BigInt(bytes.length));
}

function getDisplay(wb: bigint, sheet: number, row: number, col: number): string {
  const n = lib.symbols.ps_get_cell_display(wb, sheet, row, col, ptr(outBuf), BigInt(outBuf.length));
  if (n < 0) throw new Error(`ps_get_cell_display failed: ${n}`);
  return dec.decode(outBuf.subarray(0, n));
}

function getFormula(wb: bigint, sheet: number, row: number, col: number): string {
  const n = lib.symbols.ps_get_formula_text(wb, sheet, row, col, ptr(outBuf), BigInt(outBuf.length));
  if (n < 0) throw new Error(`ps_get_formula_text failed: ${n}`);
  return dec.decode(outBuf.subarray(0, n));
}

function readViewport(wb: bigint, sheet: number, startRow: number, rowCount: number, startCol: number, colCount: number) {
  const n = lib.symbols.ps_read_viewport_json(wb, sheet, startRow, rowCount, startCol, colCount, ptr(outBuf), BigInt(outBuf.length));
  if (n < 0) throw new Error(`ps_read_viewport_json failed: ${n}`);
  return JSON.parse(dec.decode(outBuf.subarray(0, n)));
}

lib.symbols.blood_thread_enter();
try {
  assertEq(lib.symbols.ps_abi_version(), 2, "abi_version");
  const wb = lib.symbols.ps_workbook_new();
  if (wb === 0n) throw new Error("ps_workbook_new returned 0");

  const dataName = enc.encode("Data");
  const summaryName = enc.encode("Summary");
  const sData = lib.symbols.ps_create_sheet(wb, ptr(dataName), BigInt(dataName.length), 5, 3);
  const sSum = lib.symbols.ps_create_sheet(wb, ptr(summaryName), BigInt(summaryName.length), 3, 2);
  assertEq(sData, 0, "sData");
  assertEq(sSum, 1, "sSum");

  lib.symbols.ps_set_cell_i64(wb, sData, 0, 0, 100n);
  lib.symbols.ps_set_cell_i64(wb, sData, 1, 0, 250n);
  lib.symbols.ps_set_cell_i64(wb, sData, 2, 0, 150n);
  setStr(wb, sSum, 0, 0, "=SUM(Data!A1:A3)");
  setStr(wb, sSum, 1, 0, "=Data!$A$3 * 2");

  assertEq(getDisplay(wb, sSum, 0, 0), "500", "initial SUM");
  assertEq(getDisplay(wb, sSum, 1, 0), "300", "initial ref");

  // Insert 1 row at index 1 on Data -> cross-sheet AST shifts on Summary!
  lib.symbols.ps_insert_rows(wb, sData, 1, 1);
  assertEq(lib.symbols.ps_sheet_row_count(wb, sData), 6, "row count after insert");
  assertEq(getFormula(wb, sSum, 0, 0), "=SUM(Data!A1:A4)", "shifted SUM formula");
  assertEq(getFormula(wb, sSum, 1, 0), "=Data!$A$4*2", "shifted $A$4 formula");

  // Write into inserted row -> Summary!A1 recalculates immediately
  const dirtyCount = lib.symbols.ps_set_cell_i64(wb, sData, 1, 0, 50n);
  assertEq(dirtyCount, 2, "dirty cells (Data!A2 + Summary!A1)");
  assertEq(getDisplay(wb, sSum, 0, 0), "550", "updated SUM");

  // Viewport slice read across FFI
  const vp = readViewport(wb, sSum, 0, 2, 0, 1);
  assertEq(vp.rows.length, 2, "viewport row count");
  assertEq(vp.rows[0].cells[0], "550", "viewport cell 0,0");
  assertEq(vp.rows[1].cells[0], "300", "viewport cell 1,0");

  // Undo twice -> restores original row count and formula ASTs
  lib.symbols.ps_undo(wb);
  assertEq(getDisplay(wb, sSum, 0, 0), "500", "after undo edit");
  lib.symbols.ps_undo(wb);
  assertEq(lib.symbols.ps_sheet_row_count(wb, sData), 5, "row count after undo insert");
  assertEq(getFormula(wb, sSum, 1, 0), "=Data!$A$3*2", "restored formula after undo");

  // Redo insert
  lib.symbols.ps_redo(wb);
  assertEq(lib.symbols.ps_sheet_row_count(wb, sData), 6, "row count after redo insert");
  assertEq(getFormula(wb, sSum, 1, 0), "=Data!$A$4*2", "re-shifted formula after redo");

  assertEq(lib.symbols.blood_last_trap_code(), 0, "no traps");
  assertEq(lib.symbols.ps_workbook_free(wb), 1, "free workbook");

  console.log(
    JSON.stringify(
      {
        status: "ok",
        abi: "bun:ffi -> ps_engine.dll (Blood v0.0.28)",
        revision: Number(lib.symbols.ps_get_revision(0n)),
        viewportSample: vp,
      },
      null,
      2,
    ),
  );
} finally {
  lib.symbols.blood_thread_leave();
  lib.close();
}
