// Offered while typing a formula. Every name is checked against the engine in
// functions.test.ts, so the list cannot suggest something that does not work.
export const FUNCTIONS =
	`ABS ACOS ACOSH AND ASIN ASINH ATAN ATAN2 ATANH AVERAGE AVERAGEA AVERAGEIF AVERAGEIFS BASE BITAND BITOR
	BITXOR CEILING CHAR CHOOSE CLEAN CODE COLUMN COLUMNS COMBIN CONCAT CONCATENATE CONVERT CORREL COS COSH COT
	COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS CUMIPMT CUMPRINC DATE DATEDIF DATEVALUE DAY DAYS DB DDB DECIMAL
	DEGREES DELTA DISC EDATE EFFECT EOMONTH ERF EVEN EXACT EXP FACT FACTDOUBLE FALSE FILTER FIND FIXED FLOOR FV
	GCD GEOMEAN HLOOKUP HOUR IF IFERROR IFNA IFS INDEX INDIRECT INT INTERCEPT IPMT IRR ISBLANK ISERR ISERROR
	ISEVEN ISFORMULA ISLOGICAL ISNA ISNONTEXT ISNUMBER ISODD ISREF ISTEXT ISOWEEKNUM LARGE LCM LEFT LEN LN LOG
	LOG10 LOOKUP LOWER MATCH MAX MAXA MAXIFS MEDIAN MID MIN MINA MINIFS MINUTE MIRR MOD MODE MONTH MROUND
	MULTINOMIAL N NA NETWORKDAYS NOMINAL NOT NOW NPER NPV ODD OFFSET OR PERCENTILE PERMUT PI PMT POWER PPMT PRICE
	PRODUCT PROPER PV QUARTILE QUOTIENT RADIANS RAND RANDBETWEEN RANK RATE REPLACE REPT RIGHT ROMAN ROUND
	ROUNDDOWN ROUNDUP ROW ROWS RRI SEARCH SECOND SEQUENCE SHEET SHEETS SIGN SIN SINH SLN SLOPE SMALL SORT SQRT
	STDEV SUBSTITUTE SUBTOTAL SUM SUMIF SUMIFS SUMPRODUCT SUMSQ SWITCH SYD T TAN TANH TEXT TEXTAFTER TEXTBEFORE
	TEXTJOIN TIME TIMEVALUE TODAY TRANSPOSE TRIM TRUE TRUNC TYPE UNICODE UNIQUE UPPER VALUE VAR VLOOKUP WEEKDAY
	WEEKNUM WORKDAY XIRR XLOOKUP XNPV XOR YEAR YEARFRAC`.split(/\s+/);

/** The function name being typed directly before the caret, if any. */
export function functionPrefix(text: string, caret: number): string {
	if (!text.startsWith("=")) return "";
	const before = text.slice(1, caret);
	if ((before.split('"').length - 1) % 2 === 1) return "";
	return /(?:^|[^\p{L}\p{N}_.$!'])([\p{L}_][\p{L}\p{N}_.]*)$/u.exec(before)?.[1] ?? "";
}

export interface Suggestion {
	text: string;
	/** Functions are followed by a bracket, named ranges are not. */
	kind: "function" | "name";
}

/** What the word being typed could become. `names` are the document's own. */
export function suggest(prefix: string, names: readonly string[]): Suggestion[] {
	const start = prefix.toLowerCase();
	// Pressing Tab after a complete name must not make another one of it.
	if (start === "" || names.some((name) => name.toLowerCase() === start)) return [];
	const isMatch = (name: string) => name.toLowerCase().startsWith(start);
	return [
		...names.filter(isMatch).map((text): Suggestion => ({ text, kind: "name" })),
		...FUNCTIONS.filter(isMatch).map((text): Suggestion => ({ text, kind: "function" })),
	].slice(0, 8);
}

/** True where a clicked cell should be inserted as a reference. */
export function expectsReference(text: string, caret: number): boolean {
	return text.startsWith("=") && /[=+\-*/^(,;:&<>]\s*$/.test(text.slice(0, caret));
}
