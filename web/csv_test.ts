import { assertEquals } from "jsr:@std/assert@1";
import { csvEscape, toCsv } from "./csv.js";

Deno.test("formula prefixes are neutralized with a leading apostrophe", () => {
  assertEquals(csvEscape("=cmd|'/C calc"), "'=cmd|'/C calc");
  assertEquals(csvEscape("+1+1"), "'+1+1");
  assertEquals(csvEscape("-2+3"), "'-2+3");
  assertEquals(csvEscape("@SUM(A1)"), "'@SUM(A1)");
});

Deno.test("plain values are untouched", () => {
  assertEquals(csvEscape("John Smith"), "John Smith");
  assertEquals(csvEscape("4905 S WILTON PL"), "4905 S WILTON PL");
  assertEquals(csvEscape(""), "");
  assertEquals(csvEscape(null), "");
});

Deno.test("embedded quotes are doubled and the cell is wrapped", () => {
  assertEquals(csvEscape('he said "hi"'), '"he said ""hi"""');
});

Deno.test("commas and newlines force wrapping", () => {
  assertEquals(csvEscape("a,b"), '"a,b"');
  assertEquals(csvEscape("line1\nline2"), '"line1\nline2"');
});

Deno.test("a formula cell containing quotes is both neutralized and wrapped", () => {
  assertEquals(csvEscape('=HYPERLINK("http://x")'), '"\'=HYPERLINK(""http://x"")"');
});

Deno.test("toCsv writes a header row then CRLF-separated data rows", () => {
  const rows = [
    { name: "Jane", phone: "555-1" },
    { name: "=BAD", phone: "555,2" },
  ];
  const out = toCsv(rows, ["name", "phone"]);
  assertEquals(out, 'name,phone\r\nJane,555-1\r\n\'=BAD,"555,2"');
});
