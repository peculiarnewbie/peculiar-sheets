import { describe, expect, it } from "bun:test";
import {
	addressToA1,
	canInsertReferenceAtCaret,
	columnIndexToLetters,
	isFormulaText,
	lettersToColumnIndex,
	rangeToA1,
	shiftFormulaByDelta,
	shiftFormulaReferencesForRowDelete,
	shiftFormulaReferencesForRowInsert,
} from "./references";

describe("formula references", () => {
	it("converts column indices to letters", () => {
		expect(columnIndexToLetters(0)).toBe("A");
		expect(columnIndexToLetters(25)).toBe("Z");
		expect(columnIndexToLetters(26)).toBe("AA");
		expect(columnIndexToLetters(27)).toBe("AB");
	});

	it("converts letters to column indices", () => {
		expect(lettersToColumnIndex("A")).toBe(0);
		expect(lettersToColumnIndex("Z")).toBe(25);
		expect(lettersToColumnIndex("AA")).toBe(26);
	});

	it("serializes addresses and ranges as A1 references", () => {
		expect(addressToA1({ row: 0, col: 0 })).toBe("A1");
		expect(addressToA1({ row: 9, col: 27 })).toBe("AB10");
		expect(
			rangeToA1({
				start: { row: 1, col: 1 },
				end: { row: 3, col: 3 },
			}),
		).toBe("B2:D4");
	});

	it("detects formula text", () => {
		expect(isFormulaText("=A1+B1")).toBe(true);
		expect(isFormulaText("42")).toBe(false);
	});

	it("only enables reference insertion after reference-eligible symbols", () => {
		expect(canInsertReferenceAtCaret("=", { start: 1, end: 1 })).toBe(true);
		expect(canInsertReferenceAtCaret("=A1+", { start: 4, end: 4 })).toBe(true);
		expect(canInsertReferenceAtCaret("=SUM(", { start: 5, end: 5 })).toBe(true);
		expect(canInsertReferenceAtCaret("=A1", { start: 3, end: 3 })).toBe(false);
		expect(canInsertReferenceAtCaret("=E13+E14", { start: 8, end: 8 })).toBe(false);
		expect(canInsertReferenceAtCaret("=A1+B1", { start: 0, end: 0 })).toBe(false);
		expect(canInsertReferenceAtCaret("=A1+B1", { start: 1, end: 4 })).toBe(false);
	});

	it("shifts relative references downward", () => {
		expect(shiftFormulaByDelta("=A1", 1, 0)).toBe("=A2");
		expect(shiftFormulaByDelta("=B3", 2, 0)).toBe("=B5");
		expect(shiftFormulaByDelta("=A1+B1", 2, 0)).toBe("=A3+B3");
	});

	it("preserves absolute markers while shifting", () => {
		expect(shiftFormulaByDelta("=$A1", 1, 0)).toBe("=$A2");
		expect(shiftFormulaByDelta("=A$1", 1, 0)).toBe("=A$1");
		expect(shiftFormulaByDelta("=$A$1", 5, 3)).toBe("=$A$1");
	});

	it("shifts ranges and multiple references", () => {
		expect(shiftFormulaByDelta("=SUM(A1:B2)", 1, 0)).toBe("=SUM(A2:B3)");
		expect(shiftFormulaByDelta("=SUM($A1:B$2)", 2, 0)).toBe("=SUM($A3:B$2)");
	});

	it("preserves unsupported reference syntaxes unchanged", () => {
		expect(shiftFormulaByDelta("=Table[Column]", 1, 0)).toBe("=Table[Column]");
		expect(shiftFormulaByDelta("=Table[A1]+[A1]", 1, 0)).toBe("=Table[A1]+[A1]");
	});

	it("shifts references to other sheets like any other relative reference", () => {
		expect(shiftFormulaByDelta("=Sheet2!A1", 1, 0)).toBe("=Sheet2!A2");
		expect(shiftFormulaByDelta("=SUM(Other!A1:B10)", 1, 0)).toBe("=SUM(Other!A2:B11)");
		expect(shiftFormulaByDelta("='Q1'!C3", 1, 0)).toBe("='Q1'!C4");
		expect(shiftFormulaByDelta("='It''s A1'!$C3", 1, 1)).toBe("='It''s A1'!$C4");
	});

	it("does not mistake function names, text, names or numbers for references", () => {
		expect(shiftFormulaByDelta("=LOG10(A1)", 1, 0)).toBe("=LOG10(A2)");
		expect(shiftFormulaByDelta('="see A5"&A1', 1, 0)).toBe('="see A5"&A2');
		expect(shiftFormulaByDelta('="say ""A5"""&A1', 1, 0)).toBe('="say ""A5"""&A2');
		expect(shiftFormulaByDelta("=rate_A1+A1_x+Tax.B2+1E5+A1", 1, 0)).toBe(
			"=rate_A1+A1_x+Tax.B2+1E5+A2",
		);
		expect(shiftFormulaByDelta('="🎉 A1"&é1&A1', 1, 0)).toBe('="🎉 A1"&é1&A2');
	});

	it("shifts whole rows, whole columns and lower-case references", () => {
		expect(shiftFormulaByDelta("=SUM(5:5)+SUM($5:6)", 1, 0)).toBe("=SUM(6:6)+SUM($5:7)");
		expect(shiftFormulaByDelta("=SUM(A:A)+SUM($A:B)", 1, 1)).toBe("=SUM(B:B)+SUM($A:C)");
		expect(shiftFormulaByDelta("=a1", 1, 0)).toBe("=A2");
	});

	it("reports a reference shifted off the sheet instead of leaving it on the wrong cell", () => {
		expect(shiftFormulaByDelta("=A1+B2", -1, 0)).toBe("=#REF!+B1");
		expect(shiftFormulaByDelta("=SUM(A1:A5)", 0, -1)).toBe("=SUM(#REF!)");
	});

	it("rewrites row insert references structurally, including absolute rows", () => {
		expect(shiftFormulaReferencesForRowInsert("=$A1:B$5", 0, 1)).toBe("=$A2:B$6");
		expect(shiftFormulaReferencesForRowInsert("=SUM(a1:b2)", 1, 2)).toBe("=SUM(A1:B4)");
		expect(shiftFormulaReferencesForRowInsert("=42", 1, 1)).toBe("=42");
	});

	it("rewrites row delete scalar references into #REF! when needed", () => {
		expect(shiftFormulaReferencesForRowDelete("=A5", 4, 1)).toBe("=#REF!");
		expect(shiftFormulaReferencesForRowDelete("=A3+A4", 2, 1)).toBe("=#REF!+A3");
		expect(shiftFormulaReferencesForRowDelete("=a3+B4", 2, 1)).toBe("=#REF!+B3");
	});

	it("shrinks or invalidates ranges after row delete", () => {
		expect(shiftFormulaReferencesForRowDelete("=SUM(D1:D5)", 2, 1)).toBe("=SUM(D1:D4)");
		expect(shiftFormulaReferencesForRowDelete("=SUM(D3:D5)", 2, 1)).toBe("=SUM(D3:D4)");
		expect(shiftFormulaReferencesForRowDelete("=SUM(A1:A5)", 4, 1)).toBe("=SUM(A1:A4)");
		expect(shiftFormulaReferencesForRowDelete("=SUM(A$5:$A1)", 4, 1)).toBe("=SUM(A$4:$A1)");
		expect(shiftFormulaReferencesForRowDelete("=SUM(3:5)", 3, 5)).toBe("=SUM(3:3)");
		expect(shiftFormulaReferencesForRowDelete("=SUM(D3:D4)", 2, 2)).toBe("=SUM(#REF!)");
	});

	it("leaves function names, text and other sheets alone for row ops", () => {
		const insert = (formula: string) => shiftFormulaReferencesForRowInsert(formula, 0, 1);
		expect(insert("=LOG10(A1)")).toBe("=LOG10(A2)");
		expect(insert('="see A5"&B1')).toBe('="see A5"&B2');
		expect(insert("=SUM(Other!A1:B10)+A1")).toBe("=SUM(Other!A1:B10)+A2");
		expect(insert("='Q1'!C3+Q1!C3+C3")).toBe("='Q1'!C3+Q1!C3+C4");
		expect(insert("=SUM(5:5)+SUM(A:A)")).toBe("=SUM(6:6)+SUM(A:A)");
		expect(shiftFormulaReferencesForRowDelete("=LOG10(A12)+Other!A5", 4, 1)).toBe(
			"=LOG10(A11)+Other!A5",
		);
	});

	it("follows references that name the changed sheet, from any sheet", () => {
		const own = { changedSheet: "Main" };
		expect(shiftFormulaReferencesForRowInsert("=main!A1+'Main'!A1+Other!A1+A1", 0, 1, own)).toBe(
			"=main!A2+'Main'!A2+Other!A1+A2",
		);
		const elsewhere = { changedSheet: "Main", formulaSheet: "Other" };
		expect(shiftFormulaReferencesForRowInsert("=Main!A1+A1", 0, 1, elsewhere)).toBe("=Main!A2+A1");
		expect(shiftFormulaReferencesForRowDelete("=SUM(Main!A1:A5)+A5", 4, 1, elsewhere)).toBe(
			"=SUM(Main!A1:A4)+A5",
		);
	});

	it("keeps unsupported syntaxes unchanged for row ops", () => {
		expect(shiftFormulaReferencesForRowInsert("=Sheet2!a1", 0, 1)).toBe("=Sheet2!a1");
		expect(shiftFormulaReferencesForRowDelete("=Table[Column]", 0, 1)).toBe("=Table[Column]");
	});
});
