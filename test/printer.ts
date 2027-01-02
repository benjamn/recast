import assert from "assert";
import * as types from "ast-types";
import { EOL as eol } from "os";
import { fromString } from "../lib/lines";
import { parse } from "../lib/parser";
import { Printer } from "../lib/printer";
import * as recast from "../main";
const n = types.namedTypes;
const b = types.builders;
const linesModule = require("../lib/lines");

import * as tsParser from "../parsers/typescript";

describe("printer", function () {
  // Text after a newline in a template literal, or after a line continuation
  // in a string literal, is part of the string's value, so reusing its source
  // somewhere with different indentation must leave those lines alone (issue
  // #1419).
  describe("reused multiline string indentation", function () {
    const wrapInIf = (ast: any) => {
      ast.program.body = [
        b.ifStatement(b.identifier("c"), b.blockStatement(ast.program.body)),
      ];
    };
    const unwrapIf = (ast: any) => {
      ast.program.body = ast.program.body[0].consequent.body;
    };
    const pushCall = (ast: any) => {
      ast.program.body[0].body.push(
        b.expressionStatement(b.callExpression(b.identifier("added"), [])),
      );
    };
    const renameFirstDeclaration = (ast: any) => {
      ast.program.body[0].declarations[0].id.name = "renamed";
    };
    const allParsers = ["acorn", "babel", "esprima", "flow", "typescript"];

    const cases: {
      name: string;
      parsers?: string[];
      source: string[];
      mutate: (ast: any) => void;
      expected: string[];
    }[] = [
      {
        name: "an empty multiline template in a changed block",
        source: ["{`", "`}"],
        mutate: (ast) => ast.program.body[0].body.push(b.emptyStatement()),
        expected: ["{", "  `", "`", "}"],
      },
      {
        name: "a template moved into a new block",
        parsers: allParsers,
        source: ["foo(`a", "  b`);"],
        mutate: wrapInIf,
        expected: ["if (c) {", "  foo(`a", "  b`);", "}"],
      },
      {
        name: "a template moved out of a block",
        parsers: allParsers,
        source: ["if (c) {", "  foo(`a", "  b`);", "}"],
        mutate: unwrapIf,
        expected: ["foo(`a", "  b`);"],
      },
      {
        name: "a string with line continuations moved into a new block",
        parsers: allParsers,
        source: ["foo('a\\", "b\\", "  c');", "d;"],
        mutate: wrapInIf,
        expected: ["if (c) {", "  foo('a\\", "b\\", "  c');", "  d;", "}"],
      },
      {
        name: "a string with line continuations moved out of a block",
        parsers: allParsers,
        source: ["if (c) {", "  foo('a\\", "  b');", "}"],
        mutate: unwrapIf,
        expected: ["foo('a\\", "  b');"],
      },
      {
        name: "a directive with a line continuation",
        parsers: allParsers,
        source: ["function f() {", "'a\\", "b';", "}"],
        mutate: wrapInIf,
        expected: ["if (c) {", "  function f() {", "  'a\\", "b';", "  }", "}"],
      },
      {
        name: "a string type with a line continuation",
        parsers: ["babel", "flow", "typescript"],
        source: ["type T = 'a\\", "b';"],
        mutate: wrapInIf,
        expected: ["if (c) {", "  type T = 'a\\", "b';", "}"],
      },
      {
        // The edited quasi originally ended at the start of a line, so the
        // rest of that line is reused after the new text and must not stop
        // the joined line from being reindented.
        name: "an edited template moved into a new block",
        parsers: allParsers,
        source: ["x = `a", "${y}`;", "z;"],
        mutate: (ast) => {
          ast.program.body[0].expression.right.quasis[0].value = {
            raw: "z ",
            cooked: "z ",
          };
          wrapInIf(ast);
        },
        expected: ["if (c) {", "  x = `z ${y}`;", "  z;", "}"],
      },
      {
        // The code inside ${} may be reindented; the string text may not.
        name: "a multiline expression inside a template",
        source: ["{`first", "${ (", "  value + other", ") }", "last`}"],
        mutate: pushCall,
        expected: [
          "{",
          "  `first",
          "${ (",
          "    value + other",
          "  ) }",
          "last`",
          "  added();",
          "}",
        ],
      },
      {
        name: "tagged and nested templates",
        source: ["{String.raw`a", "  b${`nested", "  raw`}\\n`}"],
        mutate: pushCall,
        expected: [
          "{",
          "  String.raw`a",
          "  b${`nested",
          "  raw`}\\n`",
          "  added();",
          "}",
        ],
      },
      {
        // Unrelated edits must not make recast reprint return statements
        // that contain multiline templates.
        name: "a returned JSX element after an unrelated edit",
        parsers: ["babel"],
        source: [
          "const q = 1;",
          "function g() {",
          "  return <div className={`a",
          "    b`} />;",
          "}",
        ],
        mutate: renameFirstDeclaration,
        expected: [
          "const renamed = 1;",
          "function g() {",
          "  return <div className={`a",
          "    b`} />;",
          "}",
        ],
      },
      {
        name: "a returned call with comments after an unrelated edit",
        source: [
          "const q = 1;",
          "function f() {",
          "  return /* why */ foo(  1,   `a",
          "b`  ) // trailing",
          "  ;",
          "}",
        ],
        mutate: renameFirstDeclaration,
        expected: [
          "const renamed = 1;",
          "function f() {",
          "  return /* why */ foo(  1,   `a",
          "b`  ) // trailing",
          "  ;",
          "}",
        ],
      },
    ];

    cases.forEach(function ({ name, parsers, source, mutate, expected }) {
      (parsers || ["esprima"]).forEach(function (parserName) {
        it("preserves " + name + " [" + parserName + "]", function () {
          const options = { parser: require("../parsers/" + parserName) };
          const code = source.join(eol);
          const ast = parse(code, options);
          assert.strictEqual(recast.print(ast).code, code);
          mutate(ast);
          assert.strictEqual(recast.print(ast).code, expected.join(eol));
        });
      });
    });

    it("preserves tabs inside a reindented template", function () {
      const options = { tabWidth: 4, useTabs: true };
      const ast = parse(["foo(`a", "\tb`);"].join(eol), options);
      wrapInIf(ast);
      const output = recast.print(ast, options).code;
      // Check the text itself: recast.parse expands tabs before parsing, so
      // reparsing the output can't tell a tab from spaces.
      assert.ok(output.includes(["`a", "\tb`"].join(eol)), output);
    });

    it("preserves tabs inside a pretty-printed template", function () {
      const code = ["const a = `", "\tb", "\t\t${c}", "`;"].join(eol);
      assert.strictEqual(recast.prettyPrint(parse(code)).code, code);
    });

    it("preserves tabs inside an edited template", function () {
      const code = ["\tstyle.textContent = `", "\t\t.a {}", "\t`;"].join(eol);
      const ast = parse(code);
      const { value } = ast.program.body[0].expression.right.quasis[0];
      value.raw = value.cooked = value.raw.replace(".a", ".b");
      assert.strictEqual(recast.print(ast).code, code.replace(".a", ".b"));
    });

    it("preserves tabs inside a new template", function () {
      const ast = parse(["if (a) {", "  b();", "}"].join(eol));
      const text = "\n\tc\n\t\td\n";
      ast.program.body[0].consequent.body.push(
        b.expressionStatement(
          b.templateLiteral(
            [b.templateElement({ raw: text, cooked: text }, true)],
            [],
          ),
        ),
      );
      assert.strictEqual(
        recast.print(ast).code,
        ["if (a) {", "  b();", "", "  `", "\tc", "\t\td", "`;", "}"].join(eol),
      );
    });

    it("preserves spaces inside a template with useTabs", function () {
      const code = ["const a = `", "    b", "`;"].join(eol);
      const options = { tabWidth: 4, useTabs: true };
      assert.strictEqual(recast.prettyPrint(parse(code), options).code, code);
    });
  });

  it("Printer", function testPrinter(done) {
    const code = testPrinter + "";
    const ast = parse(code);
    const printer = new Printer();

    assert.strictEqual(typeof printer.print, "function");
    assert.strictEqual(printer.print(null).code, "");

    let string = printer.printGenerically(ast).code;
    assert.ok(string.indexOf("done();") > 0);

    string = printer.print(ast).code;

    // TODO

    assert.ok(string.indexOf("// TODO") > 0);

    done();
  });

  it("keeps an empty block on the if header line", function () {
    const test = b.identifier("isValid");
    const call = b.expressionStatement(
      b.callExpression(b.identifier("run"), []),
    );
    const printer = new Printer({ tabWidth: 2 });
    assert.strictEqual(
      printer.print(
        b.ifStatement(test, b.blockStatement([]), b.blockStatement([call])),
      ).code,
      ["if (isValid) {} else {", "  run();", "}"].join(eol),
    );
    assert.strictEqual(
      printer.print(b.ifStatement(test, call, b.blockStatement([]))).code,
      ["if (isValid)", "  run();", "else {}"].join(eol),
    );
  });

  it("keeps the alias of string export specifiers", function () {
    const parser = require("../parsers/babel");
    const options = { tabWidth: 2 };

    function check(code: string) {
      const ast = recast.parse(code, { parser });
      assert.strictEqual(recast.prettyPrint(ast, options).code, code);
    }

    check('export { "☿" as "Ami" } from "./x";');
    check('export { "a" as "b", "c", d as "d", "e" as e } from "m";');
    check(["let a, c;", 'export { a as "b", c };'].join(eol));
    check('import { "a" as a, "b" as c } from "m";');

    const ast = recast.parse('export { "a" as "a" } from "m";', { parser });
    ast.program.body[0].specifiers[0].exported.value = "b";
    assert.strictEqual(
      recast.print(ast).code,
      'export { "a" as "b" } from "m";',
    );
  });

  it("preserves the outer else with dangling if consequents", function () {
    const dangling = b.ifStatement(
      b.identifier("b"),
      b.expressionStatement(b.identifier("x")),
    );
    const cases: [types.namedTypes.IfStatement["consequent"], boolean][] = [
      [dangling, true],
      [b.ifStatement(b.identifier("b"), b.emptyStatement(), dangling), true],
      [b.whileStatement(b.identifier("b"), dangling), true],
      [b.forStatement(null, b.identifier("b"), null, dangling), true],
      [b.forInStatement(b.identifier("k"), b.identifier("o"), dangling), true],
      [b.forOfStatement(b.identifier("k"), b.identifier("o"), dangling), true],
      [b.labeledStatement(b.identifier("label"), dangling), true],
      [b.withStatement(b.identifier("obj"), dangling), true],
      [b.blockStatement([dangling]), true],
      [b.ifStatement(b.identifier("b"), dangling, b.emptyStatement()), false],
      [b.doWhileStatement(dangling, b.identifier("b")), false],
    ];
    cases.forEach(([consequent, block]) => {
      const ast = b.ifStatement(
        b.identifier("a"),
        consequent,
        b.expressionStatement(b.identifier("y")),
      );
      [recast.print, recast.prettyPrint].forEach((print) => {
        const code = print(ast).code;
        const outer = parse(code).program.body[0];
        assert.ok(outer.alternate, code);
        assert.strictEqual(
          n.BlockStatement.check(outer.consequent),
          block,
          code,
        );
      });
    });
  });

  ["", "while (c) "].forEach((loop) => {
    it("preserves the outer else after editing " + (loop || "if"), function () {
      const ast = parse(`if (a) ${loop}if (b) x; else z; else y;`);
      const consequent = ast.program.body[0].consequent;
      if (loop) {
        consequent.body = parse("if (b) x;").program.body[0];
      } else {
        consequent.alternate = null;
      }
      const code = recast.print(ast).code;
      const outer = parse(code).program.body[0];
      assert.strictEqual(outer.alternate.expression.name, "y");
    });
  });

  const uselessSemicolons = [
    "function a() {",
    '  return "a";',
    "};",
    "",
    "function b() {",
    '  return "b";',
    "};",
  ].join(eol);

  it("EmptyStatements", function () {
    const ast = parse(uselessSemicolons);
    const printer = new Printer({ tabWidth: 2 });

    const reprinted = printer.print(ast).code;
    assert.strictEqual(typeof reprinted, "string");
    assert.strictEqual(reprinted, uselessSemicolons);

    const generic = printer.printGenerically(ast).code;
    const withoutTrailingSemicolons = uselessSemicolons.replace(/\};/g, "}");
    assert.strictEqual(typeof generic, "string");
    assert.strictEqual(generic, withoutTrailingSemicolons);
  });

  it("keeps the semicolon at the end of a body", function () {
    const printer = new Printer({ tabWidth: 2 });
    [
      "a:\n;",
      "with (a) ;",
      "while (a)\n  ;",
      "for (; ; )\n  var a = {};",
    ].forEach(function (code) {
      assert.strictEqual(printer.printGenerically(parse(code)).code, code);
    });
  });

  it("prints a semicolon in place of a removed body", function () {
    const ast = parse("while (a) b();\nc();");
    ast.program.body[0].body = null;
    assert.strictEqual(
      new Printer({ tabWidth: 2 }).print(ast).code,
      "while (a)\n  ;\nc();",
    );
  });

  const importantSemicolons = [
    "var a = {};", // <--- this trailing semi-colon is very important
    "(function() {})();",
  ].join(eol);

  it("IffeAfterVariableDeclarationEndingInObjectLiteral", function () {
    const ast = parse(importantSemicolons);
    const printer = new Printer({ tabWidth: 2 });

    const reprinted = printer.printGenerically(ast).code;
    assert.strictEqual(typeof reprinted, "string");
    assert.strictEqual(reprinted, importantSemicolons);
  });

  const arrayExprWithTrailingComma = "[1, 2,];";
  const arrayExprWithoutTrailingComma = "[1, 2];";

  it("ArrayExpressionWithTrailingComma", function () {
    const ast = parse(arrayExprWithTrailingComma);
    const printer = new Printer({ tabWidth: 2 });

    const body = ast.program.body;
    const arrayExpr = body[0].expression;
    n.ArrayExpression.assert(arrayExpr);

    // This causes the array expression to be reprinted.
    const arrayExprOrig = arrayExpr.original;
    arrayExpr.original = null;

    assert.strictEqual(printer.print(ast).code, arrayExprWithoutTrailingComma);

    arrayExpr.original = arrayExprOrig;

    assert.strictEqual(printer.print(ast).code, arrayExprWithTrailingComma);
  });

  const arrayExprWithHoles = "[,,];";

  it("ArrayExpressionWithHoles", function () {
    const ast = parse(arrayExprWithHoles);
    const printer = new Printer({ tabWidth: 2 });

    const body = ast.program.body;
    const arrayExpr = body[0].expression;
    n.ArrayExpression.assert(arrayExpr);

    // This causes the array expression to be reprinted.
    const arrayExprOrig = arrayExpr.original;
    arrayExpr.original = null;

    assert.strictEqual(printer.print(ast).code, arrayExprWithHoles);

    arrayExpr.original = arrayExprOrig;

    assert.strictEqual(printer.print(ast).code, arrayExprWithHoles);
  });

  it("keeps the spacing between existing properties when appending one", function () {
    const source = [
      "set({",
      "  a: 1,",
      "  // items",
      "  items: [",
      "  ],",
      "  b: 2,",
      "",
      "  c: 3",
      "});",
    ].join(eol);
    const ast = parse(source);
    const obj = ast.program.body[0].expression.arguments[0];
    obj.properties.push(b.property("init", b.identifier("d"), b.literal(4)));
    assert.strictEqual(
      recast.print(ast).code,
      source.replace("c: 3", "c: 3," + eol + "  d: 4"),
    );
  });

  it("keeps blank lines after a property with a trailing line comment", function () {
    const ast = parse(
      ["set({", "  a: 1, // note", "", "", "  b: 2", "});"].join(eol),
    );
    const obj = ast.program.body[0].expression.arguments[0];
    obj.properties.push(b.property("init", b.identifier("c"), b.literal(3)));
    assert.ok(
      recast.print(ast).code.includes(["a: 1,", "", "", "  b: 2,"].join(eol)),
    );
  });

  it("still adds blank lines around multiline properties when pretty-printing", function () {
    const source = ["set({", "  a: 1,", "  b: {", "    x: 2", "  }", "});"];
    const ast = parse(source.join(eol));
    source.splice(2, 0, "");
    assert.strictEqual(
      recast.prettyPrint(ast, { tabWidth: 2 }).code,
      source.join(eol),
    );
  });

  it("adds no blank lines around multiline properties when options.blankLinesInObjects is false", function () {
    const options = { tabWidth: 2, blankLinesInObjects: false };
    const source = ["set({", "  a: 1,", "  b: {", "    x: 2", "  }", "});"];
    const ast = parse(source.join(eol));
    assert.strictEqual(recast.prettyPrint(ast, options).code, source.join(eol));

    const [obj] = ast.program.body[0].expression.arguments;
    const value = b.objectExpression([
      b.property("init", b.identifier("y"), b.literal(3)),
    ]);
    obj.properties.push(
      b.property("init", b.identifier("c"), value),
      b.property("init", b.identifier("d"), b.literal(4)),
    );
    source.splice(-2, 2, "  },", "  c: {", "    y: 3", "  },", "  d: 4", "});");
    assert.strictEqual(recast.print(ast, options).code, source.join(eol));
  });

  it("keeps existing blank lines when options.blankLinesInObjects is false", function () {
    const source = [
      "set({",
      "  a: 1,",
      "",
      "  b: {",
      "    x: 2",
      "  },",
      "  c: 3",
      "});",
    ].join(eol);
    const ast = parse(source);
    const [obj] = ast.program.body[0].expression.arguments;
    obj.properties.push(b.property("init", b.identifier("d"), b.literal(4)));
    assert.strictEqual(
      recast.print(ast, { tabWidth: 2, blankLinesInObjects: false }).code,
      source.replace("c: 3", "c: 3," + eol + "  d: 4"),
    );
  });

  it("does not reuse the space occupied by a removed property", function () {
    const ast = parse(
      ["set({", "  a: 1,", "  b: 2,", "  c: 3", "});"].join(eol),
    );
    ast.program.body[0].expression.arguments[0].properties.splice(1, 1);
    assert.strictEqual(
      recast.print(ast).code,
      ["set({", "  a: 1,", "  c: 3", "});"].join(eol),
    );
  });

  const objectExprWithTrailingComma = "({x: 1, y: 2,});";
  const objectExprWithoutTrailingComma =
    "({" + eol + "  x: 1," + eol + "  y: 2" + eol + "});";

  it("ArrayExpressionWithTrailingComma", function () {
    const ast = parse(objectExprWithTrailingComma);
    const printer = new Printer({ tabWidth: 2 });

    const body = ast.program.body;
    const objectExpr = body[0].expression;
    n.ObjectExpression.assert(objectExpr);

    // This causes the array expression to be reprinted.
    const objectExprOrig = objectExpr.original;
    objectExpr.original = null;

    assert.strictEqual(printer.print(ast).code, objectExprWithoutTrailingComma);

    objectExpr.original = objectExprOrig;

    assert.strictEqual(printer.print(ast).code, objectExprWithTrailingComma);
  });

  const switchCase = [
    "switch (test) {",
    "  default:",
    "  case a: break",
    "",
    "  case b:",
    "    break;",
    "}",
  ].join(eol);

  const switchCaseReprinted = [
    "if (test) {",
    "  switch (test) {",
    "  default:",
    "  case a: break",
    "  case b:",
    "    break;",
    "  }",
    "}",
  ].join(eol);

  const switchCaseGeneric = [
    "if (test) {",
    "  switch (test) {",
    "  default:",
    "  case a:",
    "    break;",
    "  case b:",
    "    break;",
    "  }",
    "}",
  ].join(eol);

  it("SwitchCase", function () {
    const ast = parse(switchCase);
    const printer = new Printer({ tabWidth: 2 });

    const body = ast.program.body;
    const switchStmt = body[0];
    n.SwitchStatement.assert(switchStmt);

    // This causes the switch statement to be reprinted.
    switchStmt.original = null;

    body[0] = b.ifStatement(
      b.identifier("test"),
      b.blockStatement([switchStmt]),
    );

    assert.strictEqual(printer.print(ast).code, switchCaseReprinted);

    assert.strictEqual(printer.printGenerically(ast).code, switchCaseGeneric);
  });

  const tryCatch = ["try {", "  a();", "} catch (e) {", "  b(e);", "}"].join(
    eol,
  );

  it("IndentTryCatch", function () {
    const ast = parse(tryCatch);
    const printer = new Printer({ tabWidth: 2 });
    const body = ast.program.body;
    const tryStmt = body[0];
    n.TryStatement.assert(tryStmt);

    // Force reprinting.
    assert.strictEqual(printer.printGenerically(ast).code, tryCatch);
  });

  const classBody = [
    "class A {",
    "  foo(x) { return x }",
    "  bar(y) { this.foo(y); }",
    "  baz(x, y) {",
    "    this.foo(x);",
    "    this.bar(y);",
    "  }",
    "}",
  ];

  const classBodyExpected = [
    "class A {",
    "  foo(x) { return x }",
    "  bar(y) { this.foo(y); }",
    "  baz(x, y) {",
    "    this.foo(x);",
    "    this.bar(y);",
    "  }",
    "  foo(x) { return x }",
    "}",
  ];

  it("MethodPrinting", function () {
    const code = classBody.join(eol);
    let ast;
    try {
      ast = parse(code);
    } catch (e) {
      // ES6 not supported, silently finish
      return;
    }
    const printer = new Printer({ tabWidth: 2 });
    const cb = ast.program.body[0].body;
    n.ClassBody.assert(cb);

    // Trigger reprinting of the class body.
    cb.body.push(cb.body[0]);

    assert.strictEqual(printer.print(ast).code, classBodyExpected.join(eol));
  });

  const multiLineParams = [
    "function f(/* first",
    "              xxx",
    "              param */ a,",
    "  // other params",
    "  b, c, // see?",
    "  d",
    ") {",
    "  return a + b + c + d;",
    "}",
  ];

  const multiLineParamsExpected = [
    "function f(",
    "  /* first",
    "     xxx",
    "     param */ a,",
    "  // other params",
    "  b,",
    "  // see?",
    "  c,",
    "  d",
    ") {",
    "  return a + b + c + d;",
    "}",
  ];

  it("MultiLineParams", function () {
    const code = multiLineParams.join(eol);
    const ast = parse(code);
    const printer = new Printer({ tabWidth: 2 });

    recast.visit(ast, {
      visitNode: function (path) {
        path.value.original = null;
        this.traverse(path);
      },
    });

    assert.strictEqual(
      printer.print(ast).code,
      multiLineParamsExpected.join(eol),
    );
  });

  it("SimpleVarPrinting", function () {
    const printer = new Printer({ tabWidth: 2 });
    const varDecl = b.variableDeclaration("var", [
      b.variableDeclarator(b.identifier("x"), null),
      b.variableDeclarator(b.identifier("y"), null),
      b.variableDeclarator(b.identifier("z"), null),
    ]);

    assert.strictEqual(
      printer.print(b.program([varDecl])).code,
      "var x, y, z;",
    );

    const z: any = varDecl.declarations.pop();
    varDecl.declarations.pop();
    varDecl.declarations.push(z);

    assert.strictEqual(printer.print(b.program([varDecl])).code, "var x, z;");
  });

  it("MultiLineVarPrinting", function () {
    const printer = new Printer({ tabWidth: 2 });
    const varDecl = b.variableDeclaration("var", [
      b.variableDeclarator(b.identifier("x"), null),
      b.variableDeclarator(
        b.identifier("y"),
        b.objectExpression([
          b.property("init", b.identifier("why"), b.literal("not")),
        ]),
      ),
      b.variableDeclarator(b.identifier("z"), null),
    ]);

    assert.strictEqual(
      printer.print(b.program([varDecl])).code,
      ["var x,", "    y = {", '      why: "not"', "    },", "    z;"].join(eol),
    );
  });

  it("ForLoopPrinting", function () {
    const printer = new Printer({ tabWidth: 2 });
    const loop = b.forStatement(
      b.variableDeclaration("var", [
        b.variableDeclarator(b.identifier("i"), b.literal(0)),
      ]),
      b.binaryExpression("<", b.identifier("i"), b.literal(3)),
      b.updateExpression("++", b.identifier("i"), /* prefix: */ false),
      b.expressionStatement(
        b.callExpression(b.identifier("log"), [b.identifier("i")]),
      ),
    );

    assert.strictEqual(
      printer.print(loop).code,
      "for (var i = 0; i < 3; i++)" + eol + "  log(i);",
    );
  });

  it("EmptyForLoopPrinting", function () {
    const printer = new Printer({ tabWidth: 2 });
    const loop = b.forStatement(
      b.variableDeclaration("var", [
        b.variableDeclarator(b.identifier("i"), b.literal(0)),
      ]),
      b.binaryExpression("<", b.identifier("i"), b.literal(3)),
      b.updateExpression("++", b.identifier("i"), /* prefix: */ false),
      b.emptyStatement(),
    );

    assert.strictEqual(
      printer.print(loop).code,
      "for (var i = 0; i < 3; i++)" + eol + "  ;",
    );
  });

  it("ForInLoopPrinting", function () {
    const printer = new Printer({ tabWidth: 2 });
    const loop = b.forInStatement(
      b.variableDeclaration("var", [
        b.variableDeclarator(b.identifier("key"), null),
      ]),
      b.identifier("obj"),
      b.expressionStatement(
        b.callExpression(b.identifier("log"), [b.identifier("key")]),
      ),
    );

    assert.strictEqual(
      printer.print(loop).code,
      "for (var key in obj)" + eol + "  log(key);",
    );
  });

  it("GuessTabWidth", function () {
    const code = ["function identity(x) {", "  return x;", "}"].join(eol);

    const guessedTwo = [
      "function identity(x) {",
      "  log(x);",
      "  return x;",
      "}",
    ].join(eol);

    const explicitFour = [
      "function identity(x) {",
      "    log(x);",
      "    return x;",
      "}",
    ].join(eol);

    const ast = parse(code);

    const funDecl = ast.program.body[0];
    n.FunctionDeclaration.assert(funDecl);

    const funBody = funDecl.body.body;

    funBody.unshift(
      b.expressionStatement(
        b.callExpression(b.identifier("log"), funDecl.params),
      ),
    );

    assert.strictEqual(new Printer().print(ast).code, guessedTwo);

    assert.strictEqual(
      new Printer({
        tabWidth: 4,
      }).print(ast).code,
      explicitFour,
    );
  });

  it("FunctionDefaultsAndRest", function () {
    const printer = new Printer();
    const funExpr = b.functionExpression(
      b.identifier("a"),
      [b.identifier("b"), b.identifier("c")],
      b.blockStatement([]),
      false,
      false,
    );

    funExpr.defaults = [null, b.literal(1)];
    funExpr.rest = b.identifier("d");

    assert.strictEqual(
      printer.print(funExpr).code,
      "function a(b, c = 1, ...d) {}",
    );

    const arrowFunExpr = b.arrowFunctionExpression(
      [b.identifier("b"), b.identifier("c")],
      b.blockStatement([]),
      false,
    );

    arrowFunExpr.defaults = [null, b.literal(1)];
    arrowFunExpr.rest = b.identifier("d");

    assert.strictEqual(
      printer.print(arrowFunExpr).code,
      "(b, c = 1, ...d) => {}",
    );
  });

  it("generically prints parsed code and generated code the same way", function () {
    const printer = new Printer();
    const ast = b.program([
      b.expressionStatement(b.literal(1)),
      b.expressionStatement(b.literal(2)),
    ]);

    assert.strictEqual(
      printer.printGenerically(parse("1; 2;")).code,
      printer.printGenerically(ast).code,
    );
  });

  it("ExportDeclaration semicolons", function () {
    const printer = new Printer();
    let code = "export var foo = 42;";
    let ast = parse(code);

    assert.strictEqual(printer.print(ast).code, code);
    assert.strictEqual(printer.printGenerically(ast).code, code);

    code = "export var foo = 42";
    ast = parse(code);

    assert.strictEqual(printer.print(ast).code, code);
    assert.strictEqual(printer.printGenerically(ast).code, code + ";");

    code = "export function foo() {}";
    ast = parse(code);

    assert.strictEqual(printer.print(ast).code, code);
    assert.strictEqual(printer.printGenerically(ast).code, code);

    code = 'export * from "./lib";';
    ast = parse(code);

    assert.strictEqual(printer.print(ast).code, code);
    assert.strictEqual(printer.printGenerically(ast).code, code);
  });

  it("empty ExportDeclaration", function () {
    const printer = new Printer();
    const code = "export {};";
    const ast = parse(code);

    assert.strictEqual(printer.print(ast).code, code);
    assert.strictEqual(printer.printGenerically(ast).code, code);
  });

  it("export namespace", function () {
    const printer = new Printer();

    assert.strictEqual(
      printer.print({
        type: "ExportNamedDeclaration",
        exportKind: "value",
        specifiers: [
          {
            type: "ExportNamespaceSpecifier",
            exported: {
              type: "Identifier",
              name: "Foobar",
            },
          },
        ],
        source: {
          type: "StringLiteral",
          value: "./foo",
        },
      }).code,
      `export * as Foobar from "./foo";`,
    );
  });

  it("export type namespace", function () {
    const printer = new Printer();

    assert.strictEqual(
      printer.print({
        type: "ExportNamedDeclaration",
        exportKind: "type",
        specifiers: [
          {
            type: "ExportNamespaceSpecifier",
            exported: {
              type: "Identifier",
              name: "Foobar",
            },
          },
        ],
        source: {
          type: "StringLiteral",
          value: "./foo",
        },
      }).code,
      `export type * as Foobar from "./foo";`,
    );
  });

  it("export default of IIFE", function () {
    const printer = new Printer();
    let ast = b.exportDefaultDeclaration(
      b.callExpression(
        b.functionExpression(null, [], b.blockStatement([])),
        [],
      ),
    );
    const code = printer.print(ast).code;
    ast = parse(code);

    assert.strictEqual(printer.print(ast).code, code);
    assert.strictEqual(printer.printGenerically(ast).code, code);
  });

  it("export default of an expression that starts with a function or class", function () {
    const fn = () => b.functionExpression(null, [], b.blockStatement([]));
    const cls = () => b.classExpression(null, b.classBody([]));
    const x = b.identifier("x");
    const quasi = b.templateLiteral(
      [b.templateElement({ cooked: "x", raw: "x" }, true)],
      [],
    );

    [
      [b.callExpression(fn(), []), "(function() {})()"],
      [
        b.callExpression(b.memberExpression(fn(), x), [b.thisExpression()]),
        "(function() {}).x(this)",
      ],
      [b.memberExpression(cls(), x), "(class {}).x"],
      [b.logicalExpression("||", fn(), x), "(function() {}) || x"],
      [b.conditionalExpression(cls(), x, x), "(class {}) ? x : x"],
      [b.taggedTemplateExpression(fn(), quasi), "(function() {})`x`"],
      [
        b.taggedTemplateExpression(b.memberExpression(cls(), x), quasi),
        "(class {}).x`x`",
      ],
      // These can't be mistaken for a declaration.
      [b.logicalExpression("||", x, fn()), "x || function() {}"],
      [b.callExpression(x, [cls()]), "x(class {})"],
      [b.arrowFunctionExpression([], fn()), "() => function() {}"],
      [b.memberExpression(b.objectExpression([]), x), "{}.x"],
    ].forEach(function ([declaration, expected]: any) {
      const ast = b.program([b.exportDefaultDeclaration(declaration)]);
      const { code } = recast.prettyPrint(ast);
      assert.strictEqual(code, "export default " + expected + ";");
      assert.strictEqual(
        parse(code, { parser: tsParser }).program.body[0].declaration.type,
        declaration.type,
      );
    });
  });

  it("export default of an optional chain that starts with a function or class", function () {
    // ESTree parsers wrap optional chains in a ChainExpression.
    const parser = require("../parsers/acorn");

    [
      "export default (function() {})?.x;",
      "export default (class {})?.x.y();",
      "export default (function() {})?.() || x;",
      "(function() {})?.x;",
      "({})?.x;",
    ].forEach(function (code) {
      const ast = parse(code, { parser });
      assert.strictEqual(recast.prettyPrint(ast).code, code);
      parse(code, { parser });
    });
  });

  it("export default of an unchanged function call", function () {
    [
      "export default (function () { a  +  b })();",
      "export default (function () { a  +  b }());",
      "export default (function () { a  +  b }).call(this);",
      "export default (class { a  () {} }).name;",
    ].forEach(function (code) {
      const ast = parse(code + eol + "foo;");
      ast.program.body[1].expression = b.identifier("bar");
      assert.strictEqual(recast.print(ast).code, code + eol + "bar;");
    });
  });

  const stmtListSpaces = [
    "",
    "var x = 1;",
    "",
    "",
    "// y summation",
    "var y = x + 1;",
    "var z = x + y;",
    "// after z",
    "",
    "console.log(x, y, z);",
    "",
    "",
  ].join(eol);

  const stmtListSpacesExpected = [
    "",
    "debugger;",
    "var x = 1;",
    "",
    "",
    "// y summation",
    "var y = x + 1;",
    "debugger;",
    "var z = x + y;",
    "// after z",
    "",
    "console.log(x, y, z);",
    "",
    "debugger;",
    "",
    "",
  ].join(eol);

  it("Statement list whitespace reuse", function () {
    const ast = parse(stmtListSpaces);
    const printer = new Printer({ tabWidth: 2 });
    const debugStmt = b.expressionStatement(b.identifier("debugger"));

    ast.program.body.splice(2, 0, debugStmt);
    ast.program.body.unshift(debugStmt);
    ast.program.body.push(debugStmt);

    assert.strictEqual(printer.print(ast).code, stmtListSpacesExpected);

    const funDecl = b.functionDeclaration(
      b.identifier("foo"),
      [],
      b.blockStatement(ast.program.body),
    );

    assert.strictEqual(
      printer.print(funDecl).code,
      linesModule
        .concat([
          "function foo() {" + eol,
          linesModule
            .fromString(stmtListSpacesExpected.replace(/^\s+|\s+$/g, ""))
            .indent(2),
          eol + "}",
        ])
        .toString(),
    );
  });

  it("should print static methods with the static keyword", function () {
    const printer = new Printer({ tabWidth: 4 });
    const ast = parse(["class A {", "  static foo() {}", "}"].join(eol));

    const classBody = ast.program.body[0].body;
    n.ClassBody.assert(classBody);

    const foo = classBody.body[0];
    n.MethodDefinition.assert(foo);

    classBody.body.push(foo);

    foo.key.name = "formerlyFoo";

    assert.strictEqual(
      printer.print(ast).code,
      [
        "class A {",
        "    static formerlyFoo() {}",
        "    static formerlyFoo() {}",
        "}",
      ].join(eol),
    );
  });

  it("should print string literals with the specified delimiter", function () {
    const ast = parse(
      [
        "var obj = {",
        "    \"foo's\": 'bar',",
        "    '\"bar\\'s\"': /regex/m",
        "};",
      ].join(eol),
    );

    const variableDeclaration = ast.program.body[0];
    n.VariableDeclaration.assert(variableDeclaration);

    const printer = new Printer({ quote: "single" });
    assert.strictEqual(
      printer.printGenerically(ast).code,
      [
        "var obj = {",
        "    'foo\\'s': 'bar',",
        "    '\"bar\\'s\"': /regex/m",
        "};",
      ].join(eol),
    );

    const printer2 = new Printer({ quote: "double" });
    assert.strictEqual(
      printer2.printGenerically(ast).code,
      [
        "var obj = {",
        '    "foo\'s": "bar",',
        '    "\\"bar\'s\\"": /regex/m',
        "};",
      ].join(eol),
    );

    const printer3 = new Printer({ quote: "auto" });
    assert.strictEqual(
      printer3.printGenerically(ast).code,
      [
        "var obj = {",
        '    "foo\'s": "bar",',
        "    '\"bar\\'s\"': /regex/m",
        "};",
      ].join(eol),
    );
  });

  it("pretty-prints U+2028 and U+2029 as Unicode escapes", function () {
    const ast = parse('"\\u2028";');
    const printer = new Printer();
    assert.strictEqual(printer.printGenerically(ast).code, '"\\u2028";');

    const ast2 = parse('"\\u2029";');
    const printer2 = new Printer();
    assert.strictEqual(printer2.printGenerically(ast2).code, '"\\u2029";');
  });

  it("should print block comments at head of class once", function () {
    // Given.
    const ast = parse(
      [
        "/**",
        " * This class was in an IIFE and returned an instance of itself.",
        " */",
        "function SimpleClass() {",
        "};",
      ].join(eol),
    );

    const classIdentifier = b.identifier("SimpleClass");
    const exportsExpression = b.memberExpression(
      b.identifier("module"),
      b.identifier("exports"),
      false,
    );
    const assignmentExpression = b.assignmentExpression(
      "=",
      exportsExpression,
      classIdentifier,
    );
    const exportStatement = b.expressionStatement(assignmentExpression);

    ast.program.body.push(exportStatement);

    // When.
    const printedClass = new Printer().print(ast).code;

    // Then.
    assert.strictEqual(
      printedClass,
      [
        "/**",
        " * This class was in an IIFE and returned an instance of itself.",
        " */",
        "function SimpleClass() {",
        "}",
        "module.exports = SimpleClass;",
      ].join(eol),
    );
  });

  it("should support computed properties", function () {
    let code = [
      "class A {",
      '  ["a"]() {}',
      '  [ID("b")]() {}',
      "  [0]() {}",
      "  [ID(1)]() {}",
      '  get ["a"]() {}',
      '  get [ID("b")]() {}',
      "  get [0]() {}",
      "  get [ID(1)]() {}",
      '  set ["a"](x) {}',
      '  set [ID("b")](x) {}',
      "  set [0](x) {}",
      "  set [ID(1)](x) {}",
      '  static ["a"]() {}',
      '  static [ID("b")]() {}',
      "  static [0]() {}",
      "  static [ID(1)]() {}",
      '  static get ["a"]() {}',
      '  static get [ID("b")]() {}',
      "  static get [0]() {}",
      "  static get [ID(1)]() {}",
      '  static set ["a"](x) {}',
      '  static set [ID("b")](x) {}',
      "  static set [0](x) {}",
      "  static set [ID(1)](x) {}",
      "}",
    ].join(eol);

    let ast = parse(code);

    const printer = new Printer({
      tabWidth: 2,
    });

    assert.strictEqual(printer.printGenerically(ast).code, code);

    code = [
      "var obj = {",
      '  ["a"]: 1,',
      '  [ID("b")]: 2,',
      "  [0]: 3,",
      "  [ID(1)]: 4,",
      '  ["a"]() {},',
      '  [ID("b")]() {},',
      "  [0]() {},",
      "  [ID(1)]() {},",
      '  get ["a"]() {},',
      '  get [ID("b")]() {},',
      "  get [0]() {},",
      "  get [ID(1)]() {},",
      '  set ["a"](x) {},',
      '  set [ID("b")](x) {},',
      "  set [0](x) {},",
      "  set [ID(1)](x) {}",
      "};",
    ].join(eol);

    ast = parse(code);

    assert.strictEqual(printer.printGenerically(ast).code, code);

    ast = parse(
      [
        "var o = {",
        "  // This foo will become a computed method name.",
        "  foo() { return bar }",
        "};",
      ].join(eol),
    );

    const objExpr = ast.program.body[0].declarations[0].init;
    n.ObjectExpression.assert(objExpr);

    assert.strictEqual(objExpr.properties[0].computed, false);
    objExpr.properties[0].computed = true;
    objExpr.properties[0].kind = "get";

    assert.strictEqual(
      recast.print(ast).code,
      [
        "var o = {",
        "  // This foo will become a computed method name.",
        "  get [foo]() { return bar }",
        "};",
      ].join(eol),
    );
  });

  it("prints trailing commas in object literals", function () {
    const code = ["({", "  foo: bar,", "  bar: foo,", "});"].join(eol);

    const ast = parse(code, {
      // Supports trailing commas whereas plain esprima does not.
      parser: require("esprima-fb"),
    });

    let printer = new Printer({
      tabWidth: 2,
      trailingComma: true,
    });

    let pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);

    // It should also work when using the `trailingComma` option as an object.
    printer = new Printer({
      tabWidth: 2,
      trailingComma: { objects: true },
    });

    pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
    assert.strictEqual(
      recast.prettyPrint(ast, {
        tabWidth: 2,
        trailingComma: { objects: true },
      }).code,
      code,
    );
  });

  it("prints trailing commas in function calls", function () {
    const code = ["call(", "  1,", "  2,", ");"].join(eol);

    const ast = parse(code, {
      // Supports trailing commas whereas plain esprima does not.
      parser: require("esprima-fb"),
    });

    let printer = new Printer({
      tabWidth: 2,
      wrapColumn: 1,
      trailingComma: true,
    });

    let pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);

    // It should also work when using the `trailingComma` option as an object.
    printer = new Printer({
      tabWidth: 2,
      wrapColumn: 1,
      trailingComma: { parameters: true },
    });

    pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
    assert.strictEqual(
      recast.prettyPrint(ast, {
        tabWidth: 2,
        wrapColumn: 1,
        trailingComma: { parameters: true },
      }).code,
      code,
    );
  });

  it("prints trailing commas in array expressions", function () {
    const code = ["[", "  1,", "  2,", "];"].join(eol);

    const ast = parse(code, {
      // Supports trailing commas whereas plain esprima does not.
      parser: require("esprima-fb"),
    });

    let printer = new Printer({
      tabWidth: 2,
      wrapColumn: 1,
      trailingComma: true,
    });

    let pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);

    // It should also work when using the `trailingComma` option as an object.
    printer = new Printer({
      tabWidth: 2,
      wrapColumn: 1,
      trailingComma: { arrays: true },
    });

    pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
    assert.strictEqual(
      recast.prettyPrint(ast, {
        tabWidth: 2,
        wrapColumn: 1,
        trailingComma: { arrays: true },
      }).code,
      code,
    );
  });

  it("prints no trailing comma after a rest element in array patterns", function () {
    const parser = require("../parsers/babel");

    [
      ["[", "  a,", "  ...b", "] = c;"],
      ["const [", "  a,", "  ...b", "] = c;"],
      ["const [", "  a,", "  ...[", "    b,", "    c,", "  ]", "] = d;"],
      ["function f(", "  [", "    a,", "    ...b", "  ],", ") {}"],
      // Spread elements can be followed by a comma.
      ["a = [", "  b,", "  ...c,", "];"],
    ].forEach((lines) => {
      const code = lines.join(eol);

      [true, { arrays: true, parameters: true }].forEach((trailingComma) => {
        const printer = new Printer({
          tabWidth: 2,
          wrapColumn: 1,
          trailingComma,
        });
        const ast = parse(code, { parser });
        assert.strictEqual(printer.printGenerically(ast).code, code);
        parse(code, { parser });
      });
    });
  });

  it("prints trailing commas in function definitions", function () {
    const code = ["function foo(", "  a,", "  b,", ") {}"].join(eol);

    const ast = parse(code, {
      // Supports trailing commas whereas plain esprima does not.
      parser: require("esprima-fb"),
    });

    let printer = new Printer({
      tabWidth: 2,
      wrapColumn: 1,
      trailingComma: true,
    });

    let pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);

    // It should also work when using the `trailingComma` option as an object.
    printer = new Printer({
      tabWidth: 2,
      wrapColumn: 1,
      trailingComma: { parameters: true },
    });

    pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
    assert.strictEqual(
      recast.prettyPrint(ast, {
        tabWidth: 2,
        wrapColumn: 1,
        trailingComma: { parameters: true },
      }).code,
      code,
    );
  });

  it("shouldn't print a trailing comma for a RestElement", function () {
    const code = ["function foo(", "  a,", "  b,", "  ...rest", ") {}"].join(
      eol,
    );

    const ast = parse(code, {
      // The flow parser and Babylon recognize `...rest` as a `RestElement`
      parser: require("@babel/parser"),
    });

    const printer = new Printer({
      tabWidth: 2,
      wrapColumn: 1,
      trailingComma: true,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("shouldn't print a trailing comma for a RestElement in destructuring", function () {
    const code = [
      "const {",
      "  foo,",
      "  bar,",
      "  ...rest",
      "} = input;",
    ].join(eol);

    const ast = parse(code, {
      parser: require("@babel/parser"),
    });

    const printer = new Printer({
      tabWidth: 2,
      trailingComma: true,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("should support AssignmentPattern and RestElement", function () {
    const code = [
      "function foo(a, [b, c] = d(a), ...[e, f, ...rest]) {",
      "  return [a, b, c, e, f, rest];",
      "}",
    ].join(eol);

    const ast = parse(code, {
      // Supports rest parameter destructuring whereas plain esprima
      // does not.
      parser: require("esprima-fb"),
    });

    const printer = new Printer({
      tabWidth: 2,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("adds parenthesis around spread patterns", function () {
    const code = "(...rest) => rest;";

    let ast = b.program([
      b.expressionStatement(
        b.arrowFunctionExpression(
          [b.spreadElementPattern(b.identifier("rest"))],
          b.identifier("rest"),
          false,
        ),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
    });

    let pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);

    // Print RestElement the same way
    ast = b.program([
      b.expressionStatement(
        b.arrowFunctionExpression(
          [b.restElement(b.identifier("rest"))],
          b.identifier("rest"),
          false,
        ),
      ),
    ]);

    pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);

    // Do the same for the `rest` field.
    const arrowFunction = b.arrowFunctionExpression(
      [],
      b.identifier("rest"),
      false,
    );
    arrowFunction.rest = b.identifier("rest");
    ast = b.program([b.expressionStatement(arrowFunction)]);

    pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("adds parenthesis around single arrow function arg when options.arrowParensAlways is true", function () {
    const code = "(a) => {};";

    const fn = b.arrowFunctionExpression(
      [b.identifier("a")],
      b.blockStatement([]),
      false,
    );

    const ast = b.program([b.expressionStatement(fn)]);

    const printer = new Printer({
      arrowParensAlways: true,
    });
    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("adds parentheses around a single arrow function arg when the syntax needs them", function () {
    const parser = require("../parsers/typescript");
    const printer = new Printer();

    ["(a?) => a;", "<T>(a) => a;", "async <T>(a) => a;"].forEach((code) => {
      const ast = parse(code, { parser });
      assert.strictEqual(printer.printGenerically(ast).code, code);
    });
  });

  it("adds parenthesis around arrow function when binding", function () {
    const code = "var a = (x => y).bind(z);";

    const fn = b.arrowFunctionExpression(
      [b.identifier("x")],
      b.identifier("y"),
    );

    const declaration = b.variableDeclaration("var", [
      b.variableDeclarator(
        b.identifier("a"),
        b.callExpression(b.memberExpression(fn, b.identifier("bind"), false), [
          b.identifier("z"),
        ]),
      ),
    ]);

    const ast = b.program([declaration]);

    const printer = new Printer();
    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("adds parenthesis around async arrow functions with args", function () {
    let code = "async () => {};";

    const fn = b.arrowFunctionExpression([], b.blockStatement([]), false);
    fn.async = true;

    const ast = b.program([b.expressionStatement(fn)]);

    const printer = new Printer({
      tabWidth: 2,
    });

    let pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);

    // No parenthesis for single params if they are identifiers
    code = "async foo => {};";
    fn.params = [b.identifier("foo")];

    pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);

    // Add parenthesis for destructuring
    code = "async ([a, b]) => {};";
    fn.params = [b.arrayPattern([b.identifier("a"), b.identifier("b")])];

    pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("adds parenthesis around arrow functions with single arg and a type", function () {
    const code = "(a: b) => {};";

    const arg = b.identifier("a");
    arg.typeAnnotation = b.typeAnnotation(
      b.genericTypeAnnotation(b.identifier("b"), null),
    );

    const fn = b.arrowFunctionExpression([arg], b.blockStatement([]), false);

    const ast = b.program([b.expressionStatement(fn)]);

    const printer = new Printer();
    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("adds parenthesis around arrow functions with single arg and a return type", function () {
    const code = "(a): void => {};";

    const arg = b.identifier("a");

    const fn = b.arrowFunctionExpression([arg], b.blockStatement([]), false);

    fn.returnType = b.typeAnnotation(b.voidTypeAnnotation());

    const ast = b.program([b.expressionStatement(fn)]);

    const printer = new Printer();
    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("adds parenthesis around arrow function body when returning object literal with typescript typecast", function () {
    const code = "() => ({} as object);";

    const fn = b.arrowFunctionExpression(
      [],
      b.tsAsExpression(b.objectExpression([]), b.tsObjectKeyword()),
      false,
    );

    const ast = b.program([b.expressionStatement(fn)]);

    const printer = new Printer();
    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("adds parenthesis around nullish expression, when nullish expression is BinaryExpression's child", function () {
    const code = "let a = (c?.b ?? 1) + 1;";

    const b = recast.types.builders;

    const ast = b.variableDeclaration("let", [
      b.variableDeclarator(
        b.identifier("a"),
        b.binaryExpression(
          "+",
          b.logicalExpression(
            "??",
            b.optionalMemberExpression(b.identifier("c"), b.identifier("b")),
            b.numericLiteral(1),
          ),
          b.numericLiteral(1),
        ),
      ),
    ]);

    const printer = new Printer();
    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("adds parentheses when `??` is combined with `||` or `&&`", function () {
    const cases: [string, any][] = [
      [
        "(a || b) ?? c;",
        b.logicalExpression(
          "??",
          b.logicalExpression("||", b.identifier("a"), b.identifier("b")),
          b.identifier("c"),
        ),
      ],
      [
        "a ?? (b || c);",
        b.logicalExpression(
          "??",
          b.identifier("a"),
          b.logicalExpression("||", b.identifier("b"), b.identifier("c")),
        ),
      ],
      [
        "(a && b) ?? c;",
        b.logicalExpression(
          "??",
          b.logicalExpression("&&", b.identifier("a"), b.identifier("b")),
          b.identifier("c"),
        ),
      ],
      [
        "a ?? (b && c);",
        b.logicalExpression(
          "??",
          b.identifier("a"),
          b.logicalExpression("&&", b.identifier("b"), b.identifier("c")),
        ),
      ],
      [
        "(a ?? b) || c;",
        b.logicalExpression(
          "||",
          b.logicalExpression("??", b.identifier("a"), b.identifier("b")),
          b.identifier("c"),
        ),
      ],
    ];

    cases.forEach(function ([code, expression]) {
      const ast = b.program([b.expressionStatement(expression)]);
      const printer = new Printer();
      assert.strictEqual(printer.printGenerically(ast).code, code);
    });
  });

  it("leaves `??` unparenthesized when it is not combined with `||` or `&&`", function () {
    const cases: [string, any][] = [
      [
        "a ?? b ?? c;",
        b.logicalExpression(
          "??",
          b.logicalExpression("??", b.identifier("a"), b.identifier("b")),
          b.identifier("c"),
        ),
      ],
      [
        "a + b ?? c;",
        b.logicalExpression(
          "??",
          b.binaryExpression("+", b.identifier("a"), b.identifier("b")),
          b.identifier("c"),
        ),
      ],
      [
        "a ?? b + c;",
        b.logicalExpression(
          "??",
          b.identifier("a"),
          b.binaryExpression("+", b.identifier("b"), b.identifier("c")),
        ),
      ],
    ];

    cases.forEach(function ([code, expression]) {
      const ast = b.program([b.expressionStatement(expression)]);
      const printer = new Printer();
      assert.strictEqual(printer.printGenerically(ast).code, code);
    });
  });

  it("prints class property initializers with type annotations correctly", function () {
    const code = ["class A {", "  foo = (a: b): void => {};", "}"].join(eol);

    const arg = b.identifier("a");
    arg.typeAnnotation = b.typeAnnotation(
      b.genericTypeAnnotation(b.identifier("b"), null),
    );

    const fn = b.arrowFunctionExpression([arg], b.blockStatement([]), false);
    fn.returnType = b.typeAnnotation(b.voidTypeAnnotation());

    const ast = b.program([
      b.classDeclaration(
        b.identifier("A"),
        b.classBody([b.classProperty(b.identifier("foo"), fn, null, false)]),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints ClassProperty correctly", function () {
    const code = ["class A {", "  foo: Type = Bar;", "}"].join(eol);

    const ast = b.program([
      b.classDeclaration(
        b.identifier("A"),
        b.classBody([
          b.classProperty(
            b.identifier("foo"),
            b.identifier("Bar"),
            b.typeAnnotation(
              b.genericTypeAnnotation(b.identifier("Type"), null),
            ),
          ),
        ]),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints 'definite' ClassProperty correctly", function () {
    const code = ["class A {", "  foo!: string;", "}"].join(eol);

    const ast = b.program([
      b.classDeclaration(
        b.identifier("A"),
        b.classBody([
          Object.assign(
            b.classProperty(
              b.identifier("foo"),
              null,
              b.typeAnnotation(b.stringTypeAnnotation()),
            ),
            { definite: true },
          ),
        ]),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints static ClassProperty correctly", function () {
    const code = ["class A {", "  static foo = Bar;", "}"].join(eol);

    const ast = b.program([
      b.classDeclaration(
        b.identifier("A"),
        b.classBody([
          b.classProperty(b.identifier("foo"), b.identifier("Bar"), null, true),
        ]),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints ClassAccessorProperty correctly", function () {
    const code = ["class A {", "  accessor foo: Type = Bar;", "}"].join(eol);

    const ast = b.program([
      b.classDeclaration(
        b.identifier("A"),
        b.classBody([
          b.classAccessorProperty.from({
            key: b.identifier("foo"),
            value: b.identifier("Bar"),
            typeAnnotation: b.tsTypeAnnotation(
              b.tsTypeReference(b.identifier("Type")),
            ),
          }),
        ]),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints 'definite' ClassAccessorProperty correctly", function () {
    const code = ["class A {", "  accessor foo!: string;", "}"].join(eol);

    const ast = b.program([
      b.classDeclaration(
        b.identifier("A"),
        b.classBody([
          b.classAccessorProperty.from({
            key: b.identifier("foo"),
            typeAnnotation: b.tsTypeAnnotation(b.tsStringKeyword()),
            definite: true,
          }),
        ]),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints static ClassAccessorProperty correctly", function () {
    const code = ["class A {", "  static accessor foo = Bar;", "}"].join(eol);

    const ast = b.program([
      b.classDeclaration(
        b.identifier("A"),
        b.classBody([
          b.classAccessorProperty.from({
            key: b.identifier("foo"),
            value: b.identifier("Bar"),
            static: true,
          }),
        ]),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints abstract ClassAccessorProperty correctly", function () {
    const code = ["class A {", "  abstract accessor foo = Bar;", "}"].join(eol);

    const ast = b.program([
      b.classDeclaration(
        b.identifier("A"),
        b.classBody([
          b.classAccessorProperty.from({
            key: b.identifier("foo"),
            value: b.identifier("Bar"),
            abstract: true,
          }),
        ]),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints override ClassAccessorProperty correctly", function () {
    const code = ["class A {", "  override accessor foo = Bar;", "}"].join(eol);

    const ast = b.program([
      b.classDeclaration(
        b.identifier("A"),
        b.classBody([
          b.classAccessorProperty.from({
            key: b.identifier("foo"),
            value: b.identifier("Bar"),
            override: true,
          }),
        ]),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints template expressions correctly", function () {
    let code = ["graphql`query`;"].join(eol);

    let ast = b.program([
      b.taggedTemplateStatement(
        b.identifier("graphql"),
        b.templateLiteral(
          [b.templateElement({ cooked: "query", raw: "query" }, false)],
          [],
        ),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
    });

    let pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);

    code = ["graphql`query${foo.getQuery()}field${bar}`;"].join(eol);

    ast = b.program([
      b.taggedTemplateStatement(
        b.identifier("graphql"),
        b.templateLiteral(
          [
            b.templateElement({ cooked: "query", raw: "query" }, false),
            b.templateElement({ cooked: "field", raw: "field" }, false),
            b.templateElement({ cooked: "", raw: "" }, true),
          ],
          [
            b.callExpression(
              b.memberExpression(
                b.identifier("foo"),
                b.identifier("getQuery"),
                false,
              ),
              [],
            ),
            b.identifier("bar"),
          ],
        ),
      ),
    ]);

    pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);

    code = [
      "graphql`",
      "  query {",
      "    ${foo.getQuery()},",
      "    field,",
      "    ${bar},",
      "  }",
      "`;",
    ].join(eol);

    ast = parse(code);
    pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("preserves newlines at the beginning/end of files", function () {
    const code = ["", "f();", ""].join(eol);

    const lines = fromString(code);
    const ast = parse(code, {
      esprima: {
        parse: function (source: string, options?: any) {
          const program = require("esprima").parse(source, options);
          n.Program.assert(program);
          // Expand ast.program.loc to include any
          // leading/trailing whitespace, to simulate the
          // behavior of some parsers, e.g. babel-core.
          lines.skipSpaces(program.loc.start, true, true);
          lines.skipSpaces(program.loc.end, false, true);
          return program;
        },
      },
    });

    ast.program.body.unshift(b.debuggerStatement());

    const printer = new Printer({
      tabWidth: 2,
    });

    assert.strictEqual(
      printer.print(ast).code,
      ["", "debugger;", "f();", ""].join(eol),
    );
  });

  it("respects options.lineTerminator", function () {
    const lines = ["var first = 1;", "var second = 2;"];
    const code = lines.join("\n");
    const ast = parse(code);

    assert.strictEqual(
      new Printer({
        lineTerminator: "\r\n",
      }).print(ast).code,
      lines.join("\r\n"),
    );
  });

  describe("without options.lineTerminator", function () {
    const printer = new Printer({ tabWidth: 2 });
    const lines = ["function f(x) {", "  return `a", "b`;", "}", "", "f(1);"];
    const newLines = ["function g() {", "  return;", "}"];
    const newFunction = () =>
      b.functionDeclaration(
        b.identifier("g"),
        [],
        b.blockStatement([b.returnStatement(null)]),
      );

    [
      { name: "LF", terminator: "\n" },
      { name: "CRLF", terminator: "\r\n" },
      { name: "CR", terminator: "\r" },
    ].forEach(({ name, terminator }) => {
      it(`keeps ${name} line terminators of the source`, function () {
        const source = lines.join(terminator);
        const ast = parse(source);
        assert.strictEqual(printer.printGenerically(ast).code, source);
        assert.strictEqual(printer.print(ast).code, source);
        assert.strictEqual(new Printer().print(ast).code, source);

        const expected = [...lines, "", ...newLines].join(terminator);
        ast.program.body.push(newFunction());
        assert.strictEqual(printer.print(ast).code, expected);
        assert.strictEqual(printer.printGenerically(ast).code, expected);

        // The root node may be new, too.
        const program = b.program(ast.program.body);
        assert.strictEqual(printer.print(program).code, expected);
        assert.strictEqual(printer.printGenerically(program).code, expected);
      });
    });

    it("uses the most common line terminator of the source", function () {
      assert.strictEqual(
        printer.print(parse("a;\r\nb;\nc;\nd;")).code,
        "a;\nb;\nc;\nd;",
      );
      assert.strictEqual(
        printer.print(parse("a;\r\nb;\r\nc;\nd;")).code,
        "a;\r\nb;\r\nc;\r\nd;",
      );
    });

    it("keeps template literals if the source uses U+2028 or U+2029", function () {
      ["\u2028", "\u2029"].forEach((terminator) => {
        const ast = parse(["`a\nb`;", "", "c;"].join(terminator));
        const expected = "`a\nb`;\n\nc;";
        assert.strictEqual(printer.print(ast).code, expected);
        assert.strictEqual(printer.printGenerically(ast).code, expected);
      });
    });

    it("keeps U+2028 and U+2029 in string and template literals", function () {
      // Esprima does not accept them in string literals.
      ["acorn", "babel", "flow", "typescript"].forEach((name) => {
        const parser = require(`../parsers/${name}`);
        const directive = '"a\u2028  b";';
        const call = (args: string) =>
          `f("a\u2028  b\u2029c", \`a\u2028  b\u2029c\`${args});`;
        const source = `${directive}\n${call(", 1")}`;

        const ast = parse(source, { parser });
        assert.strictEqual(printer.print(ast).code, source, name);

        const { body, directives } = ast.program;
        const statement = body[body.length - 1];
        statement.expression.arguments.pop();
        const edited = `${directive}\n${call("")}`;
        assert.strictEqual(printer.print(ast).code, edited, name);

        ast.program.body = [
          b.ifStatement(b.identifier("c"), b.blockStatement([statement])),
        ];
        const wrapped = `if (c) {\n  ${call("")}\n}`;
        assert.strictEqual(
          printer.print(ast).code,
          directives ? `${directive}\n${wrapped}` : wrapped,
          name,
        );
      });
    });

    it("keeps escaped U+2028 and U+2029 and the locations after them", function () {
      ["acorn", "babel", "esprima", "flow", "typescript"].forEach((name) => {
        const parser = require(`../parsers/${name}`);
        ["\u2028", "\u2029"].forEach((separator) => {
          const raw = `a\\${separator}\tb`;
          [`"${raw}"`, `\`${raw}\``].forEach((literal) => {
            const source = `x = ${literal};\nfoo(1);`;
            const ast = parse(source, { parser, tabWidth: 4 });
            const [first, second] = ast.program.body;

            const { type, value, extra, quasis, ...rest } =
              first.expression.right;
            if (type === "TemplateLiteral") {
              assert.strictEqual(quasis[0].value.raw, raw, name);
              assert.strictEqual(quasis[0].value.cooked, "a\tb", name);
            } else {
              assert.strictEqual(extra?.raw ?? rest.raw, literal, name);
              assert.strictEqual(value, "a\tb", name);
            }

            second.expression.arguments.push(b.identifier("z"));
            assert.strictEqual(
              new Printer().print(ast).code,
              `x = ${literal};\nfoo(1, z);`,
              name,
            );
          });
        });
      });
    });

    it("keeps tabs in the value of a multi-line string literal", function () {
      ["acorn", "babel", "flow", "typescript"].forEach((name) => {
        const parser = require(`../parsers/${name}`);
        [
          ["'a\u2028\tb\u2029 \t\\'c'", "a\u2028\tb\u2029 \t'c"],
          ["'\\x41\\u{1F600}\\\n\t\\\\b'", "A\u{1F600}\t\\b"],
        ].forEach(([raw, value]) => {
          const source = `f(${raw});`;
          const ast = parse(source, { parser, tabWidth: 4 });
          const literal = ast.program.body[0].expression.arguments[0];
          assert.strictEqual(literal.value, value, name);
          assert.strictEqual(literal.extra?.raw ?? literal.raw, raw, name);
          assert.strictEqual(new Printer().print(ast).code, source, name);
        });
      });
    });

    it("keeps U+2028 in directives that are printed again", function () {
      const parser = require("../parsers/babel");
      const source = 'function f() {\n  "a\u2028  b";\n}';
      const ast = parse(source, { parser });
      const printed = new Printer({ tabWidth: 2 }).printGenerically(ast).code;
      assert.strictEqual(printed, source);

      const withTab = '"a\u2028\tb";';
      const { value } = parse(withTab, { parser }).program.directives[0];
      assert.strictEqual(value.value, "a\u2028\tb");
      assert.strictEqual(value.extra.raw, '"a\u2028\tb"');
    });

    it("prefers the source of the root node", function () {
      const moved = parse("c(\r\n  1,\r\n  2\r\n);").program.body[0];

      const ast = parse("a;\nb;");
      ast.program.body[1] = moved;
      assert.strictEqual(printer.print(ast).code, "a;\nc(\n  1,\n  2\n);");

      const oneLine = parse("a;");
      oneLine.program.body[0] = moved;
      assert.strictEqual(
        printer.print(oneLine).code,
        ["c(", "  1,", "  2", ");"].join(eol),
      );
    });

    it("prefers the source of the directives in a new program", function () {
      const parser = require("../parsers/babel");
      const { directives } = parse('"use strict";\r\na;', { parser }).program;
      const { body } = parse("b;\nc;", { parser }).program;
      // The directives are printed first, but may come after the body here.
      const program = b.program.from({ body, directives });
      const expected = '"use strict";\r\nb;\r\nc;';
      assert.strictEqual(printer.print(program).code, expected);
      assert.strictEqual(printer.printGenerically(program).code, expected);
    });

    it("uses the source of a comment if no node has one", function () {
      ["\n", "\r\n"].forEach((terminator) => {
        const comment = ["/*", " * a", " */", ""].join(terminator);
        const { comments } = parse(comment + "a;").program.body[0];

        const program = b.program([]);
        program.comments = comments;
        assert.strictEqual(printer.print(program).code, comment);
        assert.strictEqual(printer.printGenerically(program).code, comment);

        const statement = b.expressionStatement(b.identifier("b"));
        statement.comments = comments;
        const expected = comment + "b;";
        assert.strictEqual(printer.print(statement).code, expected);
        assert.strictEqual(printer.printGenerically(statement).code, expected);
      });
    });

    it("prefers options.lineTerminator, even if it is empty", function () {
      const ast = parse("a;\nb;");
      ["\r\n", ""].forEach((lineTerminator) => {
        const printer = new Printer({ lineTerminator });
        const expected = ["a;", "b;"].join(lineTerminator);
        assert.strictEqual(printer.print(ast).code, expected);
        assert.strictEqual(printer.printGenerically(ast).code, expected);
      });
    });

    it("uses os.EOL if there is no source", function () {
      assert.strictEqual(printer.print(newFunction()).code, newLines.join(eol));
    });
  });

  // See issue #185.
  describe("without options.useTabs", function () {
    const source = [
      "function f(x) {",
      "\tif (x) {",
      "\t\treturn `",
      "\t\t\ta`;",
      "\t}",
      "}",
    ];
    const newStatement = () =>
      b.ifStatement(
        b.identifier("y"),
        b.blockStatement([b.expressionStatement(b.identifier("z"))]),
      );
    const newLines = ["if (y) {", "\tz;", "}"];
    const edited = [
      source[0],
      ...newLines.map((line) => "\t" + line),
      "",
      ...source.slice(1),
    ].join(eol);
    const edit = (ast: any) =>
      ast.program.body[0].body.body.unshift(newStatement());

    ["acorn", "babel", "esprima", "flow", "typescript"].forEach((name) => {
      const parser = require(`../parsers/${name}`);

      it(`uses tabs if the source does, with ${name}`, function () {
        const ast = parse(source.join(eol), { parser });
        edit(ast);
        assert.strictEqual(recast.print(ast).code, edited);
      });
    });

    it("keeps the tabs whatever the tabWidth is", function () {
      [undefined, 2, 4, 8].forEach((parseWidth) => {
        [undefined, 2, 4, 8].forEach((printWidth) => {
          [undefined, true].forEach((useTabs) => {
            const options = { tabWidth: printWidth ?? 4, useTabs };
            if (!printWidth) delete (options as any).tabWidth;
            const ast = parse(source.join(eol), { tabWidth: parseWidth ?? 4 });
            const message = `${parseWidth} ${JSON.stringify(options)}`;
            assert.strictEqual(
              recast.print(ast, options).code,
              source.join(eol),
              message,
            );
            edit(ast);
            assert.strictEqual(
              recast.print(ast, options).code,
              edited,
              message,
            );
          });
        });
      });
    });

    it("does not guess the tabWidth from comments", function () {
      const comment = ["/**", " * a", " * b", " */"];
      const code = [
        ...comment,
        "a;",
        ...comment,
        "function f() {",
        "\tb;",
        "}",
      ];
      const ast = parse(code.join(eol));
      ast.program.body[1].body.body.push(newStatement());
      const expected = [
        ...code.slice(0, -1),
        "",
        ...newLines.map((line) => "\t" + line),
        "}",
      ].join(eol);
      assert.strictEqual(recast.print(ast).code, expected);
      assert.strictEqual(recast.print(ast, { useTabs: true }).code, expected);
    });

    it("does not guess the tabs from comments", function () {
      const code = ["/*", "\ta", "\tb", "*/", "function f() {", "  c;", "}"];
      const ast = parse(code.join(eol));
      ast.program.body[0].body.body.push(newStatement());
      assert.strictEqual(
        recast.print(ast).code,
        [...code.slice(0, -1), "", "  if (y) {", "    z;", "  }", "}"].join(
          eol,
        ),
      );
    });

    it("uses spaces if most of the source does", function () {
      const code = [
        "function f() {",
        "  a(`",
        "\tb",
        "\tc",
        "\td`);",
        "  g();",
        "}",
      ];
      const ast = parse(code.join(eol));
      ast.program.body[0].body.body.push(newStatement());
      assert.strictEqual(
        recast.print(ast).code,
        [...code.slice(0, -1), "", "  if (y) {", "    z;", "  }", "}"].join(
          eol,
        ),
      );
    });

    it("prefers options.useTabs", function () {
      const ast = parse(source.join(eol));
      ast.program.body.push(newStatement());
      const print = (useTabs?: boolean) =>
        new Printer({ useTabs }).print(ast).code;
      const expected = [...source, "", ...newLines].join(eol);
      assert.strictEqual(print(), expected);
      assert.strictEqual(print(true), expected);
      assert.strictEqual(print(false), expected.replace("\tz;", "    z;"));
    });

    it("uses the source of a statement in a new program", function () {
      const { body } = parse(source.join(eol)).program;
      const program = b.program([
        b.blockStatement([b.blockStatement(body), newStatement()]),
      ]);
      const printer = new Printer({ tabWidth: 2 });
      const code = printer.print(program).code;
      assert.ok(!/^\t* /m.test(code), code);

      // The next tree that is printed may have another source, or none.
      assert.strictEqual(
        printer.print(newStatement()).code,
        ["if (y) {", "  z;", "}"].join(eol),
      );
    });

    it("uses the source of a statement that comes after new code", function () {
      [undefined, 2, 8].forEach((parseWidth) => {
        [undefined, 2, 8].forEach((tabWidth) => {
          const { body } = parse(source.join(eol), {
            tabWidth: parseWidth ?? 4,
          }).program;
          const program = b.program([newStatement(), ...body]);
          assert.strictEqual(
            new Printer(tabWidth ? { tabWidth } : {}).print(program).code,
            [...newLines, "", ...source].join(eol),
            `${parseWidth} ${tabWidth}`,
          );
        });
      });
    });

    it("keeps the tabs of sources with different tabWidths", function () {
      const inner = ["\t{", "\t\tc;", "\t}"];
      const outer = ["{", "\ta(x,", "\t  y);", ...inner, "}"];
      const print = (ast: any) =>
        recast.print(ast, { sourceMapName: "all.js" }).code;

      [
        [2, 4],
        [4, 2],
        [3, 8],
      ].forEach((tabWidths) => {
        const [first, second] = tabWidths.map(
          (tabWidth) =>
            parse(outer.join(eol), {
              tabWidth,
              sourceFileName: `${tabWidth}.js`,
            }).program.body[0],
        );
        const program = b.program([first, second]);
        const message = String(tabWidths);
        assert.strictEqual(
          print(program),
          [...outer, ...outer].join(eol),
          message,
        );

        // Edit the inner block of the second source, and move it to that of
        // the first one.
        second.body[1].body.push(newStatement());
        first.body[1].body.push(second.body.pop());
        assert.strictEqual(
          print(program),
          [
            ...["{", "\ta(x,", "\t  y);", "\t{", "\t\tc;"],
            ...["\t\t{", "\t\t\tc;", ""],
            ...newLines.map((line) => "\t\t\t" + line),
            ...["\t\t}", "\t}", "}", "{", "\ta(x,", "\t  y);", "}"],
          ].join(eol),
          message,
        );
      });
    });

    it("keeps the relative indentation of a moved block with mixed whitespace", function () {
      const target = ["{", "\ta;", "}"];
      for (const [tabWidth, margin, indent] of [
        [2, "  \t", "\t\t"],
        [3, "    ", "    \t"],
      ] as const) {
        const first = parse(target.join(eol), { tabWidth }).program.body[0];
        const source = [
          "{",
          `${margin}{`,
          `${indent}c;`,
          "",
          `${margin}}`,
          "}",
        ];
        const second = parse(source.join(eol), { tabWidth: 4 }).program.body[0];

        assert.strictEqual(
          recast.print(b.program([first, second.body[0]])).code,
          [...target, "{", "\tc;", "", "}"].join(eol),
        );
      }
    });

    it("prints standalone parsed comments", function () {
      for (const [indent, tabWidth] of [
        ["\t", 2],
        ["    ", undefined],
      ] as const) {
        const source = ["{", "\t/*", "\t\tcomment", "\t*/", "\ta;", "}"]
          .join(eol)
          .replace(/\t/g, indent);
        const ast = parse(source, { tabWidth: 4 });
        const { comments } = ast.program.body[0].body[0];
        assert.strictEqual(
          recast.print(comments[0], { tabWidth }).code,
          ["/*", `${indent}comment`, "*/"].join(eol),
        );
      }
    });

    it("uses the source tab width of a moved comment", function () {
      const source = ["{", "\t/*", "\t\tcomment", "\t*/", "\ta;", "}"];
      const ast = parse(source.join(eol), { tabWidth: 4 });
      const { comments } = ast.program.body[0].body[0];
      const target = parse(["{", "\tb;", "}"].join(eol), { tabWidth: 2 });
      target.program.body[0].body[0].comments = comments;
      assert.strictEqual(
        recast.print(target).code,
        [...source.slice(0, -2), "\tb;", "}"].join(eol),
      );
    });

    it("never changes the text of literals", function () {
      const code = [
        "\tf(`",
        "    a",
        "\tb",
        "  \tc`, 'd\\",
        "    e\\",
        "\tf');",
      ];
      const text = code.slice(1);
      [
        [...code, "\tg();", "\th();"],
        [code[0].replace("\t", "  "), ...text, "  g();", "  h();"],
      ].forEach((lines) => {
        const ast = parse(lines.join(eol));
        [
          { reuseWhitespace: false },
          { reuseWhitespace: false, useTabs: true },
          { reuseWhitespace: false, useTabs: false, tabWidth: 2 },
          { tabWidth: 2 },
          { tabWidth: 8, useTabs: true },
        ].forEach((options) => {
          const printed = recast.print(ast, options).code;
          assert.ok(
            printed.includes(text.join(eol)),
            JSON.stringify([options, printed]),
          );
        });
      });
    });

    it("indents the code in a new template literal", function () {
      const template = () =>
        b.expressionStatement(
          b.templateLiteral(
            [
              b.templateElement({ raw: "\n    a", cooked: "\n    a" }, false),
              b.templateElement({ raw: "", cooked: "" }, true),
            ],
            [b.arrowFunctionExpression([], b.blockStatement([newStatement()]))],
          ),
        );
      const lines = [
        "`",
        "    a${() => {",
        "    if (y) {",
        "        z;",
        "    }",
        "}}`;",
      ];
      const expected = lines.join(eol);
      const program = b.program([template()]);
      const printer = new Printer();
      assert.strictEqual(printer.print(program).code, expected);
      assert.strictEqual(printer.printGenerically(program).code, expected);
      assert.strictEqual(
        printer.printGenerically(parse(expected)).code,
        expected,
      );

      const ast = parse(["{", "\ta;", "}"].join(eol));
      ast.program.body.push(template());
      assert.strictEqual(
        printer.print(ast).code,
        [
          ...["{", "\ta;", "}", "", "`", "    a${() => {"],
          ...["\tif (y) {", "\t\tz;", "\t}", "}}`;"],
        ].join(eol),
      );
    });

    it("does not change prettyPrint", function () {
      const ast = parse(["{", "\ta;", "}"].join(eol));
      const printer = new Printer();
      printer.print(ast);
      assert.strictEqual(
        printer.printGenerically(ast).code,
        ["{", "    a;", "}"].join(eol),
      );
    });
  });

  it("preserves indentation in unmodified template expressions", function () {
    const printer = new Printer({
      tabWidth: 2,
    });

    const code = [
      "var x = {",
      "  y: () => Relay.QL`",
      "    query {",
      "      ${foo},",
      "      field,",
      "    }",
      "  `",
      "};",
    ].join(eol);

    const ast = parse(code);
    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("preserves indentation in modified template expressions", function () {
    const code = [
      "const fragments = {",
      "  viewer: Relay.QL`",
      "    fragment on Viewer {   // 2 extraneous spaces.",
      "      actor {              // 2 extraneous spaces.",
      "        id,            // 2 extraneous spaces.",
      "        ${ foo},           // 3 extraneous spaces.",
      "        ${bar },              // Correct!",
      "        name,                // Correct!",
      "        ${baz},              // Correct!",
      "        address {          // 2 extraneous spaces.",
      "          id,          // 2 extraneous spaces.",
      "        },                 // 2 extraneous spaces.",
      "      }                    // 2 extraneous spaces.",
      "    }                      // 2 extraneous spaces.",
      "<~ This line should not be indented.",
      "  `,                       // 2 extraneous spaces.",
      "};",
    ].join(eol);

    const ast = parse(code);
    const printer = new Printer({
      tabWidth: 2,
    });

    recast.visit(ast, {
      visitTaggedTemplateExpression: function (path) {
        function replaceIdWithNodeId(path: any) {
          path.replace(path.value.replace(/\bid\b/g, "nodeID"));
        }

        path.get("quasi", "quasis").each(function (quasiPath: any) {
          replaceIdWithNodeId(quasiPath.get("value", "cooked"));
          replaceIdWithNodeId(quasiPath.get("value", "raw"));
        });

        this.traverse(path);
      },
    });

    const actual = printer.print(ast).code;
    const expected = code.replace(/\bid\b/g, "nodeID");

    assert.strictEqual(actual, expected);
  });

  it("prints commas for flow object types by default", function () {
    const code = [
      "type MyType = {",
      "    message: string,",
      "    isAwesome: boolean,",
      "};",
    ].join(eol);

    const ast = b.typeAlias(
      b.identifier("MyType"),
      null,
      b.objectTypeAnnotation([
        b.objectTypeProperty(
          b.identifier("message"),
          b.stringTypeAnnotation(),
          false,
        ),
        b.objectTypeProperty(
          b.identifier("isAwesome"),
          b.booleanTypeAnnotation(),
          false,
        ),
      ]),
    );

    const printer = new Printer();
    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("shouldn't print a trailing comma for single-line flow object types", function () {
    const code1 = "type MyType = { message: string };";
    const code2 = "type MyType = { [key: string]: string };";

    const ast1 = b.typeAlias(
      b.identifier("MyType"),
      null,
      b.objectTypeAnnotation([
        b.objectTypeProperty(
          b.identifier("message"),
          b.stringTypeAnnotation(),
          false,
        ),
      ]),
    );

    const ast2 = b.typeAlias(
      b.identifier("MyType"),
      null,
      b.objectTypeAnnotation(
        [],
        [
          b.objectTypeIndexer(
            b.identifier("key"),
            b.stringTypeAnnotation(),
            b.stringTypeAnnotation(),
          ),
        ],
      ),
    );

    const printer = new Printer({ trailingComma: true });
    const pretty1 = printer.printGenerically(ast1).code;
    const pretty2 = printer.printGenerically(ast2).code;
    assert.strictEqual(pretty1, code1);
    assert.strictEqual(pretty2, code2);
  });

  it("prints semicolons for flow object types when options.flowObjectCommas is falsy", function () {
    const code = [
      "type MyType = {",
      "    message: string;",
      "    isAwesome: boolean;",
      "};",
    ].join(eol);

    const ast = b.typeAlias(
      b.identifier("MyType"),
      null,
      b.objectTypeAnnotation([
        b.objectTypeProperty(
          b.identifier("message"),
          b.stringTypeAnnotation(),
          false,
        ),
        b.objectTypeProperty(
          b.identifier("isAwesome"),
          b.booleanTypeAnnotation(),
          false,
        ),
      ]),
    );

    const printer = new Printer({ flowObjectCommas: false });
    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints parens for nullable union/intersection types", function () {
    const code = "type MyType = ?(string | number);";

    const ast = b.typeAlias(
      b.identifier("MyType"),
      null,
      b.nullableTypeAnnotation(
        b.unionTypeAnnotation([
          b.stringTypeAnnotation(),
          b.numberTypeAnnotation(),
        ]),
      ),
    );

    const printer = new Printer({});
    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("uses the `arrayBracketSpacing` and the `objectCurlySpacing` option", function () {
    const babelParser = require("@babel/parser");
    const parseOptions = {
      parser: {
        parse: (source: string) =>
          babelParser.parse(source, {
            sourceType: "module",
            plugins: ["flow"],
          }),
      },
    };

    const testCaseList = [
      {
        printerConfig: {
          arrayBracketSpacing: false,
          objectCurlySpacing: false,
        },
        code: [
          'import {java, script} from "javascript";',
          "",
          "function foo(a) {",
          "    type MyType = {message: string};",
          "    return [1, 2, 3];",
          "}",
          "",
          "export {foo};",
        ].join(eol),
      },
      {
        printerConfig: {
          arrayBracketSpacing: true,
          objectCurlySpacing: false,
        },
        code: [
          'import {java, script} from "javascript";',
          "",
          "function foo(a) {",
          "    type MyType = {message: string};",
          "    return [ 1, 2, 3 ];",
          "}",
          "",
          "export {foo};",
        ].join(eol),
      },
      {
        printerConfig: {
          arrayBracketSpacing: false,
          objectCurlySpacing: true,
        },
        code: [
          'import { java, script } from "javascript";',
          "",
          "function foo(a) {",
          "    type MyType = { message: string };",
          "    return [1, 2, 3];",
          "}",
          "",
          "export { foo };",
        ].join(eol),
      },
      {
        printerConfig: {
          arrayBracketSpacing: true,
          objectCurlySpacing: true,
        },
        code: [
          'import { java, script } from "javascript";',
          "",
          "function foo(a) {",
          "    type MyType = { message: string };",
          "    return [ 1, 2, 3 ];",
          "}",
          "",
          "export { foo };",
        ].join(eol),
      },
    ];

    testCaseList.forEach(function (testCase) {
      const code = testCase.code;
      const printer = new Printer(testCase.printerConfig);

      const ast = parse(code, parseOptions);
      const pretty = printer.printGenerically(ast).code;

      assert.strictEqual(pretty, code);
    });
  });

  it("prints no extra semicolons in for-loop heads (#377)", function () {
    function check(head: any, parser: any) {
      const source = "for (" + head + ") console.log(i);";
      const ast = recast.parse(source, { parser: parser });
      const loop = ast.program.body[0];
      assert.strictEqual(loop.type, "ForStatement");
      loop.body = b.blockStatement([]);

      const reprinted = recast.print(ast).code;

      const openParenIndex = reprinted.indexOf("(");
      assert.notStrictEqual(openParenIndex, -1);

      const closeParenIndex = reprinted.indexOf(")", openParenIndex);
      assert.notStrictEqual(closeParenIndex, -1);

      const newHead = reprinted.slice(openParenIndex + 1, closeParenIndex);

      assert.strictEqual(newHead.split(";").length, 3);
    }

    function checkWith(parser: any) {
      check("let i = 0; i < 1; i++", parser);
      check("let i = 0 ; i < 1; i++", parser);
      check("let i = 0; ; i++", parser);
      check("let i = 0 ; ; i++", parser);
      check("let i = 0; i < 1; ", parser);
      check("let i = 0 ; i < 1; ", parser);
      check("let i = 0; ; ", parser);
      check("let i = 0 ; ; ", parser);
    }

    checkWith(require("../parsers/esprima"));
    checkWith(require("../parsers/acorn"));

    checkWith(require("../parsers/babel"));
    checkWith(require("../parsers/typescript"));
    checkWith(require("../parsers/flow"));
  });

  it("parenthesizes NumericLiteral MemberExpression objects", function () {
    const nonBabelNode = b.memberExpression(b.literal(1), b.identifier("foo"));

    const babelNode = b.memberExpression(
      b.numericLiteral(1),
      b.identifier("foo"),
    );

    assert.strictEqual(recast.print(nonBabelNode).code, "(1).foo");

    assert.strictEqual(recast.print(babelNode).code, "(1).foo");
  });

  it("obeys 'optional' property of OptionalMemberExpression", function () {
    const node = b.optionalMemberExpression(
      b.identifier("foo"),
      b.identifier("bar"),
    );

    assert.strictEqual(recast.print(node).code, "foo?.bar");

    const nonOptionalNode = b.optionalMemberExpression(
      b.identifier("foo"),
      b.identifier("bar"),
      false,
      false,
    );

    assert.strictEqual(recast.print(nonOptionalNode).code, "foo.bar");
  });

  it("prints chained expression elements", function () {
    const node = b.chainExpression(
      b.memberExpression(b.identifier("foo"), b.identifier("bar"), false),
    );

    assert.strictEqual(recast.print(node).code, "foo.bar");
  });

  it("prints optional ChainExpressions", function () {
    const node = b.chainExpression(
      b.optionalMemberExpression(
        b.identifier("foo"),
        b.identifier("bar"),
        false,
        true,
      ),
    );

    assert.strictEqual(recast.print(node).code, "foo?.bar");
  });

  it("reprints various optional member/call expressions", function () {
    const parser = require("../parsers/babel");

    function check(code: string) {
      const ast = recast.parse(code, { parser });
      const exprStmt = ast.program.body[0];
      n.ExpressionStatement.assert(exprStmt);
      const expr = exprStmt.expression;
      const output = recast.prettyPrint(expr, { tabWidth: 2 }).code;
      assert.strictEqual(code, output);
    }

    check("a.b");
    check("a?.b");
    check("a?.b.c");
    check("a.b?.c");
    check("a?.b?.c");
    check("a?.(b)");
    check("a?.b(c)");
    check("a?.b?.(c)");
    check("a.b?.(c)");
    check("a.b?.(c)?.d");
    check("a.b?.(c)?.d(e)");
    check("a.b?.(c)?.d?.(e)");
    check("a?.b?.(c).d?.(e)");
    check("a?.b?.(c)?.d?.(e)");
    check("(a?.b)?.(c)?.d?.(e)");
    check("(a?.b?.(c)?.d)?.(e)");
  });

  it("prints numbers in bases other than 10 without converting them", function () {
    const code = [
      "let base10 = 6;",
      "let hex = 0xf00d;",
      "let binary = 0b1010;",
      "let octal = 0o744;",
    ].join(eol);
    const ast = parse(code);
    const printer = new Printer({});
    const pretty = printer.printGenerically(ast).code;

    assert.strictEqual(pretty, code);
  });

  it("reprints modified numeric literals", function () {
    const code = "3 + 4;";
    const ast = parse(code);
    const expr = ast.program.body[0].expression;
    const left = expr.left;
    const right = expr.right;

    left.value++;
    right.value++;

    assert.strictEqual(recast.print(ast).code, "4 + 5;");
  });

  it("quotes a string value that matches the old literal's raw source", function () {
    const ast = parse('const values = [123, true, null, "text"];');
    const elements = ast.program.body[0].declarations[0].init.elements;
    elements.forEach((literal: any) => {
      literal.value = literal.raw;
    });

    const expected = 'const values = ["123", "true", "null", "\\"text\\""];';
    assert.strictEqual(recast.print(ast).code, expected);
    assert.strictEqual(recast.prettyPrint(ast).code, expected);
  });

  it("reuses extra.raw only while the literal value and type match", function () {
    const ast = parse("const values = ['text', 123];");
    const elements = ast.program.body[0].declarations[0].init.elements;
    elements.forEach((literal: any) => {
      literal.extra = { raw: literal.raw, rawValue: literal.value };
    });
    elements[1].value = "123";

    assert.strictEqual(
      recast.prettyPrint(ast).code,
      "const values = ['text', \"123\"];",
    );
  });

  describe("Babel regular expression literals", function () {
    const options = { parser: require("../parsers/babel") };

    it("prints a built literal with flags", function () {
      const ast = parse("const matcher = /old/i;", options);
      ast.program.body[0].declarations[0].init = b.regExpLiteral(
        "widget",
        "gi",
      );
      assert.strictEqual(recast.print(ast).code, "const matcher = /widget/gi;");
    });

    it("prints a built literal without flags", function () {
      assert.strictEqual(
        recast.print(b.regExpLiteral("widget", "")).code,
        "/widget/",
      );
    });

    it("prints an empty pattern as a regular expression", function () {
      assert.strictEqual(recast.print(b.regExpLiteral("", "")).code, "/(?:)/");
    });

    it("escapes slashes and line breaks in a built pattern", function () {
      assert.strictEqual(
        recast.print(b.regExpLiteral("a/b\n[/]", "g")).code,
        String.raw`/a\/b\n[/]/g`,
      );
    });

    it("prints a pattern that this Node.js version can't compile", function () {
      const literal = b.regExpLiteral("a", "g");
      literal.pattern = "(?<=a)(?unknown:b)";
      assert.strictEqual(recast.print(literal).code, "/(?<=a)(?unknown:b)/g");
    });

    it("reprints a changed pattern", function () {
      const ast = parse("const matcher = /old/i;", options);
      const literal = ast.program.body[0].declarations[0].init;
      // An AST producer may cache the RegExp alongside its raw spelling.
      literal.extra.rawValue = literal.value = /old/i;
      literal.pattern = "widget";
      const expected = "const matcher = /widget/i;";
      assert.strictEqual(recast.print(ast).code, expected);
      assert.strictEqual(recast.prettyPrint(ast).code, expected);
    });

    it("reprints changed flags", function () {
      const ast = parse("const matcher = /old/i;", options);
      const literal = ast.program.body[0].declarations[0].init;
      literal.extra.rawValue = literal.value = /old/i;
      literal.flags = "gi";
      const expected = "const matcher = /old/gi;";
      assert.strictEqual(recast.print(ast).code, expected);
      assert.strictEqual(recast.prettyPrint(ast).code, expected);
    });

    it("preserves the source spelling of unchanged literals", function () {
      const code = [
        String.raw`/a\/\x62/ig;`,
        "/[/]/;",
        "/[[a-z]--[aeiou]]/v;",
        String.raw`/\n\r\u2028\u2029/;`,
      ].join(eol);
      assert.strictEqual(recast.prettyPrint(parse(code, options)).code, code);
    });
  });

  it("prints flow tuple type annotations correctly, respecting array options", function () {
    const code = [
      "type MyTupleType = [",
      '  "tuple element 1",',
      '  "tuple element 2",',
      '  "tuple element 3",',
      "];",
    ].join(eol);

    const ast = b.program([
      b.typeAlias(
        b.identifier("MyTupleType"),
        null,
        b.tupleTypeAnnotation([
          b.stringLiteralTypeAnnotation("tuple element 1", "tuple element 1"),
          b.stringLiteralTypeAnnotation("tuple element 2", "tuple element 2"),
          b.stringLiteralTypeAnnotation("tuple element 3", "tuple element 3"),
        ]),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
      wrapColumn: 40,
      trailingComma: true,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("adds parenthesis around object expression", function () {
    const code = "({}).x = 1;";

    const assignment = b.assignmentExpression(
      "=",
      b.memberExpression(b.objectExpression([]), b.identifier("x"), false),
      b.literal(1),
    );

    const ast = b.program([b.expressionStatement(assignment)]);

    const printer = new Printer({
      arrowParensAlways: true,
    });
    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("adds parenthesis around conditional", function () {
    const code = "new (typeof a ? b : c)();";
    const callee = recast.parse("typeof a ? b : c").program.body[0].expression;

    const newExpression = b.newExpression(callee, []);

    const ast = b.program([b.expressionStatement(newExpression)]);

    const printer = new Printer({
      arrowParensAlways: true,
    });
    const pretty = printer.print(ast).code;
    assert.strictEqual(pretty, code);
  });

  for (const operator of ["-", "+", "~", "!", "typeof", "void"] as const) {
    it(`adds parenthesis around '${operator}' unary expression in exponentiation expression`, function () {
      const code = `(${
        /[a-z]/.test(operator) ? `${operator} ` : operator
      }a) ** 2;`;
      const ast = b.program([
        b.expressionStatement(
          b.binaryExpression(
            "**",
            b.unaryExpression(operator, b.identifier("a"), true),
            b.literal(2),
          ),
        ),
      ]);

      const printer = new Printer();
      const pretty = printer.print(ast).code;
      assert.strictEqual(pretty, code);
    });
  }

  it("keeps a space between nested + and - unary operators", function () {
    const a = b.identifier("a");
    const cases: [any, string][] = [
      [b.unaryExpression("-", b.unaryExpression("-", a)), "- -a;"],
      [b.unaryExpression("+", b.unaryExpression("+", a)), "+ +a;"],
      [b.unaryExpression("-", b.updateExpression("--", a, true)), "- --a;"],
      [b.unaryExpression("+", b.updateExpression("++", a, true)), "+ ++a;"],
      [b.unaryExpression("-", b.unaryExpression("+", a)), "-+a;"],
      [b.unaryExpression("-", b.updateExpression("--", a, false)), "-a--;"],
      [b.unaryExpression("!", b.unaryExpression("!", a)), "!!a;"],
      [b.unaryExpression("~", b.unaryExpression("~", a)), "~~a;"],
    ];

    const printer = new Printer();
    for (const [expression, code] of cases) {
      const ast = b.program([b.expressionStatement(expression)]);
      assert.strictEqual(printer.print(ast).code, code);
      assert.strictEqual(printer.printGenerically(ast).code, code);
    }

    assert.strictEqual(
      printer.printGenerically(parse("x = - -y; z = x + + ++y;")).code,
      ["x = - -y;", "z = x + + ++y;"].join(eol),
    );
    assert.strictEqual(
      printer.printGenerically(parse("x = !!y")).code,
      "x = !!y;",
    );
  });

  it("prints flow object type internal slots correctly", function () {
    const code = [
      "type MyObjectType = {",
      "  [myIndexer: string]: any,",
      "  (myParameter: any): any,",
      "  (myOptionalParameter?: any): any,",
      "  (myParameterWithRest: any, ...rest: any[]): any,",
      "  [[myInternalSlot]]: any,",
      "  static [[myStaticOptionalInternalSlot]]?: (arg: any) => any,",
      "  static [[myStaticMethodOptionalInternalSlot]]?(arg: any): any,",
      "  myProperty: any,",
      "};",
    ].join(eol);

    const ast = b.program([
      b.typeAlias(
        b.identifier("MyObjectType"),
        null,
        b.objectTypeAnnotation.from({
          properties: [
            b.objectTypeProperty(
              b.identifier("myProperty"),
              b.anyTypeAnnotation(),
              false,
            ),
          ],
          indexers: [
            b.objectTypeIndexer(
              b.identifier("myIndexer"),
              b.stringTypeAnnotation(),
              b.anyTypeAnnotation(),
            ),
          ],
          callProperties: [
            b.objectTypeCallProperty(
              b.functionTypeAnnotation(
                [
                  b.functionTypeParam(
                    b.identifier("myParameter"),
                    b.anyTypeAnnotation(),
                    false,
                  ),
                ],
                b.anyTypeAnnotation(),
                null,
                null,
              ),
            ),
            b.objectTypeCallProperty(
              b.functionTypeAnnotation(
                [
                  b.functionTypeParam(
                    b.identifier("myOptionalParameter"),
                    b.anyTypeAnnotation(),
                    true,
                  ),
                ],
                b.anyTypeAnnotation(),
                null,
                null,
              ),
            ),
            b.objectTypeCallProperty(
              b.functionTypeAnnotation(
                [
                  b.functionTypeParam(
                    b.identifier("myParameterWithRest"),
                    b.anyTypeAnnotation(),
                    false,
                  ),
                ],
                b.anyTypeAnnotation(),
                b.functionTypeParam(
                  b.identifier("rest"),
                  b.arrayTypeAnnotation(b.anyTypeAnnotation()),
                  false,
                ),
                null,
              ),
            ),
          ],
          internalSlots: [
            b.objectTypeInternalSlot.from({
              id: b.identifier("myInternalSlot"),
              value: b.anyTypeAnnotation(),
              static: false,
              method: false,
              optional: false,
            }),
            b.objectTypeInternalSlot.from({
              id: b.identifier("myStaticOptionalInternalSlot"),
              value: b.functionTypeAnnotation(
                [
                  b.functionTypeParam(
                    b.identifier("arg"),
                    b.anyTypeAnnotation(),
                    false,
                  ),
                ],
                b.anyTypeAnnotation(),
                null,
                null,
              ),
              static: true,
              method: false,
              optional: true,
            }),
            b.objectTypeInternalSlot.from({
              id: b.identifier("myStaticMethodOptionalInternalSlot"),
              value: b.functionTypeAnnotation(
                [
                  b.functionTypeParam(
                    b.identifier("arg"),
                    b.anyTypeAnnotation(),
                    false,
                  ),
                ],
                b.anyTypeAnnotation(),
                null,
                null,
              ),
              static: true,
              method: true,
              optional: true,
            }),
          ],
        }),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
      wrapColumn: 40,
      trailingComma: true,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints flow type alias to function correctly", function () {
    const code = ["type MyTypeAlias = (x?: ?number) => string;"].join(eol);

    const ast = b.program([
      b.typeAlias(
        b.identifier("MyTypeAlias"),
        null,
        b.functionTypeAnnotation(
          [
            b.functionTypeParam(
              b.identifier("x"),
              b.nullableTypeAnnotation(b.numberTypeAnnotation()),
              true,
            ),
          ],
          b.stringTypeAnnotation(),
          null,
          null,
        ),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
      wrapColumn: 40,
      trailingComma: true,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints class private methods and properties correctly", function () {
    const code = [
      "class MyClassWithPrivate {",
      "  #myPrivateProperty: any;",
      "  #myPrivatePropertyWithValue: any = value;",
      "  #myPrivateMethod() {}",
      "}",
    ].join(eol);

    const ast = b.program([
      b.classDeclaration(
        b.identifier("MyClassWithPrivate"),
        b.classBody([
          b.classPrivateProperty.from({
            key: b.privateName(b.identifier("myPrivateProperty")),
            typeAnnotation: b.typeAnnotation(b.anyTypeAnnotation()),
            value: null,
          }),
          b.classPrivateProperty.from({
            key: b.privateName(b.identifier("myPrivatePropertyWithValue")),
            typeAnnotation: b.typeAnnotation(b.anyTypeAnnotation()),
            value: b.identifier("value"),
          }),
          b.classPrivateMethod(
            b.privateName(b.identifier("myPrivateMethod")),
            [],
            b.blockStatement([]),
          ),
        ]),
      ),
    ]);

    const printer = new Printer({
      tabWidth: 2,
      wrapColumn: 40,
      trailingComma: true,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("prints an interpreter directive correctly", function () {
    const code = ["#!/usr/bin/env node", 'console.log("Hello, world!");'].join(
      eol,
    );

    const ast = b.program.from({
      interpreter: b.interpreterDirective("/usr/bin/env node"),
      body: [
        b.expressionStatement(
          b.callExpression(
            b.memberExpression(b.identifier("console"), b.identifier("log")),
            [b.stringLiteral("Hello, world!")],
          ),
        ),
      ],
    });

    const pretty = new Printer().printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("keeps the interpreter on its own line when the program body changes", function () {
    for (const directives of [[], ['"use strict";']]) {
      const code = [
        "#!/usr/bin/env node",
        ...directives,
        "remove();",
        "keep();",
      ];
      const ast = parse(code.join(eol), { parser: tsParser });
      ast.program.body.shift();

      assert.strictEqual(
        recast.print(ast).code,
        ["#!/usr/bin/env node", ...directives, "keep();"].join(eol),
      );
    }
  });

  it("prints an interface type annotation correctly", function () {
    const code = [
      "let myVar: interface extends MyOtherInterface { myProperty: any };",
    ].join(eol);

    const ast = b.program([
      b.variableDeclaration("let", [
        b.variableDeclarator(
          b.identifier.from({
            name: "myVar",
            typeAnnotation: b.typeAnnotation(
              b.interfaceTypeAnnotation(
                b.objectTypeAnnotation([
                  b.objectTypeProperty(
                    b.identifier("myProperty"),
                    b.anyTypeAnnotation(),
                    false,
                  ),
                ]),
                [b.interfaceExtends(b.identifier("MyOtherInterface"))],
              ),
            ),
          }),
        ),
      ]),
    ]);

    const pretty = new Printer().printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("object destructuring for function parameters", function () {
    const code = [
      "function myFunction(",
      "    {",
      '        yes = "y",',
      '        no: no = "n",',
      "        short,",
      "        long: longHand",
      "    }",
      ") {}",
    ].join(eol);

    const simplifiedDefaultArgProperty = b.property(
      "init",
      b.identifier("yes"),
      b.assignmentPattern(b.identifier("yes"), b.literal("y")),
    );
    simplifiedDefaultArgProperty.shorthand = true;

    const notSimplifiedDefaultArgProperty = b.property(
      "init",
      b.identifier("no"),
      b.assignmentPattern(b.identifier("no"), b.literal("n")),
    );

    const simplifiedProperty = b.property(
      "init",
      b.identifier("short"),
      b.identifier("short"),
    );
    simplifiedProperty.shorthand = true;

    const notSimplifiedProperty = b.property(
      "init",
      b.identifier("long"),
      b.identifier("longHand"),
    );

    const ast = b.program([
      b.functionDeclaration(
        b.identifier("myFunction"),
        [
          b.objectPattern([
            simplifiedDefaultArgProperty,
            notSimplifiedDefaultArgProperty,
            simplifiedProperty,
            notSimplifiedProperty,
          ]),
        ],
        b.blockStatement([]),
      ),
    ]);

    const pretty = new Printer().printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("does not print shorthand properties if key != value", function () {
    const code = ["var o = {", "    value: value0", "};"].join(eol);

    const ast = b.program([
      b.variableDeclaration("var", [
        b.variableDeclarator(
          b.identifier("o"),
          b.objectExpression([
            b.property.from({
              kind: "init",
              key: b.identifier("value"),
              value: b.identifier("value0"),
              shorthand: true,
            }),
          ]),
        ),
      ]),
    ]);

    const pretty = new Printer().printGenerically(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("can pretty-print StaticBlock nodes in class bodies", function () {
    const code = [
      "class A {",
      "  static a = 1;",
      "  static #b = 2;",
      "",
      "  static {",
      "    ++this.a;",
      "    this.#b++;",
      "  }",
      "}",
    ].join(eol);

    const printer = new Printer({ tabWidth: 2 });
    const ast = parse(code, {
      parser: tsParser,
    });
    const pretty = printer.printGenerically(ast).code;

    assert.strictEqual(pretty, code);

    types.visit(ast, {
      visitStaticBlock(path) {
        assert.strictEqual(path.get("body", "length").value, 2);
        while (path.get("body").shift()) {}
        assert.strictEqual(path.get("body", "length").value, 0);
        return false;
      },
    });

    const emptyBlockReprinted = printer.print(ast).code;
    assert.strictEqual(
      emptyBlockReprinted,
      [
        "class A {",
        "  static a = 1;",
        "  static #b = 2;",
        "", // Empty line preserved because of conservative printer.print reprinting.
        "  static {}",
        "}",
      ].join(eol),
    );

    const emptyBlockPrettyPrinted = printer.printGenerically(ast).code;
    assert.strictEqual(
      emptyBlockPrettyPrinted,
      [
        "class A {",
        "  static a = 1;",
        "  static #b = 2;",
        "  static {}",
        "}",
      ].join(eol),
    );
  });

  it("can pretty-print ImportAttribute syntax", function () {
    const code = [
      'import * as noAssertions from "./module";',
      'import * as emptyAssert from "./module" assert {};',
      'import json from "./module" assert { type: "json" };',
      'import * as ns from "./module" assert { type: "reallyLongStringLiteralThatShouldTriggerReflowOntoMultipleLines" }',
    ].join(eol);

    const expectedPretty = [
      'import * as noAssertions from "./module";',
      'import * as emptyAssert from "./module";',
      'import json from "./module" assert { type: "json" };',
      "",
      'import * as ns from "./module" assert {',
      '  type: "reallyLongStringLiteralThatShouldTriggerReflowOntoMultipleLines"',
      "};",
    ].join(eol);

    const printer = new Printer({
      tabWidth: 2,
      wrapColumn: 60,
    });

    const ast = parse(code, {
      parser: tsParser,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, expectedPretty);

    types.visit(ast, {
      visitImportAttribute(path) {
        this.traverse(path);
        const valuePath = path.get("value");
        const strLit = valuePath.value;
        types.namedTypes.StringLiteral.assert(strLit);
        if (strLit.value.startsWith("reallyLong")) {
          valuePath.replace(b.stringLiteral("shorter"));
        }
      },
    });

    const reprinted = printer.print(ast).code;
    assert.strictEqual(
      reprinted,
      [
        'import * as noAssertions from "./module";',
        'import * as emptyAssert from "./module" assert {};',
        'import json from "./module" assert { type: "json" };',
        'import * as ns from "./module" assert { type: "shorter" }',
      ].join(eol),
    );
  });

  describe("import phases", function () {
    const babelParser = {
      parse: (source: string) =>
        require("@babel/parser").parse(source, {
          sourceType: "module",
          tokens: true,
          plugins: ["sourcePhaseImports", "deferredImportEvaluation"],
        }),
    };

    [
      'import source wasm from "./a.wasm";',
      'import defer * as ns from "./a.js";',
      'import source from "./a.js";',
      'import defer from "./a.js";',
      'import.source("./a.wasm");',
      'import.defer("./a.js");',
    ].forEach((code) => {
      it(`prints ${code}`, function () {
        const ast = parse(code, { parser: babelParser });
        assert.strictEqual(new Printer().printGenerically(ast).code, code);
      });
    });

    it("prints phases parsed by typescript-eslint", function () {
      const code = [
        'import defer * as ns from "./a.js";',
        'import.defer("./a.js");',
      ].join(eol);
      const ast = parse(code, {
        parser: require("@typescript-eslint/parser"),
      });
      assert.strictEqual(new Printer().printGenerically(ast).code, code);
    });

    it("keeps them when another part of the declaration changes", function () {
      const ast = parse('import defer * as ns from "./a.json";', {
        parser: babelParser,
      });
      ast.program.body[0].attributes = [
        b.importAttribute(b.identifier("type"), b.literal("json")),
      ];
      assert.strictEqual(
        new Printer().print(ast).code,
        'import defer * as ns from "./a.json" with { type: "json" };',
      );
    });
  });

  describe("import attributes stored in `attributes`", function () {
    // The version of @babel/parser used in these tests only knows about
    // `assertions`, but acorn produces the ESTree `attributes` array that
    // newer versions of @babel/parser also use.
    const acornParser = {
      parse: (source: string) =>
        require("acorn").parse(source, {
          ecmaVersion: "latest",
          sourceType: "module",
          locations: true,
        }),
    };

    const lines = [
      'import "./a.css" with { type: "css" };',
      'import a from "./a.json" with { type: "json" };',
      'import * as b from "./b.json" with { "type": "json" };',
      'export { default } from "./c.json" with { type: "json" };',
      'export * from "./d.json" with { type: "json" };',
      'export * as e from "./e.json" with { type: "json" };',
    ];

    lines.forEach((code) => {
      it(`prints ${code}`, function () {
        const ast = parse(code, { parser: acornParser });
        assert.strictEqual(new Printer().printGenerically(ast).code, code);
      });
    });

    it("keeps them when another part of the declaration changes", function () {
      const ast = parse('import a from "./a.json" with { type: "json" };', {
        parser: acornParser,
      });
      ast.program.body[0].specifiers.push(b.importSpecifier(b.identifier("b")));
      assert.strictEqual(
        new Printer().print(ast).code,
        'import a, { b } from "./a.json" with { type: "json" };',
      );
    });

    it("prints the `assert` keyword if the source used it", function () {
      const ast = parse('import a from "./a.json" with { type: "json" };', {
        parser: acornParser,
      });
      ast.program.body[0].extra = { deprecatedAssertSyntax: true };
      assert.strictEqual(
        new Printer().printGenerically(ast).code,
        'import a from "./a.json" assert { type: "json" };',
      );
    });

    it("prints the options of a dynamic import", function () {
      const code = "import(source, options);";
      const ast = parse(code, { parser: acornParser });
      assert.strictEqual(new Printer().printGenerically(ast).code, code);
    });
  });

  it("can pretty-print RecordExpression syntax", function () {
    const code = [
      "const rec = #{",
      "  a: #{",
      "    b: 1234",
      "  },",
      "",
      "  c: #{",
      '    d: "dee"',
      "  }",
      "};",
    ].join(eol);

    const ast = parse(code, {
      parser: tsParser,
    });

    const printer = new Printer({
      tabWidth: 2,
      wrapColumn: 60,
    });

    const pretty = printer.printGenerically(ast).code;

    assert.strictEqual(pretty, code);
  });

  it("can pretty-print TupleExpression syntax", function () {
    const code = [
      "const keyArgs = #[",
      '  "query",',
      '  "type",',
      '  "@connection",',
      '  #["key", "filter"]',
      "];",
    ].join(eol);

    const ast = parse(code, {
      parser: tsParser,
    });

    const printer = new Printer({
      tabWidth: 2,
      wrapColumn: 20,
    });

    const pretty = printer.printGenerically(ast).code;

    assert.strictEqual(pretty, code);
  });

  it("can pretty-print ModuleExpression syntax", function () {
    const code = [
      'import { log } from "logger";',
      "export const url = import.meta.url;",
      "log(url);",
    ].join(eol);

    const ast = parse(code, {
      parser: tsParser,
    });

    const printer = new Printer({
      tabWidth: 2,
      wrapColumn: 20,
    });

    const pretty = printer.printGenerically(ast).code;
    assert.strictEqual(pretty, code);

    const reprinted = printer.print(b.moduleExpression(ast.program)).code;
    assert.strictEqual(
      reprinted,
      ["module {", ...code.split(eol).map((line) => "  " + line), "}"].join(
        eol,
      ),
    );
  });

  it("can print TSUnionType as element of TSArrayType", function () {
    const node = b.tsArrayType(
      b.tsUnionType([b.tsNumberKeyword(), b.tsStringKeyword()]),
    );

    assert.strictEqual(recast.print(node).code, "(number | string)[]");
  });

  describe("modern TypeScript syntax", function () {
    function check(
      expected: string,
      update?: (ast: any) => void,
      source = expected,
    ) {
      const ast = parse(source, { parser: tsParser });
      if (update) {
        update(ast);
      }
      assert.strictEqual(new Printer().printGenerically(ast).code, expected);
    }

    it("prints optional calls, binding patterns, and modifiers", function () {
      [
        "const optional = factory?.<number>();",
        "type ArrayFn = ([value]?: [number]) => void;",
        "type Factory = abstract new () => X;",
        "type Query = typeof Foo<string>;",
        "interface Variance<in T, out U> {}",
        'import type X = require("x");',
      ].forEach((code) => check(code));

      check(
        [
          "class A extends B {",
          "    constructor(public override x: number) {",
          "        super();",
          "    }",
          "}",
        ].join(eol),
        undefined,
        "class A extends B { constructor(public override x: number) { super(); } }",
      );

      check(
        ["type M<T> = {", "    -readonly [K in keyof T]+?: T[K];", "};"].join(
          eol,
        ),
        undefined,
        "type M<T> = { -readonly [K in keyof T]+?: T[K] };",
      );

      check(
        [
          "type ObjectFn = (",
          "    {",
          "        value",
          "    }?: {",
          "        value: number;",
          "    }",
          ") => void;",
        ].join(eol),
        undefined,
        "type ObjectFn = ({ value }?: { value: number }) => void;",
      );

      check(
        "class Box<const T> {}",
        (ast) => {
          const declaration = ast.program.body[0];
          declaration.typeParameters.params[0].const = true;
        },
        "class Box<T> {}",
      );

      check("module M {}", (ast) => {
        const declaration = ast.program.body[0];
        declaration.kind = "module";
        declaration.loc = null;
        declaration.id.loc = null;
      });
    });

    it("prints type-only exports and import attributes", function () {
      check(
        'export type * from "types";',
        (ast) => {
          ast.program.body[0].exportKind = "type";
        },
        'export * from "types";',
      );

      check('export * from "x" assert { type: "json" };');

      check(
        'import data from "x" with {};',
        (ast) => {
          const declaration = ast.program.body[0];
          declaration.assertions = [];
          declaration.importAttributesKeyword = "with";
        },
        'import data from "x";',
      );
    });

    it("prints options on TypeScript import types", function () {
      const code = [
        'type T = import("pkg", {',
        "    with: {",
        '        "resolution-mode": "import"',
        "    }",
        "}).Foo;",
      ].join(eol);
      const ast = parse('type T = import("pkg").Foo;', {
        parser: tsParser,
      }) as any;
      const optionsAst = parse(
        'const options = { with: { "resolution-mode": "import" } };',
        { parser: tsParser },
      ) as any;
      ast.program.body[0].typeAnnotation.options =
        optionsAst.program.body[0].declarations[0].init;

      assert.strictEqual(new Printer().printGenerically(ast).code, code);
    });
  });

  it("can print JSXElement syntax with newlines", function () {
    const code = ["<div>", "  <span />", "", "  <span />", "</div>;"].join(eol);

    const ast = b.program([
      b.expressionStatement(
        b.jsxElement(
          b.jsxOpeningElement(b.jsxIdentifier("div")),
          b.jsxClosingElement(b.jsxIdentifier("div")),
          [
            b.jsxText("\n  "),
            b.jsxElement(
              b.jsxOpeningElement(b.jsxIdentifier("span"), [], true),
            ),
            b.jsxText("\n\n  "),
            b.jsxElement(
              b.jsxOpeningElement(b.jsxIdentifier("span"), [], true),
            ),
            b.jsxText("\n"),
          ],
        ),
      ),
    ]);

    const printer = new Printer({ tabWidth: 2 });

    const pretty = printer.print(ast).code;
    assert.strictEqual(pretty, code);
  });

  it("should reprint TSTypeAnnotation with the separator its parent expects", function () {
    // TSFunctionType, TSConstructorType, and TSTypePredicate print the
    // separator themselves and reach through the TSTypeAnnotation, so the
    // TSTypeAnnotation case of the printer runs only when a change of node
    // type forces the annotation to be reprinted on its own.
    function replaceTypeReference(code: string) {
      const ast = parse(code, { parser: tsParser });

      recast.visit(ast, {
        visitTSTypeReference(path) {
          path.replace(b.tsNumberKeyword());
          return false;
        },
      });

      return new Printer().print(ast).code;
    }

    assert.strictEqual(
      replaceTypeReference("type Foo = () => Bar;"),
      "type Foo = () => number;",
    );

    assert.strictEqual(
      replaceTypeReference("type Foo = new () => Bar;"),
      "type Foo = new () => number;",
    );

    assert.strictEqual(
      replaceTypeReference("function f(x: any): x is Bar {}"),
      "function f(x: any): x is number {}",
    );

    assert.strictEqual(
      replaceTypeReference("function f(): Bar {}"),
      "function f(): number {}",
    );
  });

  // See issue #222.
  describe("statements reprinted next to new neighbors", function () {
    ["esprima", "acorn", "babel", "flow", "typescript"].forEach((name) => {
      const parser = require("../parsers/" + name);
      const parseBody = (source: string) =>
        parse(source, { parser }).program.body;

      function check(
        source: string,
        mutate: (body: any[]) => any[],
        expected: string[],
      ) {
        const ast = parse(source, { parser });
        ast.program.body = mutate(ast.program.body);
        const { code } = new Printer().print(ast);
        const terminator = source.includes("\n") ? "\n" : eol;
        assert.strictEqual(code, expected.join(terminator));
        types.astNodesAreEquivalent.assert(
          parse(code, { parser }).program,
          ast.program,
        );
      }

      it(name + ": from separate sources", function () {
        check(
          "r\ns",
          () => [...parseBody("if(a) b()"), ...parseBody("if(b) a()")],
          ["if(a) b()", "if(b) a()"],
        );
      });

      it(name + ": after a line comment", function () {
        check("x()", (body) => [...parseBody("a(); // comment"), ...body], [
          "a(); // comment",
          "x()",
        ]);
      });

      it(name + ": from different blocks on one line", function () {
        check(
          "if (x) {a()} else {b()}",
          ([{ consequent, alternate }]) => [
            ...consequent.body,
            ...alternate.body,
          ],
          ["a()", "b()"],
        );
      });

      it(name + ": moved before or after the last line", function () {
        check("a()\nb()", ([x, y]) => [y, x, ...parseBody("c()")], [
          "b()",
          "a()",
          "c()",
        ]);
      });

      it(name + ": in a class body", function () {
        const members = (source: string) => parseBody(source)[0].body.body;
        check(
          "class A {}",
          (body) => {
            body[0].body.body = [
              ...members("class B { a() {} }"),
              ...members("class C { b() {} }"),
            ];
            return body;
          },
          ["class A {", "  a() {}", "  b() {}", "}"],
        );
      });

      it(name + ": but not if they already shared a line", function () {
        check(
          "function f() {}function g() {}",
          (body) => [...body, ...parseBody("h()")],
          ["function f() {}function g() {}", "h()"],
        );
      });
    });
  });

  // See issue #315.
  it("uses tabs for the first statement of a reprinted block", function () {
    const options = { tabWidth: 4, useTabs: true };
    const ast = parse(
      ["function f() {", "\tif (a) {", "\t\tx;", "\t}", "}"].join(eol),
      options,
    );
    ast.program.body[0].body.body[0].consequent.body.push(
      b.expressionStatement(b.identifier("y")),
    );
    assert.strictEqual(
      new Printer(options).print(ast).code,
      ["function f() {", "\tif (a) {", "\t\tx;", "\t\ty;", "\t}", "}"].join(
        eol,
      ),
    );
  });

  it("pretty-prints nested blocks with tabs only", function () {
    const ast = parse("function f() { if (a) { b(); } }");
    assert.strictEqual(
      new Printer({ tabWidth: 4, useTabs: true }).printGenerically(ast).code,
      ["function f() {", "\tif (a) {", "\t\tb();", "\t}", "}"].join(eol),
    );
  });
});
