import { expect, test } from "bun:test";
import { mapRegex } from "../../src/core/mappers/regex.js";

const replacement = (type: string, out: string) =>
  mapRegex([{ comment: "", in: "x", out, type }], { characterId: "c" }).rows[0]!.replace_string;

for (const type of ["editinput", "editprocess", "editoutput"]) {
  test(`${type} replacements keep document markup verbatim`, () => {
    expect(replacement(type, "<head>rules</head><body>$1</body> end")).toBe("<head>rules</head><body>$1</body> end");
    expect(replacement(type, "<style>.a{}</style> text")).toBe("<style>.a{}</style> text");
    expect(replacement(type, "@@move_top  <title>$1</title>!")).toBe(" <title>$1</title>!");
  });
}

test("editdisplay replacements still drop document boundaries", () => {
  expect(replacement("editdisplay", "<body>$1</body> end")).toBe("$1 end");
});
