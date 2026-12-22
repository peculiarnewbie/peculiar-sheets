import { expect, it } from "bun:test";
import {
	cell,
	click,
	expectCell,
	formulaBar,
	goTo,
	newSheet,
	page,
	press,
	setup,
	shot,
	type,
} from "./harness";

setup();

/** Pastes what another app would put on the clipboard. */
async function pasteFrom(html: string, text = "plain text"): Promise<void> {
	await page.evaluate(
		([html = "", text = ""]) => {
			const clipboardData = new DataTransfer();
			clipboardData.setData("text/html", html);
			clipboardData.setData("text/plain", text);
			const options = { clipboardData, bubbles: true, cancelable: true };
			document.activeElement?.dispatchEvent(new ClipboardEvent("paste", options));
		},
		[html, text],
	);
}
/** What another app would find on the clipboard after copying. */
const copyFor = () =>
	page.evaluate(() => {
		const clipboardData = new DataTransfer();
		const options = { clipboardData, bubbles: true, cancelable: true };
		document.activeElement?.dispatchEvent(new ClipboardEvent("copy", options));
		return { html: clipboardData.getData("text/html"), text: clipboardData.getData("text/plain") };
	});
const contents = async (address: string) => {
	await goTo(address);
	return formulaBar().inputValue();
};
const look = (address: string) =>
	cell(address).evaluate((element) => {
		const { fontWeight, fontStyle, color, fontSize, textDecorationLine } =
			getComputedStyle(element);
		const fill = element.style.getPropertyValue("--fill");
		return { fontWeight, fontStyle, color, fontSize, textDecorationLine, fill };
	});

const attribute = (value: object) => JSON.stringify(value).replaceAll('"', "&quot;");
const number = (value: number, format?: string) =>
	` data-sheets-value="${attribute({ 1: 3, 3: value })}"${
		format ? ` data-sheets-numberformat="${attribute({ 1: 2, 2: format, 3: 1 })}"` : ""
	}`;

it("copies formulas, formatting and merged cells to another spreadsheet", async () => {
	await newSheet();
	await type("Prices\n");
	await goTo("A3");
	await type("10%\t=A3*2\n1/31/2026\n'007\n");
	await goTo("A1:B1");
	await press("Control+b");
	await page.getByRole("button", { name: "Merge cells" }).click();
	await page.getByRole("button", { name: "Fill colour" }).click();
	await page.getByRole("button", { name: "#fff59d" }).click();
	await goTo("A1:B5");
	await press("Control+c");
	await newSheet();
	await goTo("C2");
	await press("Control+v");
	await expectCell("C5", "1/31/2026");
	await expectCell("C6", "007");
	expect(await contents("D4")).toBe("=C4*2");
	const title = await look("C2");
	expect([title.fontWeight, title.fill]).toEqual(["700", "#fff59d"]);
	const across = (await cell("C2").boundingBox())?.width ?? 0;
	expect(across / ((await cell("C4").boundingBox())?.width ?? 1)).toBeCloseTo(2, 1);
	await shot("40-other-spreadsheet");
	// One step takes all of it back.
	await press("Control+z");
	await expectCell("C5", "");
	await goTo("C2");
	await press("Control+Shift+V");
	await expectCell("C5", "1/31/2026");
	expect((await look("C2")).fontWeight).toBe("400");
	expect(await contents("D4")).toBe("0.2");
}, 60_000);

