import { getTokens, type TokenType } from "@peculiarnewbie/ironcalc-wasm";
import { shownParts } from "./typed";

// What a formula's result is, going by the cells it uses. The engine gives a result the
// format of those cells, also where a date minus a date is a number of days.

/**
 * A moment is a date with a time, and a clock a time with AM or PM. A length of time can be
 * more than a day. Any other time may be meant as either.
 */
export type Unit = "date" | "moment" | "clock" | "time" | "length" | "number";

export function formatUnit(format: string): Unit {
	const { date, time } = shownParts(format);
	if (date) return time ? "moment" : "date";
	if (!time) return "number";
	if (/\[[hms]+\]/i.test(format)) return "length";
	return /am\/pm/i.test(format) ? "clock" : "time";
}

export interface UsedCell {
	/** Sheet name when written explicitly. */
	sheet?: string;
	row: number;
	col: number;
}

const FUNCTIONS: Record<string, Unit> = {
	DATE: "date",
	TODAY: "date",
	NOW: "moment",
	TIME: "time",
};

const isDay = (unit: Unit) => unit === "date" || unit === "moment";

function sum(left: Unit, right: Unit, isMinus: boolean): Unit {
	if (isDay(left) && isDay(right)) {
		return isMinus && (left === "moment" || right === "moment") ? "length" : "number";
	}
	if (isDay(left)) return right === "number" ? left : "moment";
	if (isDay(right)) return isMinus ? "number" : right;
	if (right === "number") return left;
	if (left === "number") return right;
	if (isMinus) {
		const isShift = right === "length" || (left === "clock" && right === "time");
		return isShift ? left : "length";
	}
	if (left === "clock" || right === "clock") return left === right ? "length" : "clock";
	return left === "length" || right === "length" ? "length" : "time";
}

function product(left: Unit, right: Unit, isDivision: boolean): Unit {
	if (isDay(left) || isDay(right)) return "number";
	if (right !== "number") return left === "number" && !isDivision ? "length" : "number";
	return left === "number" ? "number" : "length";
}

/** Undefined for formulas with anything whose result can't be told from the cells it uses. */
export function resultUnit(formula: string, unitOf: (cell: UsedCell) => Unit): Unit | undefined {
	const tokens = getTokens(formula.slice(1)).map(({ token }) => token);
	let at = 0;
	const take = (wanted: TokenType) => tokens[at] === wanted && ++at > 0;

	const readSum = (): Unit | undefined => {
		let left = readProduct();
		for (let next = tokens[at]; left && typeof next === "object" && "Addition" in next; ) {
			at += 1;
			const right = readProduct();
			left = right && sum(left, right, next.Addition === "Minus");
			next = tokens[at];
		}
		return left;
	};
	const readProduct = (): Unit | undefined => {
		let left = readValue();
		for (let next = tokens[at]; left && typeof next === "object" && "Product" in next; ) {
			at += 1;
			const right = readValue();
			left = right && product(left, right, next.Product === "Divide");
			next = tokens[at];
		}
		return left;
	};
	const readValue = (): Unit | undefined => {
		const token = tokens[at++];
		if (token === "LeftParenthesis") {
			const inside = readSum();
			return take("RightParenthesis") ? inside : undefined;
		}
		if (typeof token !== "object") return undefined;
		if ("Addition" in token) {
			const unit = readValue();
			return unit && token.Addition === "Minus" && isDay(unit) ? "number" : unit;
		}
		if ("Number" in token) return "number";
		if ("Reference" in token) {
			const { sheet, row, column } = token.Reference;
			return unitOf({ ...(sheet ? { sheet } : {}), row, col: column });
		}
		if ("Range" in token) {
			const { sheet, left } = token.Range;
			return unitOf({ ...(sheet ? { sheet } : {}), row: left.row, col: left.column });
		}
		return "Ident" in token ? readFunction(token.Ident.toUpperCase()) : undefined;
	};
	const readFunction = (name: string): Unit | undefined => {
		if (!take("LeftParenthesis")) return undefined;
		let first = FUNCTIONS[name];
		if (name === "SUM" || name === "AVERAGE") {
			first = readSum();
			if (name === "SUM" && (first === "clock" || first === "time")) first = "length";
		}
		// The other arguments make no difference.
		for (let depth = 1; depth > 0; at++) {
			if (at >= tokens.length) return undefined;
			if (tokens[at] === "LeftParenthesis") depth += 1;
			if (tokens[at] === "RightParenthesis") depth -= 1;
		}
		return first;
	};

	const unit = readSum();
	return at === tokens.length ? unit : undefined;
}
