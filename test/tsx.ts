"use strict";

import * as parser from "../parsers/babel-ts";
import { EOL as eol } from "os";
import * as recast from "../main";
import assert from "assert";

describe("Babel TSX Compatibility", function () {
  function check(lines: string[]) {
    const code = lines.join(eol);
    const ast = recast.parse(code, { parser });
    const output = recast.prettyPrint(ast, { tabWidth: 2 }).code;
    assert.strictEqual(code, output);
  }

  it("should parse and print typed JSX elements", function () {
    check(["<Foo<Bar> />;"]);
  });

  it("keeps the comma that distinguishes a generic arrow from JSX", function () {
    check(["const id = <T,>(value: T) => value;"]);
    check(["const id = <", "  // type", "  T,", ">(value: T) => value;"]);
  });

  it("should parse and print accessor fields", function () {
    check(["class A {", "  @observable", "  accessor count: number = 0;", "}"]);
  });
});