it("pastes from Google Sheets", async () => {
	await newSheet();
	await goTo("B2");
	const cellStyle = "overflow:hidden;padding:2px 3px 2px 3px;vertical-align:bottom;";
	await pasteFrom(`<meta charset='utf-8'><google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #cccccc;}br {mso-data-placement:same-cell;}--></style><table xmlns="http://www.w3.org/1999/xhtml" cellspacing="0" cellpadding="0" dir="ltr" border="1" style="table-layout:fixed;font-size:10pt;font-family:Arial;width:0px;border-collapse:collapse;border:none" data-sheets-root="1"><colgroup><col width="100"/><col width="100"/><col width="100"/></colgroup><tbody>
<tr style="height:21px;"><td style="${cellStyle}font-size:14pt;font-weight:bold;background-color:#d9ead3;text-align:center;" rowspan="1" colspan="3" data-sheets-value="${attribute({ 1: 2, 2: "Budget" })}">Budget</td></tr>
<tr style="height:21px;"><td style="${cellStyle}text-align:right;"${number(1234.5678, "#,##0.00")}>1,234.57</td><td style="${cellStyle}color:#ff0000;text-align:right;"${number(2469.1356, "#,##0.00")} data-sheets-formula="=R[0]C[-1]*2">2,469.14</td><td style="${cellStyle}text-align:right;"${number(46053, "yyyy-mm-dd")}>2026-01-31</td></tr>
<tr style="height:21px;"><td style="${cellStyle}" data-sheets-value="${attribute({ 1: 2, 2: "007", 6: 1 })}">007</td><td style="${cellStyle}text-align:right;"${number(8)} data-sheets-formula="=GOOGLEFINANCE(R[-1]C[-1])">8</td><td style="${cellStyle}text-align:right;"${number(3)} data-sheets-formula="=R[9]C[9]+3">3</td></tr></tbody></table>`);
	await expectCell("B2", "Budget");
	await expectCell("B3", "1,234.57");
	await expectCell("D3", "2026-01-31");
	await expectCell("B4", "007");
	expect(await contents("B3")).toBe("1234.5678");
	expect(await contents("C3")).toBe("=B3*2");
	// Functions unknown here, and cells that didn't come along: their results stay.
	expect(await contents("C4")).toBe("8");
	expect(await contents("D4")).toBe("3");
	expect(await look("B2")).toMatchObject({ fontWeight: "700", fill: "#d9ead3", fontSize: "14px" });
	expect((await look("C3")).color).toBe("rgb(255, 0, 0)");
	expect((await look("B3")).fontSize).toBe("12px");
	expect(await cell("B3").evaluate((element) => element.style.boxShadow)).toBe("");
	const across = (await cell("B2").boundingBox())?.width ?? 0;
	expect(across / ((await cell("B3").boundingBox())?.width ?? 1)).toBeCloseTo(3, 1);
	await shot("41-from-google");
	// A cell on its own comes without a table.
	await goTo("F2");
	await pasteFrom(
		`<span style="font-size:10pt;font-family:Arial;font-weight:bold;" data-sheets-root="1"${number(0.25, "0.0%")}>25.0%</span>`,
	);
	await expectCell("F2", "25.0%");
	expect((await look("F2")).fontWeight).toBe("700");
}, 60_000);

it("pastes from Excel", async () => {
	await newSheet();
	await pasteFrom(`<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta http-equiv=Content-Type content="text/html; charset=utf-8"><meta name=ProgId content=Excel.Sheet><meta name=Generator content="Microsoft Excel 15"><style>
<!--table {mso-displayed-decimal-separator:"\\.";}
br {mso-data-placement:same-cell;}
td {padding-top:1px; mso-ignore:padding; color:black; font-size:11.0pt; font-weight:400; font-style:normal; text-decoration:none; font-family:Calibri, sans-serif; mso-number-format:General; text-align:general; vertical-align:bottom; border:none; white-space:nowrap;}
.xl65 {color:white; font-weight:700; text-align:center; border:.5pt solid windowtext; background:#4472C4; mso-pattern:black none;}
.xl66 {mso-number-format:"\\0022$\\0022\\#\\,\\#\\#0\\.00"; border-bottom:.5pt solid windowtext;}
.xl67 {mso-number-format:"d\\-mmm\\-yy";}
.xl68 {mso-number-format:"\\@"; font-style:italic; text-decoration:underline;}
.xl69 {white-space:normal;}
--></style></head><body link="#0563C1" vlink="#954F72"><table border=0 cellpadding=0 cellspacing=0 width=192 style='border-collapse:collapse;width:144pt'><!--StartFragment-->
 <col width=64 span=3 style='width:48pt'>
 <tr height=20 style='height:15.0pt'><td colspan=2 height=20 class=xl65 width=128 style='height:15.0pt;width:96pt'>Costs</td><td class=xl66>&nbsp;</td></tr>
 <tr height=20 style='height:15.0pt'><td height=20 class=xl66 align=right style='height:15.0pt'>$1,234.50</td><td class=xl67 align=right>31-Jan-26</td><td class=xl68>007</td></tr>
 <tr height=20 style='height:15.0pt'><td height=20 colspan=3 style='height:15.0pt;mso-ignore:colspan'>A long remark that runs on</td></tr>
 <tr height=40 style='height:30.0pt'><td height=40 class=xl69>two<br>    lines</td><td align=right>12</td><td>x<font class="font5">y</font></td></tr>
<!--EndFragment--></table></body></html>`);
	await expectCell("A1", "Costs");
	await expectCell("A2", "$1,234.50");
	await expectCell("B2", "31-Jan-26");
	await expectCell("C2", "007");
	await expectCell("A4", "two\nlines");
	await expectCell("C4", "xy");
	expect(await contents("A2")).toBe("1234.5");
	expect(await contents("B4")).toBe("12");
	expect(await contents("C1")).toBe("");
	expect(await look("A1")).toMatchObject({
		fontWeight: "700",
		fill: "#4472c4",
		color: "rgb(255, 255, 255)",
		fontSize: "12px",
	});
	expect(await look("C2")).toMatchObject({ fontStyle: "italic", textDecorationLine: "underline" });
	expect(await cell("A2").evaluate((element) => element.style.boxShadow)).toContain("inset");
	const width = async (address: string) => (await cell(address).boundingBox())?.width ?? 0;
	expect((await width("A1")) / (await width("A2"))).toBeCloseTo(2, 1);
	// The remark is long, not merged, so there is room next to it.
	await goTo("B3");
	await type("free\n");
	await expectCell("B3", "free");
	await shot("42-from-excel");
}, 60_000);

