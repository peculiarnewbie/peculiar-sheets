declare module "*.wasm" {
	const module: WebAssembly.Module;
	export default module;
}
declare module "*.txt" {
	const text: string;
	export default text;
}
declare module "*/script.js" {
	const script: (book: import("@peculiarnewbie/sheet-script").Spreadsheet) => unknown;
	export default script;
}
