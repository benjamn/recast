import assert from "assert";
import sourceMap from "source-map-js";
import * as recast from "../main";
import * as types from "ast-types";
const n = types.namedTypes;
const b = types.builders;
const NodePath = types.NodePath;
import { fromString } from "../lib/lines";
import { parse } from "../lib/parser";
import { Printer } from "../lib/printer";
import { composeSourceMaps } from "../lib/util";
import { EOL as eol } from "os";

describe("source maps", function () {
  it("preserves mappings when locking indentation", function () {
    const lines = fromString("alpha\n  beta", { sourceFileName: "source.js" });
    const originalMap = lines.getSourceMap("source.map");
    const locked = lines.lockIndentTail();
    assert.deepStrictEqual(locked.getSourceMap("source.map"), originalMap);
    assert.strictEqual(lines.indent(2).toString(), "  alpha\n    beta");
    assert.strictEqual(locked.indent(2).toString(), "  alpha\n  beta");
  });

  it("maps reused multiline literals when an enclosing block changes", function () {
    const code =
      "function outer() {\n  {`alpha\n  beta\n  gamma`; following();}\n}";
    const ast = parse(code, { sourceFileName: "original.js" });
    ast.program.body[0].body.body[0].body.push(
      b.expressionStatement(b.callExpression(b.identifier("added"), [])),
    );
    const printed = recast.print(ast, { sourceMapName: "output.map" });
    const consumer = new sourceMap.SourceMapConsumer(printed.map!);
    const expected: [string, number, number][] = [
      ["outer", 1, 9],
      ["alpha", 2, 4],
      ["beta", 3, 2],
      ["gamma", 4, 2],
      ["following", 4, 10],
    ];
    expected.forEach(function ([token, line, column]) {
      const index = printed.code.indexOf(token);
      assert.ok(index >= 0);
      const prefix = printed.code.slice(0, index).split("\n");
      assert.deepStrictEqual(
        consumer.originalPositionFor({
          line: prefix.length,
          column: prefix[prefix.length - 1].length,
        }),
        { source: "original.js", line, column, name: null },
      );
    });
  });

  it("should generate correct mappings", function () {
    const code = ["function foo(bar) {", "  return 1 + bar;", "}"].join(eol);

    fromString(code);
    const ast = parse(code, {
      sourceFileName: "source.js",
    });

    const path = new NodePath(ast);
    const returnPath = path.get("program", "body", 0, "body", "body", 0);
    n.ReturnStatement.assert(returnPath.value);

    const leftPath = returnPath.get("argument", "left");
    const leftValue = leftPath.value;
    const rightPath = returnPath.get("argument", "right");

    leftPath.replace(rightPath.value);
    rightPath.replace(leftValue);

    const sourceRoot = "path/to/source/root";
    const printed = new Printer({
      sourceMapName: "source.map.json",
      sourceRoot: sourceRoot,
    }).print(ast);

    assert.ok(printed.map);

    assert.strictEqual(printed.map.file, "source.map.json");

    assert.strictEqual(printed.map.sourceRoot, sourceRoot);

    const smc = new sourceMap.SourceMapConsumer(printed.map);

    function check(
      origLine: any,
      origCol: any,
      genLine: any,
      genCol: any,
      lastColumn: any,
    ) {
      assert.deepEqual(
        smc.originalPositionFor({
          line: genLine,
          column: genCol,
        }),
        {
          source: sourceRoot + "/source.js",
          line: origLine,
          column: origCol,
          name: null,
        },
      );

      assert.deepEqual(
        smc.generatedPositionFor({
          source: sourceRoot + "/source.js",
          line: origLine,
          column: origCol,
        }),
        {
          line: genLine,
          column: genCol,
          lastColumn: lastColumn,
        },
      );
    }

    check(1, 0, 1, 0, null); // function
    check(1, 18, 1, 18, null); // {
    check(2, 13, 2, 9, null); // bar
    check(2, 9, 2, 15, null); // 1
    check(3, 0, 3, 0, null); // }
  });

  it("should compose with inputSourceMap", function () {
    function addUseStrict(ast: any) {
      return recast.visit(ast, {
        visitFunction: function (path) {
          path
            .get("body", "body")
            .unshift(b.expressionStatement(b.literal("use strict")));
          this.traverse(path);
        },
      });
    }

    function stripConsole(ast: any) {
      return recast.visit(ast, {
        visitCallExpression: function (path) {
          const node = path.value;
          if (
            n.MemberExpression.check(node.callee) &&
            n.Identifier.check(node.callee.object) &&
            node.callee.object.name === "console"
          ) {
            n.ExpressionStatement.assert(path.parent.node);
            path.parent.replace();
            return false;
          }
          return;
        },
      });
    }

    const code = [
      "function add(a, b) {",
      "  var sum = a + b;",
      "  console.log(a, b);",
      "  return sum;",
      "}",
    ].join(eol);

    const ast = parse(code, {
      sourceFileName: "original.js",
    });

    const useStrictResult = new Printer({
      sourceMapName: "useStrict.map.json",
    }).print(addUseStrict(ast));

    const useStrictAst = parse(useStrictResult.code, {
      sourceFileName: "useStrict.js",
    });

    const oneStepResult = new Printer({
      sourceMapName: "oneStep.map.json",
    }).print(stripConsole(ast));

    const twoStepResult = new Printer({
      sourceMapName: "twoStep.map.json",
      inputSourceMap: useStrictResult.map,
    }).print(stripConsole(useStrictAst));

    assert.strictEqual(oneStepResult.code, twoStepResult.code);

    const smc1 = new sourceMap.SourceMapConsumer(oneStepResult.map);
    const smc2 = new sourceMap.SourceMapConsumer(twoStepResult.map);

    smc1.eachMapping(function (mapping) {
      const pos = {
        line: mapping.generatedLine,
        column: mapping.generatedColumn,
      };

      const orig1 = smc1.originalPositionFor(pos);
      const orig2 = smc2.originalPositionFor(pos);

      // The composition of the source maps generated separately from
      // the two transforms should be equivalent to the source map
      // generated from the composition of the two transforms.
      assert.deepEqual(orig1, orig2);

      // Make sure the two-step source map refers back to the original
      // source instead of the intermediate source.
      assert.strictEqual(orig2.source, "original.js");
    });
  });

  it("should work when a child node becomes null", function () {
    // https://github.com/facebook/regenerator/issues/103
    const code = ["for (var i = 0; false; i++)", "  log(i);"].join(eol);
    const ast = parse(code);
    const path = new NodePath(ast);

    const updatePath = path.get("program", "body", 0, "update");
    n.UpdateExpression.assert(updatePath.value);

    updatePath.replace(null);

    const printed = new Printer().print(ast);
    assert.strictEqual(
      printed.code,
      ["for (var i = 0; false; )", "  log(i);"].join(eol),
    );
  });

  it("should tolerate programs that become empty", function () {
    const source = "foo();";
    const ast = recast.parse(source, {
      sourceFileName: "foo.js",
    });

    assert.strictEqual(ast.program.body.length, 1);
    ast.program.body.length = 0;

    const result = recast.print(ast, {
      sourceMapName: "foo.map.json",
    });

    assert.strictEqual(result.map.file, "foo.map.json");
    assert.deepEqual(result.map.sources, []);
    assert.deepEqual(result.map.names, []);
    assert.strictEqual(result.map.mappings, "");
  });

  it("should generate correct mappings for dedented code", function () {
    // https://github.com/benjamn/recast/issues/1402
    const code = [
      "(",
      "",
      "  () => {",
      'update({ message: "test" });',
      "} )",
    ].join(eol);

    const ast = parse(code, {
      sourceFileName: "source.js",
    });

    const scope = b.identifier("scope");

    recast.visit(ast, {
      visitIdentifier: function (path) {
        if (path.value.name === "message") return false;
        path.replace(b.memberExpression(scope, path.node, false));
        return false;
      },
    });

    const expressionPath = new NodePath(ast).get("program", "body", 0);
    n.ExpressionStatement.assert(expressionPath.value);

    // Reusing the parenthesized arrow function dedents it by two columns,
    // but the lines of its body already begin at column zero, so they do not
    // move along with it.
    const printed = new Printer({
      sourceMapName: "source.map.json",
    }).print(
      b.arrowFunctionExpression([scope], expressionPath.value.expression),
    );

    assert.strictEqual(
      printed.code,
      ["scope => () => {", 'scope.update({ message: "test" });', "}"].join(eol),
    );

    const smc = new sourceMap.SourceMapConsumer(printed.map);

    function check(origLine: any, origCol: any, genLine: any, genCol: any) {
      assert.deepEqual(
        smc.originalPositionFor({
          line: genLine,
          column: genCol,
        }),
        {
          source: "source.js",
          line: origLine,
          column: origCol,
          name: null,
        },
      );

      assert.deepEqual(
        smc.generatedPositionFor({
          source: "source.js",
          line: origLine,
          column: origCol,
        }),
        {
          line: genLine,
          column: genCol,
          lastColumn: null,
        },
      );
    }

    check(3, 2, 1, 9); // (
    check(3, 8, 1, 15); // {
    check(4, 0, 2, 6); // update
    check(4, 25, 2, 31); // }
    check(5, 0, 3, 0); // }
  });

  it("maps the parameter of a reprinted index signature", function () {
    const code = "interface A { [key: string]: number }";
    const ast = parse(code, {
      parser: require("../parsers/typescript"),
      sourceFileName: "source.ts",
    });
    ast.program.body[0].body.body[0].readonly = true;

    const printed = recast.print(ast, { sourceMapName: "output.map" });
    assert.strictEqual(
      printed.code,
      "interface A { readonly [key: string]: number }",
    );

    const smc = new sourceMap.SourceMapConsumer(printed.map);
    ["key", "string"].forEach(function (name) {
      assert.deepEqual(
        smc.originalPositionFor({
          line: 1,
          column: printed.code.indexOf(name),
        }),
        {
          source: "source.ts",
          line: 1,
          column: code.indexOf(name),
          name: null,
        },
      );
    });
  });

  it("accepts an inputSourceMap without the content of its sources", function () {
    const inputSourceMap = {
      version: 3,
      sources: ["original.js"],
      names: [],
      mappings: "AAAA",
      sourcesContent: [null],
    };
    const ast = parse("a;", { sourceFileName: "input.js" });
    const { map } = recast.print(ast, {
      sourceMapName: "output.map",
      inputSourceMap,
    });

    assert.deepStrictEqual(map.sources, ["original.js"]);
    assert.strictEqual(map.sourcesContent, undefined);
  });

  it("keeps unmapped regions when composing source maps", function () {
    const map = composeSourceMaps(
      { version: 3, sources: ["a.js"], names: [], mappings: "AAAA" },
      { version: "3", sources: ["b.js"], names: [], mappings: "AAAA,K,KAAU" },
    );
    const smc = new sourceMap.SourceMapConsumer(map!);
    const sourceAt = (column: number) =>
      smc.originalPositionFor({ line: 1, column }).source;

    assert.strictEqual(sourceAt(4), "a.js");
    assert.strictEqual(sourceAt(6), null);
    assert.strictEqual(sourceAt(10), "a.js");
  });

  it("keeps unmapped regions of an inputSourceMap", function () {
    const ast = parse("a;b;c;", { sourceFileName: "input.js" });
    const { code, map } = recast.print(ast, {
      sourceMapName: "output.map",
      inputSourceMap: {
        version: 3,
        sources: ["original.js"],
        names: [],
        mappings: "AAAA,E,EAAE",
      },
    });
    const smc = new sourceMap.SourceMapConsumer(map);
    const sourceOf = (name: string) =>
      smc.originalPositionFor({ line: 1, column: code.indexOf(name) }).source;

    assert.strictEqual(code, "a;b;c;");
    assert.strictEqual(sourceOf("a"), "original.js");
    assert.strictEqual(sourceOf("b"), null);
    assert.strictEqual(sourceOf("c"), "original.js");
  });

  describe("columns of code that is indented with tabs", function () {
    const code = [
      "function outer() {",
      "\tif (condition) {",
      "\t\tfirst(one, two);",
      "\t}",
      "\t  second();",
      "  \tthird();",
      "}",
    ].join(eol);

    function print(source: string, parseOptions: object, printOptions: object) {
      const ast = parse(source, {
        sourceFileName: "source.js",
        ...parseOptions,
      });
      // The block of the if statement is reprinted, the rest is reused.
      ast.program.body[0].body.body[0].consequent.body.push(
        b.expressionStatement(b.identifier("added")),
      );
      return recast.print(ast, { sourceMapName: "out.map", ...printOptions });
    }

    function getPosition(text: string, word: string) {
      const before = text.slice(0, text.indexOf(word)).split(eol);
      return { line: before.length, column: before.pop()!.length };
    }

    function checkWords(
      source: string,
      printed: ReturnType<typeof recast.print>,
    ) {
      const smc = new sourceMap.SourceMapConsumer(printed.map);
      ["if", "condition", "first", "two", "second", "third"].forEach((word) => {
        const original = getPosition(source, word);
        const generated = getPosition(printed.code, word);
        const { line, column } = smc.originalPositionFor(generated);
        assert.deepStrictEqual({ line, column }, original, word);
        assert.deepStrictEqual(
          smc.generatedPositionFor({ source: "source.js", ...original }),
          { ...generated, lastColumn: null },
          word,
        );
      });
      assert.strictEqual(smc.sourceContentFor("source.js"), source);
    }

    const useTabs = { useTabs: true };
    const useTabsOnly = { useTabs: true, reuseWhitespace: false };
    const tabWidth = { tabWidth: 2 };

    it("counts a tab as one character", function () {
      checkWords(code, print(code, {}, {}));
      checkWords(code, print(code, {}, useTabs));
      checkWords(code, print(code, {}, useTabsOnly));
    });

    it("does not depend on the tabWidth", function () {
      checkWords(code, print(code, tabWidth, {}));
      checkWords(code, print(code, {}, tabWidth));
      checkWords(code, print(code, {}, { ...tabWidth, ...useTabs }));
      checkWords(code, print(code, tabWidth, { ...tabWidth, ...useTabs }));
    });

    it("is right when spaces are printed as tabs", function () {
      const spaces = code.replace(/\t/g, "    ");
      checkWords(spaces, print(spaces, {}, useTabs));
      checkWords(spaces, print(spaces, {}, useTabsOnly));
    });

    it("is right with an inputSourceMap", function () {
      const input = print(code, {}, useTabs);
      const ast = parse(input.code, { sourceFileName: "input.js" });
      ast.program.body = [b.blockStatement(ast.program.body)];
      const printed = recast.print(ast, {
        sourceMapName: "out.map",
        inputSourceMap: input.map,
      });
      checkWords(code, printed);
    });
  });

  it("does not count a byte order mark", function () {
    const ast = parse("\uFEFFa;", { sourceFileName: "source.js" });
    const { map } = recast.print(ast, { sourceMapName: "out.map" });
    const { line, column } = new sourceMap.SourceMapConsumer(
      map,
    ).originalPositionFor({ line: 1, column: 0 });
    assert.deepStrictEqual({ line, column }, { line: 1, column: 0 });
  });
});