it("pastes tables from web pages and documents, and nothing that could do harm", async () => {
	await newSheet();
	const asked: string[] = [];
	page.on("request", (request) => asked.push(request.url()));
	await pasteFrom(`<html><body><!--StartFragment--><table style="color:rgb(230,230,230);font-size:16px"><thead><tr><th>Name</th><th style="text-align:start">Share</th></tr></thead><tbody>
<tr style="background:rgba(0,0,0,0.2)"><td><p>Ada &amp; <i>co</i></p><p>Ltd</p></td><td><strong>12.5%</strong></td></tr>
<tr><td onclick="window.hacked=1"><img src="http://tracker.example/x.png" onerror="window.hacked=1"><script>window.hacked=1</script><a href="javascript:window.hacked=1"><s>gone</s></a></td><td style="background-image:url(http://tracker.example/y.png);color:darkred">  1,000
 </td></tr></tbody></table><!--EndFragment--></body></html>`);
	await expectCell("A1", "Name");
	await expectCell("A2", "Ada & co\nLtd");
	await expectCell("B2", "12.50%");
	await expectCell("A3", "gone");
	await expectCell("B3", "1,000");
	expect(await contents("B3")).toBe("1000");
	expect((await look("A1")).fontWeight).toBe("700");
	expect(await look("B2")).toMatchObject({ fontWeight: "700", fill: "#cccccc" });
	expect((await look("A3")).textDecorationLine).toBe("line-through");
	expect((await look("B3")).color).toBe("rgb(139, 0, 0)");
	// The page's light text would be unreadable without its dark background.
	expect((await look("A1")).color).not.toBe("rgb(230, 230, 230)");
	expect((await look("A2")).color).not.toBe("rgb(230, 230, 230)");
	expect(await page.evaluate(() => "hacked" in window)).toBe(false);
	expect(asked.filter((url) => url.includes("tracker"))).toEqual([]);
	expect((await cell("A2").boundingBox())?.height).toBeGreaterThan(30);
	await shot("43-from-web");
	// With more than a table on the clipboard, its plain text keeps all of it.
	await goTo("E1");
	await pasteFrom("<h1>Report</h1><table><tr><td>1</td></tr></table>", "Report\n1");
	await expectCell("E1", "Report");
	await expectCell("E2", "1");
	await goTo("G1");
	await pasteFrom("<p>Just <b>text</b></p>", "Just text");
	await expectCell("G1", "Just text");
	await goTo("I1");
	await pasteFrom("<table><caption>May</caption><tr><td>2</td></tr></table>", "May\n2");
	await expectCell("I1", "May");
	// Colours by name, and one that only says "like around it".
	await goTo("K1");
	const named = ["red", "Indigo", "rebeccapurple", "inherit"];
	await pasteFrom(
		`<table><tr>${named.map((name) => `<td style="color:${name}">${name}</td>`).join("")}</tr></table>`,
	);
	await expectCell("N1", "inherit");
	expect((await look("K1")).color).toBe("rgb(255, 0, 0)");
	expect((await look("L1")).color).toBe("rgb(75, 0, 130)");
	expect((await look("M1")).color).toBe("rgb(102, 51, 153)");
	expect((await look("N1")).color).toBe((await look("G1")).color);
}, 60_000);

