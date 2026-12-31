import assert from "assert";
import * as recast from "../main";
import getBabelOptions from "../parsers/_babel_options";

const versions = {
  7: require("@babel/parser"),
  8: require("babel-parser-8"),
};

// The plugins that each built-in Babel parser adds to the shared options.
const parsers = {
  babel: ["jsx", "flow"],
  "babel-ts": ["jsx", "typescript"],
  flow: ["jsx", "flow"],
  typescript: ["typescript"],
};

describe("Babel options", function () {
  for (const [major, babel] of Object.entries(versions)) {
    for (const [name, plugins] of Object.entries(parsers)) {
      it(`lets Babel ${major} parse with the ${name} parser options`, function () {
        const parser = {
          parse(source: string) {
            const options = getBabelOptions(undefined, Number(major));
            options.plugins.push(...(plugins as any));
            return babel.parse(source, options);
          },
        };
        const code =
          'import a from "a" with { type: "json" };\nconst b = a |> c;';
        assert.strictEqual(
          recast.print(recast.parse(code, { parser })).code,
          code,
        );
      });
    }
  }

  it("keeps the Babel 7 plugins that Babel 8 removed", function () {
    const code = '#{ a: 1m };\nimport a from "a" assert { type: "json" };';
    const options = getBabelOptions(undefined, 7);
    assert.doesNotThrow(() => versions[7].parse(code, options));
  });

  it("prints a bare F# `await` that Babel 8 can parse again", function () {
    const options = getBabelOptions(undefined, 8);
    for (const code of [
      "async () => a |> await;",
      "async () => a |> await |> f;",
      "async () => [a |> await, b];",
    ]) {
      const ast = recast.parse(code, {
        parser: {
          parse: (source: string) => versions[8].parse(source, options),
        },
      });
      const printed = recast.prettyPrint(ast).code;
      assert.strictEqual(printed, code);
      assert.doesNotThrow(() => versions[8].parse(printed, options));
    }
  });

  it("uses the options of the installed @babel/parser", function () {
    const installed = require("@babel/parser/package.json").version;
    assert.deepStrictEqual(
      getBabelOptions(),
      getBabelOptions(undefined, parseInt(installed, 10)),
    );
  });
});