describe("names in composed source maps", function () {
  it("preserves original names through the public print API", function () {
    const input = new sourceMap.SourceMapGenerator({ file: "input.js" });
    input.addMapping({
      generated: { line: 1, column: 0 },
      original: { line: 1, column: 0 },
      source: "original.js",
      name: "longName",
    });
    input.setSourceContent("original.js", "longName();");
    const ast = recast.parse("a();", { sourceFileName: "input.js" });
    const result = recast.print(ast, {
      sourceMapName: "output.map",
      inputSourceMap: input.toJSON(),
    });
    const consumer = new sourceMap.SourceMapConsumer(result.map!);
    assert.deepStrictEqual(
      consumer.originalPositionFor({ line: 1, column: 0 }),
      {
        source: "original.js",
        line: 1,
        column: 0,
        name: "longName",
      },
    );
  });

  it("prefers original names, even empty ones, over intermediate names", function () {
    ["originalName", null, ""].forEach(function (name) {
      const former = new sourceMap.SourceMapGenerator({ file: "input.js" });
      former.addMapping({
        generated: { line: 1, column: 0 },
        original: { line: 1, column: 0 },
        source: "original.js",
        name,
      });
      const latter = new sourceMap.SourceMapGenerator({ file: "output.js" });
      latter.addMapping({
        generated: { line: 1, column: 0 },
        original: { line: 1, column: 0 },
        source: "input.js",
        name: "intermediateName",
      });
      const map = composeSourceMaps(former.toJSON(), latter.toJSON());
      const consumer = new sourceMap.SourceMapConsumer(map!);
      assert.strictEqual(
        consumer.originalPositionFor({ line: 1, column: 0 }).name,
        name ?? "intermediateName",
      );
    });
  });
});