it("pastes from LibreOffice", async () => {
	await newSheet();
	await goTo("B2");
	// It writes what Google Sheets does as well, but without the decimals.
	await pasteFrom(`<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.0 Transitional//EN"><html><head><meta http-equiv="content-type" content="text/html; charset=utf-8"/><title></title><meta name="generator" content="LibreOffice 25.8.1.1 (Windows)"/><style type="text/css">body,div,table,thead,tbody,tfoot,tr,th,td,p { font-family:"Liberation Sans"; font-size:x-small }</style></head><body><table cellspacing="0" border="0"><colgroup span="2" width="85"></colgroup>
<tr><td height="17" align="right" bgcolor="#FFFF00" sdval="1234.56" sdnum="1033;0;#,##0.00"${number(1234, "#,##0.00")}><b><font color="#C9211E">1,234.56</font></b></td><td align="right" sdval="2469.12" sdnum="1033;0;#,##0.00"${number(2469, "#,##0.00")} data-sheets-formula="=R[0]C[-1]*2">2,469.12</td></tr>
<tr><td height="17" align="left" data-sheets-value="${attribute({ 1: 2, 2: "007" })}">007</td><td align="right" sdval="46053" sdnum="1033;0;YYYY-MM-DD">2026-01-31</td></tr></table></body></html>`);
	await expectCell("B2", "1,234.56");
	await expectCell("B3", "007");
	await expectCell("C3", "2026-01-31");
	expect(await contents("B2")).toBe("1234.56");
	expect(await contents("C2")).toBe("=B2*2");
	expect(await look("B2")).toMatchObject({
		fontWeight: "700",
		fill: "#ffff00",
		color: "rgb(201, 33, 30)",
	});
}, 60_000);

it("gives other apps a table with formatting", async () => {
	await newSheet();
	await type("Total\t=B2*2\n\t1.5\n");
	await goTo("A1");
	await press("Control+b");
	await goTo("A1:B2");
	const { html, text } = await copyFor();
	expect(text).toBe("Total\t3\n\t1.5");
	expect(html).toContain("font-weight:bold");
	expect(html).toContain('data-sheets-formula="=R[1]C[0]*2"');
	// Even without our own data, as a clipboard manager would bring it back in another tab.
	await newSheet();
	await goTo("C1");
	await pasteFrom(html, text);
	await expectCell("D1", "3");
	expect(await contents("D1")).toBe("=D2*2");
	expect((await look("C1")).fontWeight).toBe("700");
}, 60_000);

it("pastes onto merged cells", async () => {
	await newSheet();
	await type("a\tb\nc\td\n");
	await goTo("D1:E1");
	await page.getByRole("button", { name: "Merge cells" }).click();
	await goTo("A1");
	await press("Control+c");
	await goTo("D1");
	await press("Control+v");
	await expectCell("D1", "a");
	const width = async (address: string) => (await cell(address).boundingBox())?.width ?? 0;
	expect((await width("D1")) / (await width("A1"))).toBeCloseTo(2, 1);
	await goTo("A1:B2");
	await press("Control+c");
	await goTo("D1");
	await press("Control+v");
	await expectCell("E1", "b");
	await expectCell("E2", "d");
	await click("G", 1);
	// All of it is selected afterwards, also past the rows there were so far.
	await pasteFrom("", Array.from({ length: 1_200 }, (_, index) => `${index}`).join("\n"));
	expect(await page.getByLabel("Go to cell").inputValue()).toBe("G1:G1200");
}, 60_000);
