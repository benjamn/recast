import assert from "assert";
import * as recast from "../main";
import * as types from "ast-types";
const n = types.namedTypes;
const b = types.builders;
import { getReprinter, Patcher } from "../lib/patcher";
import { fromString } from "../lib/lines";
import { parse } from "../lib/parser";
import * as flowParser from "../parsers/flow";
import FastPath from "../lib/fast-path";
import { EOL as eol } from "os";

const code = [
  "// file comment",
  "exports.foo({",
  "    // some comment",
  "    bar: 42,",
  "    baz: this",
  "});",
];

function loc(sl: number, sc: number, el: number, ec: number) {
  return {
    start: { line: sl, column: sc },
    end: { line: el, column: ec },
  };
}

describe("patcher", function () {
  it("Patcher", function () {
    let lines = fromString(code.join(eol)),
      patcher = new Patcher(lines),
      selfLoc = loc(5, 9, 5, 13);

    assert.strictEqual(patcher.get(selfLoc).toString(), "this");

    patcher.replace(selfLoc, "self");

    assert.strictEqual(patcher.get(selfLoc).toString(), "self");

    const got = patcher.get().toString();
    assert.strictEqual(got, code.join(eol).replace("this", "self"));

    // Make sure comments are preserved.
    assert.ok(got.indexOf("// some") >= 0);

    const oyezLoc = loc(2, 12, 6, 1),
      beforeOyez = patcher.get(oyezLoc).toString();
    assert.strictEqual(beforeOyez.indexOf("exports"), -1);
    assert.ok(beforeOyez.indexOf("comment") >= 0);

    patcher.replace(oyezLoc, "oyez");

    assert.strictEqual(
      patcher.get().toString(),
      ["// file comment", "exports.foo(oyez);"].join(eol),
    );

    // "Reset" the patcher.
    patcher = new Patcher(lines);
    patcher.replace(oyezLoc, "oyez");
    patcher.replace(selfLoc, "self");

    assert.strictEqual(
      patcher.get().toString(),
      ["// file comment", "exports.foo(oyez);"].join(eol),
    );
  });

  const trickyCode = [
    "    function",
    "      foo(bar,",
    "  baz) {",
    "        qux();",
    "    }",
  ].join(eol);

  it("GetIndent", function () {
    function check(indent: number) {
      const lines = fromString(trickyCode).indent(indent);
      const file = parse(lines.toString());
      const reprinter = FastPath.from(file).call(
        (bodyPath) => getReprinter(bodyPath)!,
        "program",
        "body",
        0,
        "body",
      );

      const reprintedLines = reprinter(function () {
        assert.ok(false, "should not have called print function");
      });

      assert.strictEqual(reprintedLines.length, 3);
      assert.strictEqual(reprintedLines.getIndentAt(1), 0);
      assert.strictEqual(reprintedLines.getIndentAt(2), 4);
      assert.strictEqual(reprintedLines.getIndentAt(3), 0);
      assert.strictEqual(
        reprintedLines.toString(),
        ["{", "    qux();", "}"].join(eol),
      );
    }

    for (let indent = -4; indent <= 4; ++indent) {
      check(indent);
    }
  });

  it("indents nodes in a chain like the line they start on", function () {
    const code = [
      "  object",
      '      .state("map", {',
      '          foo: "bar"',
      "      })",
      "      .then(callback);",
    ];

    const parseChain = () => {
      const file = parse(code.join(eol));
      const then = file.program.body[0].expression;
      return { file, then, state: then.callee.object };
    };

    // Reprint a node that spans several lines.
    const changed = parseChain();
    changed.state.arguments[1].properties.push(
      b.property("init", b.identifier("baz"), b.literal(1)),
    );
    assert.strictEqual(
      recast.print(changed.file).code,
      [
        "  object",
        '      .state("map", {',
        '          foo: "bar",',
        "          baz: 1",
        "      })",
        "      .then(callback);",
      ].join(eol),
    );

    // Replace a node on a single line with one that spans several lines.
    const replaced = parseChain();
    replaced.then.arguments[0] = b.functionExpression(
      null,
      [],
      b.blockStatement([b.returnStatement(null)]),
    );
    assert.strictEqual(
      recast.print(replaced.file).code,
      [
        ...code.slice(0, 4),
        "      .then(function() {",
        "          return;",
        "      });",
      ].join(eol),
    );

    // Reuse the arguments of a call that is itself reprinted.
    const extended = parseChain();
    extended.state.arguments.push(b.identifier("baz"));
    assert.strictEqual(
      recast.print(extended.file).code,
      [...code.slice(0, 3), "      }, baz)", "      .then(callback);"].join(
        eol,
      ),
    );

    // The same for a call inside of a node that is indented like its line.
    const nested = parse(
      [
        "promise",
        "    .then(() => object",
        "        .state({",
        "            foo: 1",
        "        }));",
      ].join(eol),
    );
    nested.program.body[0].expression.arguments[0].body.arguments.push(
      b.identifier("baz"),
    );
    assert.strictEqual(
      recast.print(nested).code,
      [
        "promise",
        "    .then(() => object",
        "        .state({",
        "            foo: 1",
        "        }, baz));",
      ].join(eol),
    );
  });

  it("strips the indentation of nodes moved out of a chain", function () {
    const work = ["    .then(function() {", "        work();", "    });"];
    const move = (from: any, to: any) => {
      to.expression.arguments[0] = from.expression.arguments[0];
    };

    // Between files.
    const source = parse(["source", ...work].join(eol));
    const target = parse(["target", "    .then(callback);"].join(eol));
    move(source.program.body[0], target.program.body[0]);
    assert.strictEqual(
      recast.print(target).code,
      ["target", ...work].join(eol),
    );

    // Between statements, also when the target is not in a chain.
    const file = parse(
      ["source", ...work, "a", "    .then(b);", "c(d);"].join(eol),
    );
    const [from, chain, call] = file.program.body;
    move(from, chain);
    move(from, call);
    assert.strictEqual(
      recast.print(file).code,
      [
        "source",
        ...work,
        "a",
        ...work,
        "c(function() {",
        "    work();",
        "});",
      ].join(eol),
    );

    // From the middle of a line that does not continue a chain.
    const wrapped = parse(
      [
        "source(a,",
        "    b, function() {",
        "        work();",
        "    });",
        "target",
        "    .then(callback);",
      ].join(eol),
    );
    const [wrappedCall, wrappedTarget] = wrapped.program.body;
    wrappedTarget.expression.arguments[0] = wrappedCall.expression.arguments[2];
    assert.strictEqual(
      recast.print(wrapped).code.split(eol).slice(4).join(eol),
      ["target", ...work].join(eol),
    );

    // The same callback, changed and printed by itself or in place.
    const appended = parse(
      ["source(a,", "    b, function() {", "        work();", "    });"].join(
        eol,
      ),
    );
    const last = appended.program.body[0].expression.arguments[2];
    last.body.body.push(b.returnStatement(null));
    assert.strictEqual(
      recast.print(last, { tabWidth: 4 }).code,
      ["function() {", "    work();", "    return;", "}"].join(eol),
    );
    assert.strictEqual(
      recast.print(appended, { tabWidth: 4 }).code,
      [
        "source(a,",
        "    b, function() {",
        "        work();",
        "        return;",
        "    });",
      ].join(eol),
    );

    // Printed by itself, unchanged and changed.
    const chained = parse(["source", ...work].join(eol));
    const callback = chained.program.body[0].expression.arguments[0];
    assert.strictEqual(
      recast.print(callback).code,
      ["function() {", "    work();", "}"].join(eol),
    );
    callback.body.body = [b.returnStatement(null)];
    assert.strictEqual(
      recast.print(callback, { tabWidth: 4 }).code,
      ["function() {", "    return;", "}"].join(eol),
    );
  });

  it("keeps the indentation of comments in reprinted nodes", function () {
    const ast = parse(
      ["const x = { /* comment", "               more */", "  a: 1", "};"].join(
        eol,
      ),
    );
    ast.program.body[0].declarations[0].init.properties.push(
      b.property("init", b.identifier("b"), b.literal(2)),
    );
    assert.strictEqual(
      recast.print(ast, { tabWidth: 2 }).code,
      [
        "const x = {",
        "  /* comment",
        "     more */",
        "  a: 1,",
        "",
        "  b: 2",
        "};",
      ].join(eol),
    );
  });

  it("does not indent bodies like the end of a wrapped header", function () {
    const check = (lines: string[], expected: string[], parser?: any) => {
      const ast = parse(lines.join(eol), parser && { parser });
      recast.visit(ast, {
        visitBlockStatement(path) {
          path.node.body.push(b.returnStatement(null));
          return false;
        },
        visitObjectExpression(path) {
          path.node.properties.push(
            b.property("init", b.identifier("a"), b.literal(1)),
          );
          return false;
        },
        visitTSModuleBlock(path) {
          path.node.body.push(b.returnStatement(null));
          return false;
        },
        visitObjectTypeAnnotation(path) {
          path.node.properties.push(
            b.objectTypeProperty(
              b.identifier("a"),
              b.numberTypeAnnotation(),
              false,
            ),
          );
          return false;
        },
      });
      assert.strictEqual(
        recast.print(ast, { tabWidth: 4 }).code,
        expected.join(eol),
      );
    };

    check(
      ["function foo(", "    bar) {}"],
      ["function foo(", "    bar) {", "    return;", "}"],
    );
    check(
      ["if (a &&", "    b) foo({});"],
      ["if (a &&", "    b) foo({", "    a: 1", "});"],
    );
    check(
      ["foo = (a,", "    b) => ({});"],
      ["foo = (a,", "    b) => ({", "    a: 1", "});"],
    );
    check(
      ["class A extends", "    B { foo() {} }"],
      ["class A extends", "    B { foo() {", "    return;", "} }"],
    );

    check(
      ["if (a &&", "    b", "    ) {}"],
      ["if (a &&", "    b", "    ) {", "    return;", "}"],
    );
    check(
      ["if (a", "    .b) foo({});"],
      ["if (a", "    .b) foo({", "    a: 1", "});"],
    );

    const typescript = require("../parsers/typescript");
    check(
      ["const f = <T extends", "    object>() => ({});"],
      ["const f = <T extends", "    object>() => ({", "    a: 1", "});"],
      typescript,
    );
    check(
      ["namespace A", "    .B {}"],
      ["namespace A", "    .B {", "    return;", "}"],
      typescript,
    );
    check(
      ["interface A extends", "    B { b: number }"],
      [
        "interface A extends",
        "    B {",
        "    b: number,",
        "    a: number,",
        "}",
      ],
      require("../parsers/flow"),
    );

    check(
      ["if (a &&", "    b", "    ) var x = {};"],
      ["if (a &&", "    b", "    ) var x = {", "    a: 1", "};"],
    );

    check(
      ["switch (a", "    ) { case 1: foo({}); }"],
      ["switch (a", "    ) { case 1: foo({", "    a: 1", "}); }"],
    );

    // The brackets in a string or template do not count.
    check(
      ["foo", "    .bar(')', `)${a})`, {});"],
      ["foo", "    .bar(')', `)${a})`, {", "        a: 1", "    });"],
    );

    // This line starts with the bracket, so its indentation is the right one.
    check(
      ["foo", "    .bar({", "        b: 2", "    }, function() {});"],
      [
        "foo",
        "    .bar({",
        "        b: 2,",
        "        a: 1",
        "    }, function() {",
        "        return;",
        "    });",
      ],
    );
    check(
      ["foo", "    .bar({", "        b: 2", "    } ).then(() => {});"],
      [
        "foo",
        "    .bar({",
        "        b: 2,",
        "        a: 1",
        "    } ).then(() => {",
        "        return;",
        "    });",
      ],
    );
  });

  it("should patch return/throw/etc. arguments correctly", function () {
    const strAST = parse('return"foo"');
    const returnStmt = strAST.program.body[0];
    n.ReturnStatement.assert(returnStmt);
    assert.strictEqual(recast.print(strAST).code, 'return"foo"');

    returnStmt.argument = b.literal(null);
    assert.strictEqual(
      recast.print(strAST).code,
      "return null;", // Instead of returnnull.
    );

    const arrAST = parse("throw[1,2,3]");
    const throwStmt = arrAST.program.body[0];
    n.ThrowStatement.assert(throwStmt);
    assert.strictEqual(recast.print(arrAST).code, "throw[1,2,3]");

    throwStmt.argument = b.literal(false);
    assert.strictEqual(
      recast.print(arrAST).code,
      "throw false", // Instead of throwfalse.
    );

    const inAST = parse('"foo"in bar');
    const inExpr = inAST.program.body[0].expression;

    n.BinaryExpression.assert(inExpr);
    assert.strictEqual(inExpr.operator, "in");

    n.Literal.assert(inExpr.left);
    assert.strictEqual(inExpr.left.value, "foo");

    assert.strictEqual(recast.print(inAST).code, '"foo"in bar');

    inExpr.left = b.identifier("x");
    assert.strictEqual(
      recast.print(inAST).code,
      "x in bar", // Instead of xin bar.
    );
  });

  it("should separate Unicode identifiers from adjacent keywords", function () {
    for (const name of ["π", "𝑥", "e\u0301"]) {
      const typeAST = parse('typeof"x"');
      const unary = typeAST.program.body[0].expression;
      n.UnaryExpression.assert(unary);
      unary.argument = b.identifier(name);
      assert.strictEqual(recast.print(typeAST).code, "typeof " + name);

      const inAST = parse('"x"in obj');
      const binary = inAST.program.body[0].expression;
      n.BinaryExpression.assert(binary);
      binary.left = b.identifier(name);
      assert.strictEqual(recast.print(inAST).code, name + " in obj");
    }
  });

  it("should not fuse a reprinted node with an adjacent + or -", function () {
    const cases: [string, (expr: any) => void, string][] = [
      [
        "x = -y;",
        (expr) =>
          (expr.right.argument = b.unaryExpression("-", b.identifier("z"))),
        "x = - -z;", // Instead of --z, a decrement.
      ],
      [
        "x = +y;",
        (expr) =>
          (expr.right.argument = b.updateExpression(
            "++",
            b.identifier("z"),
            true,
          )),
        "x = + ++z;", // Instead of +++z, a syntax error.
      ],
      [
        "x = a-y;",
        (expr) =>
          (expr.right.right = b.unaryExpression("-", b.identifier("z"))),
        "x = a- -z;",
      ],
      [
        "x = -y;",
        (expr) =>
          (expr.right.argument = b.unaryExpression("+", b.identifier("z"))),
        "x = -+z;",
      ],
      [
        "x = !y;",
        (expr) =>
          (expr.right.argument = b.unaryExpression("!", b.identifier("z"))),
        "x = !!z;",
      ],
    ];

    for (const [code, change, expected] of cases) {
      const ast = parse(code);
      change(ast.program.body[0].expression);
      assert.strictEqual(recast.print(ast).code, expected);
    }
  });

  ["esprima", "acorn", "babel", "typescript", "flow"].forEach(
    function (parserName) {
      it(
        "should not add spaces inside template literals with " + parserName,
        function () {
          const parser = require(`../parsers/${parserName}`);
          const cases: [string, string[], string][] = [
            // The text before ${ used to get a trailing space whenever it
            // ended with an identifier character.
            ["x = `item-${i}`;", ["item_", ""], "x = `item_${i}`;"],
            ["x = `${i}-${j}`;", ["a", "b", "c"], "x = `a${i}b${j}c`;"],
            ["x = tag`-${i}`;", ["$", ""], "x = tag`$${i}`;"],
            ["x = `-\n-${i}`;", ["a\n  b", ""], "x = `a\n  b${i}`;"],
          ];

          for (const [code, quasis, expected] of cases) {
            const ast = recast.parse(code, { parser });
            recast.visit(ast, {
              visitTemplateLiteral(path) {
                path.node.quasis.forEach((quasi, i) => {
                  quasi.value = { raw: quasis[i], cooked: quasis[i] };
                });
                return false;
              },
            });
            assert.strictEqual(
              recast.print(ast, { lineTerminator: "\n" }).code,
              expected,
            );
          }
        },
      );
    },
  );

  it("should not add spaces to the beginnings of lines", function () {
    const twoLineCode = [
      "return", // Because of ASI rules, these two lines will
      "xxx", // parse as separate statements.
    ].join(eol);

    const twoLineAST = parse(twoLineCode);

    assert.strictEqual(twoLineAST.program.body.length, 2);
    const xxx = twoLineAST.program.body[1];
    n.ExpressionStatement.assert(xxx);
    n.Identifier.assert(xxx.expression);
    assert.strictEqual(xxx.expression.name, "xxx");

    assert.strictEqual(recast.print(twoLineAST).code, twoLineCode);

    xxx.expression = b.identifier("expression");

    const withExpression = recast.print(twoLineAST).code;
    assert.strictEqual(
      withExpression,
      [
        "return",
        "expression", // The key is that no space should be added to the
        // beginning of this line.
      ].join(eol),
    );

    twoLineAST.program.body[1] = b.expressionStatement(
      b.callExpression(b.identifier("foo"), []),
    );

    const withFooCall = recast.print(twoLineAST).code;
    assert.strictEqual(withFooCall, ["return", "foo()"].join(eol));
  });

  it("should handle function", () => {
    const strAST = parse("type T = number => string;", { parser: flowParser });
    const typeAliasStatement = strAST.program.body[0];
    n.TypeAlias.assert(typeAliasStatement);
    assert.strictEqual(recast.print(strAST).code, "type T = number => string;");

    const functionTypeAnnotation = typeAliasStatement.right;
    n.FunctionTypeAnnotation.assert(functionTypeAnnotation);

    functionTypeAnnotation.params[0].optional = true;
    functionTypeAnnotation.params[0].name = b.identifier("_");
    assert.strictEqual(
      recast.print(strAST, { tabWidth: 2 }).code,
      "type T = (_?: number) => string;",
    );
  });

  it("notices a change to a property that wasn't enumerable", () => {
    const parser = {
      parse(source: string) {
        const ast = require("../parsers/esprima").parse(source);
        const { expression } = ast.body[0];
        Object.defineProperty(expression, "name", { enumerable: false });
        return ast;
      },
    };
    const ast = recast.parse("a;", { parser });
    ast.program.body[0].expression.name = "b";
    assert.strictEqual(recast.print(ast).code, "b;");
  });
});

describe("parentheses of arrow function parameters", function () {
  ["babel", "flow", "typescript"].forEach(function (parserName) {
    const parser = require("../parsers/" + parserName);

    function check(input: string, edit: (fn: any) => void, expected: string) {
      const ast = recast.parse(input, { parser });
      types.visit(ast, {
        visitArrowFunctionExpression(path) {
          edit(path.node);
          return false;
        },
      });

      const { code } = recast.print(ast);
      assert.strictEqual(code, expected);
      types.astNodesAreEquivalent.assert(
        recast.parse(code, { parser }).program,
        ast.program,
      );
    }

    function addType({ params: [param] }: any) {
      const Props = b.identifier("Props");
      param.typeAnnotation =
        parserName === "typescript"
          ? b.tsTypeAnnotation(b.tsTypeReference(Props))
          : b.typeAnnotation(b.genericTypeAnnotation(Props, null));
    }

    // https://github.com/benjamn/recast/issues/264
    it(parserName + " adds them when the parameter gets a type", function () {
      check(
        "const f = props => { /* keep */ };",
        addType,
        "const f = (props: Props) => { /* keep */ };",
      );
      check(
        "list.map(async a => a, b);",
        addType,
        "list.map(async (a: Props) => a, b);",
      );
    });

    it(parserName + " leaves existing ones alone", function () {
      check(
        "const f = ( props )  =>  0;",
        addType,
        "const f = ( props: Props )  =>  0;",
      );
      check(
        "export default ( props )  =>  0;",
        addType,
        "export default ( props: Props )  =>  0;",
      );
    });

    it(
      parserName + " adds them around a comment that breaks the line",
      function () {
        function makeAsync(fn: any) {
          fn.async = true;
        }

        check(
          ["const load = id => // cached", "  fetch(id);"].join(eol),
          makeAsync,
          [
            "const load = async (",
            "  // cached",
            "  id",
            ") => fetch(id);",
          ].join(eol),
        );
        check(
          ["load((", "  id", "  /* unused */", ") => 0);"].join(eol),
          makeAsync,
          ["load(async (", "  id", "  /* unused */", ") => 0);"].join(eol),
        );
        check(
          "const load = async id => fetch(id);",
          ({ params: [param] }) => {
            param.comments = [b.commentLine(" cached", true)];
          },
          [
            "const load = async (",
            "  // cached",
            "  id",
            ") => fetch(id);",
          ].join(eol),
        );
        check(
          "const load = id /* cached */ => fetch(id);",
          makeAsync,
          "const load = async id /* cached */ => fetch(id);",
        );
        check(
          "load(async id /* cached */ => id);",
          ({ params: [param] }) => {
            param.comments[0].value = " cached\n ";
          },
          ["load(async (", "  id /* cached", "   */", ") => id);"].join(eol),
        );
        check(
          "load(async id /* cached */ => id);",
          ({ params: [param] }) => {
            param.comments.unshift(b.commentLine(" cached", true));
          },
          [
            "load(async (",
            "  // cached",
            "  id /* cached */",
            ") => id);",
          ].join(eol),
        );
        check(
          "load(async /* cached */ id => id);",
          ({ params: [param] }) => {
            // A copy of the comment, as made by a codemod.
            const { type, value, leading, trailing } = param.comments[0];
            param.comments = [{ type, value, leading, trailing }];
          },
          ["load(async (", "  /* cached */", "  id", ") => id);"].join(eol),
        );
      },
    );
  });
});

describe("exporting a class with decorators", function () {
  function check(parserName: string, code: string, expected: string) {
    const parser = require("../parsers/" + parserName);
    const parse = () => recast.parse(code, { parser });

    const named = parse();
    named.program.body[0] = b.exportNamedDeclaration(named.program.body[0]);
    assert.strictEqual(recast.print(named).code, expected);

    const byDefault = parse();
    byDefault.program.body[0] = b.exportDefaultDeclaration(
      byDefault.program.body[0],
    );
    assert.strictEqual(
      recast.print(byDefault).code,
      expected.replace("export", "export default"),
    );
  }

  ["babel", "babel-ts", "typescript"].forEach(function (parserName) {
    it(parserName + " prints the decorators once", function () {
      check(
        parserName,
        "@a\nclass A\n  extends B {\n  c = 1\n}",
        "@a\nexport class A\n  extends B {\n  c = 1\n}",
      );
      check(
        parserName,
        "@a @b({ c: 1 }) class A {}",
        "@a\n@b({ c: 1 })\nexport class A {}",
      );
    });

    it(parserName + " prints the comments of the decorators once", function () {
      check(
        parserName,
        "@a(/* 1 */ b)\n/* 2 */\n@c /* 3 */\nclass /* 4 */ A {}",
        "@a(/* 1 */ b)\n/* 2 */\n@c /* 3 */\nexport class /* 4 */ A {}",
      );
    });

    it(parserName + " prints a replaced decorator once", function () {
      const parser = require("../parsers/" + parserName);
      const ast = recast.parse("@a\n@b\nclass A {}", { parser });
      const [node] = ast.program.body;
      node.decorators[0] = b.decorator(b.identifier("c"));
      ast.program.body[0] = b.exportNamedDeclaration(node);
      assert.strictEqual(recast.print(ast).code, "@c\n@b\nexport class A {}");
    });
  });

  it("keeps `abstract` between comments", function () {
    check(
      "typescript",
      "@a /* 1 */\nabstract /* 2 */ class A {}",
      "@a /* 1 */ /* 2 */\nexport abstract class A {}",
    );
  });

  ["babel-ts", "typescript"].forEach(function (parserName) {
    it(parserName + " keeps `abstract` apart from `class`", function () {
      check(
        parserName,
        "@a\nabstract/* 1 */ class A {}",
        "@a/* 1 */\nexport abstract class A {}",
      );
      check(
        parserName,
        "@a\nabstract/* 1 */class A {}",
        "@a/* 1 */\nexport abstract class A {}",
      );
      check(parserName, "@a/* 1 */class A {}", "@a/* 1 */\nexport class A {}");
    });
  });
});

describe("import specifier aliases", function () {
  it("reprints an alias added to an existing specifier", function () {
    const ast = recast.parse('import { load, untouched } from "mod";');
    ast.program.body[0].specifiers[0].local = b.identifier("messages");
    assert.strictEqual(
      recast.print(ast).code,
      'import { load as messages, untouched } from "mod";',
    );
  });

  it("keeps comments and neighboring import formatting", function () {
    const ast = recast.parse(
      'import { /* keep */ foo,   untouched } from "mod";',
    );
    const specifier = ast.program.body[0].specifiers[0];
    specifier.imported = b.identifier("load");
    specifier.local = b.identifier("messages");
    assert.strictEqual(
      recast.print(ast).code,
      'import { /* keep */ load as messages,   untouched } from "mod";',
    );
  });

  ["esprima", "babel", "typescript"].forEach(function (parserName) {
    const parser = require("../parsers/" + parserName);

    [false, true].forEach(function (originalAliased) {
      [false, true].forEach(function (replacementAliased) {
        it(
          parserName +
            " changes alias syntax from " +
            originalAliased +
            " to " +
            replacementAliased,
          function () {
            const source =
              "import { foo" +
              (originalAliased ? " as bar" : "") +
              ', untouched } from "mod";';
            const ast = recast.parse(source, { parser });
            const imported = "load";
            const local = replacementAliased ? "$loadMessages$" : imported;
            ast.program.body[0].specifiers[0] = b.importSpecifier(
              b.identifier(imported),
              b.identifier(local),
            );
            const expected =
              "import { load" +
              (replacementAliased ? " as " + local : "") +
              ', untouched } from "mod";';
            const output = recast.print(ast).code;
            assert.strictEqual(output, expected);
            types.astNodesAreEquivalent.assert(
              recast.parse(output, { parser }).program,
              ast.program,
            );
          },
        );
      });
    });
  });
});

describe("sibling children with shared source ranges", function () {
  ["esprima", "acorn", "babel", "typescript", "flow"].forEach(
    function (parserName) {
      const parser = require("../parsers/" + parserName);

      function check(
        source: string,
        mutate: (body: any[]) => void,
        expected: string,
      ) {
        const ast = recast.parse(source, { parser });
        mutate(ast.program.body);
        const output = recast.print(ast).code;
        assert.strictEqual(output, expected);
        types.astNodesAreEquivalent.assert(
          recast.parse(output, { parser }).program,
          ast.program,
        );
      }

      it(
        parserName + " renames an unaliased import's local in place",
        function () {
          check(
            'import { foo, x } from "m";',
            (body) => {
              body[0].specifiers[0].local.name = "bar";
            },
            'import { foo as bar, x } from "m";',
          );
        },
      );

      it(parserName + " removes an import alias in place", function () {
        check(
          'import { foo as bar, x } from "m";',
          (body) => {
            body[0].specifiers[0].local.name = "foo";
          },
          'import { foo, x } from "m";',
        );
      });

      it(parserName + " adds an export alias", function () {
        check(
          "var foo, x;\nexport { foo, x };",
          (body) => {
            body[1].specifiers[0].exported = b.identifier("bar");
          },
          "var foo, x;\nexport { foo as bar, x };",
        );
      });

      it(parserName + " renames an unaliased export in place", function () {
        check(
          'export { foo, x } from "m";',
          (body) => {
            body[0].specifiers[0].exported.name = "bar";
          },
          'export { foo as bar, x } from "m";',
        );
      });

      it(parserName + " removes an export alias", function () {
        check(
          "var foo, x;\nexport { foo as bar, x };",
          (body) => {
            body[1].specifiers[0].exported = b.identifier("foo");
          },
          "var foo, x;\nexport { foo, x };",
        );
      });

      it(
        parserName + " renames a shorthand property value in place",
        function () {
          // Leave .shorthand alone (as most codemods do), so the reparsed
          // AST is not equivalent; only the printed code is checked.
          const ast = recast.parse("({ foo, x });", { parser });
          ast.program.body[0].expression.properties[0].value.name = "bar";
          assert.strictEqual(recast.print(ast).code, "({ foo: bar, x });");
        },
      );

      it(parserName + " renames a shorthand property key", function () {
        const ast = recast.parse("({ foo, x });", { parser });
        ast.program.body[0].expression.properties[0].key.name = "bar";
        assert.strictEqual(recast.print(ast).code, "({ bar: foo, x });");
      });

      it(
        parserName + " expands a shorthand property made computed",
        function () {
          const ast = recast.parse("({ foo, x });", { parser });
          ast.program.body[0].expression.properties[0].computed = true;
          assert.strictEqual(recast.print(ast).code, "({ [foo]: foo, x });");
        },
      );

      it(
        parserName + " keeps a computed key with a default value",
        function () {
          const ast = recast.parse("({ foo = 1, x } = y);", { parser });
          ast.program.body[0].expression.left.properties[0].computed = true;
          assert.strictEqual(
            recast.print(ast).code,
            "({ [foo]: foo = 1, x } = y);",
          );
        },
      );

      it(
        parserName + " renames a shorthand property with a default value",
        function () {
          const code = "const { foo = 1, x } = y;";
          const parsePattern = () => {
            const ast = recast.parse(code, { parser });
            return { ast, pattern: ast.program.body[0].declarations[0].id };
          };

          const value = parsePattern();
          value.pattern.properties[0].value.left.name = "bar";
          assert.strictEqual(
            recast.print(value.ast).code,
            "const { foo: bar = 1, x } = y;",
          );

          const key = parsePattern();
          key.pattern.properties[0].key.name = "bar";
          assert.strictEqual(
            recast.print(key.ast).code,
            "const { bar: foo = 1, x } = y;",
          );
        },
      );
    },
  );
});

describe("new expressions without arguments", function () {
  ["esprima", "acorn", "babel", "typescript", "flow"].forEach(
    function (parserName) {
      const parser = require("../parsers/" + parserName);
      const id = b.identifier("b");

      function check(
        source: string,
        wrap: (node: any) => any,
        expected: string,
      ) {
        const ast = recast.parse(source, { parser });
        const statement = ast.program.body[0];
        statement.expression = wrap(statement.expression);
        assert.strictEqual(recast.print(ast).code, expected);
      }

      it(parserName + " adds the arguments when needed", function () {
        const template = b.templateLiteral(
          [b.templateElement({ cooked: "b", raw: "b" }, true)],
          [],
        );
        check("new A;", (n) => b.memberExpression(n, id), "new A().b;");
        check("new A.c;", (n) => b.memberExpression(n, id), "new A.c().b;");
        check("new (a());", (n) => b.memberExpression(n, id), "new (a())().b;");
        check("new A;", (n) => b.callExpression(n, [id]), "new A()(b);");
        check(
          "new new A();",
          (n) => b.memberExpression(n, id),
          "new new A()().b;",
        );
        check(
          "new new A;",
          (n) => b.newExpression(n.callee, [id]),
          "new new A()(b);",
        );
        check(
          "new A;",
          (n) => b.taggedTemplateExpression(n, template),
          "new A()`b`;",
        );
      });

      it(parserName + " keeps the source otherwise", function () {
        check("new A;", (n) => b.callExpression(id, [n]), "b(new A);");
        check("new A( );", (n) => b.memberExpression(n, id), "new A( ).b;");
        check("new new A;", (n) => n, "new new A;");
        check(
          "new new A().c;",
          (n) =>
            Object.assign(n, {
              callee: Object.assign(n.callee, { property: id }),
            }),
          "new new A().b;",
        );
        check(
          "(new A).c;",
          (n) => Object.assign(n, { property: id }),
          "(new A).b;",
        );
      });
    },
  );

  it("adds the arguments before type arguments", function () {
    const parser = require("../parsers/typescript");
    const ast = recast.parse("new A;", { parser });
    const statement = ast.program.body[0];
    statement.expression = b.tsInstantiationExpression(
      statement.expression,
      b.tsTypeParameterInstantiation([b.tsStringKeyword()]),
    );
    assert.strictEqual(recast.print(ast).code, "new A()<string>;");
  });
});

describe("kind of variable declarations", function () {
  function setKind(
    source: string,
    kind: any,
    parser: any,
    editDeclaration?: (declaration: any) => void,
  ) {
    const ast = recast.parse(source, { parser });
    types.visit(ast, {
      visitVariableDeclaration({ node }) {
        node.kind = kind;
        editDeclaration?.(node);
        return false;
      },
    });
    const output = recast.print(ast).code;
    types.astNodesAreEquivalent.assert(
      recast.parse(output, { parser }).program,
      ast.program,
    );
    return output;
  }

  for (const parserName of [
    "esprima",
    "acorn",
    "babel",
    "typescript",
    "flow",
  ]) {
    const parser = require("../parsers/" + parserName);

    it(parserName + " keeps the formatting and comments", function () {
      for (const rest of [
        " a = 1,\n    b = 2,\n    c = 3;",
        " a = 1, // a\n    b = 2;",
        " // a\n  a = 1",
        "/* a */a=[1,2 ,3],b=a",
        "\ta = 1\t,\n\tb = 2",
        "{a,b}={a:1,  b : 2}",
        " f = function (x) {\n   return  x\n}",
      ]) {
        for (const [before, after] of [
          ["", ""],
          ["/* b */ ", "\n\n;[1].map( f )"],
          ["export ", ""],
          ["if (x) {\n     ", "\n}"],
        ]) {
          for (const kind of ["let", "const"] as const) {
            assert.strictEqual(
              setKind(before + "var" + rest + after, kind, parser),
              before + kind + rest + after,
            );
          }
        }
      }
    });

    it(parserName + " adds no parentheses", function () {
      assert.strictEqual(
        setKind("var a = [...b ? c : d]", "let", parser),
        "let a = [...b ? c : d]",
      );
    });

    it(parserName + " keeps the formatting of loop heads", function () {
      for (const rest of [
        " i=0,n = 3;i<n;i++) {}",
        " k  in x) {}",
        " v  of x) {}",
      ]) {
        assert.strictEqual(
          setKind("for (var" + rest, "let", parser),
          "for (let" + rest,
        );
      }
    });

    it(parserName + " moves declarations into and out of loops", function () {
      for (const [source, expected] of [
        ["var i=0;\nfor (;i<3;i++) {}", "for (let i=0; i<3; i++) {}"],
        ["var k;\nfor (k in x) {}", "for (let k in x) {}"],
        ["var v;\nfor (v of x) {}", "for (let v of x) {}"],
      ]) {
        const ast = recast.parse(source, { parser });
        const [declaration, loop] = ast.program.body;
        declaration.kind = "let";
        loop[loop.type === "ForStatement" ? "init" : "left"] = declaration;
        ast.program.body.shift();
        assert.strictEqual(recast.print(ast).code, expected);
      }

      const ast = recast.parse("for (/* a */ var i=0;;) {}\n(b)", { parser });
      const { init } = ast.program.body[0];
      init.kind = "let";
      ast.program.body[0] = init;
      assert.strictEqual(recast.print(ast).code, "/* a */ let i=0;\n(b)");
    });

    it(parserName + " patches a new kind and a new value", function () {
      assert.strictEqual(
        setKind("var a = 1,\n    b=2", "const", parser, (declaration) => {
          declaration.declarations[1].init = b.identifier("c");
        }),
        "const a = 1,\n    b=c",
      );
    });

    it(parserName + " reprints a declaration with a new variable", function () {
      assert.strictEqual(
        setKind("var a=1,b=2", "let", parser, (declaration) => {
          declaration.declarations.push(
            b.variableDeclarator(b.identifier("c")),
          );
        }),
        "let a=1, b=2, c;",
      );
    });
  }

  it("keeps the declare keyword", function () {
    assert.strictEqual(
      setKind(
        "declare  var a: A,\n  b: B",
        "let",
        require("../parsers/typescript"),
      ),
      "declare  let a: A,\n  b: B",
    );
  });

  it("changes using declarations", function () {
    const parser = require("../parsers/babel");
    const source = "async () => {\n  const a=b,  c = d;\n}";
    const using = source.replace("const", "using");
    const awaitUsing = source.replace("const", "await using");
    assert.strictEqual(setKind(source, "using", parser), using);
    assert.strictEqual(setKind(source, "await using", parser), awaitUsing);
    assert.strictEqual(setKind(using, "const", parser), source);
    assert.strictEqual(
      setKind(awaitUsing, "const", parser),
      "async () => {\n  const a=b, c = d;\n}",
    );

    // A line break after `using` would turn it into an identifier.
    for (const [before, after] of [
      ["async () => {\n  ", "a = b;\n}"],
      ["async () => {\n  for (", "a of b) {}\n}"],
    ]) {
      for (const kind of ["using", "await using"]) {
        assert.strictEqual(
          setKind(before + "const\n    " + after, kind, parser),
          before + kind + " " + after,
        );
      }
    }
  });
});

describe("functions of methods, getters and setters", function () {
  const parsers = {
    esprima: require("../parsers/esprima"),
    acorn: require("../parsers/acorn"),
    "flow-parser": {
      parse: (source: string) =>
        require("flow-parser").parse(source, {
          tokens: true,
          esproposal_decorators: true,
        }),
    },
  };

  function getMethod(ast: any) {
    const [statement] = ast.program.body;
    return (statement.body?.body || statement.expression.right.properties)[0];
  }

  function addParam(method: any) {
    method.value.params.push(b.identifier("x"));
  }

  function addDefaultValue({ value: { params } }: any) {
    params[0] = b.assignmentPattern(params[0], b.identifier("d"));
  }

  for (const [parserName, parser] of Object.entries(parsers)) {
    function check(
      source: string,
      edit: (method: any) => void,
      expected: string,
    ) {
      const ast = recast.parse(source, { parser });
      edit(getMethod(ast));
      const output = recast.print(ast).code;
      assert.strictEqual(output, expected);
      types.astNodesAreEquivalent.assert(
        recast.parse(output, { parser }).program,
        ast.program,
      );
    }

    it(parserName + " adds a parameter to a method", function () {
      for (const start of [
        "class A { foo(a",
        "class A { constructor(a",
        "class A { static async foo(a",
        "class A { *[foo](a",
        "x = { foo(a",
        "x = { async foo(a",
      ]) {
        check(start + ") { f( a ) } }", addParam, start + ", x) { f( a ) } }");
      }
    });

    it(parserName + " adds a default value to a setter", function () {
      for (const start of ["class A { set foo(a", "x = { set foo(a"]) {
        check(
          start + ") { f( a ) } }",
          addDefaultValue,
          start + " = d) { f( a ) } }",
        );
      }
    });

    it(parserName + " replaces the function of a getter", function () {
      for (const start of ["class A { get foo() ", "x = { get foo() "]) {
        check(
          start + "{ return  1 } }",
          (method) => {
            method.value = b.functionExpression(null, [], b.blockStatement([]));
          },
          start + "{} }",
        );
      }
    });

    it(parserName + " prints a moved function as an expression", function () {
      for (const source of [
        "class A { foo() { return  1 } }",
        "class A { get foo() { return  1 } }",
        "x = { get foo() { return  1 } }",
      ]) {
        const { value } = getMethod(recast.parse(source, { parser }));
        assert.strictEqual(
          recast.print(b.returnStatement(value)).code,
          "return function() { return  1 };",
        );
      }
    });
  }

  it("keeps decorators, types and comments", function () {
    for (const [source, expected] of [
      [
        "class A { @dec foo<T>(a: T): T { return  a } }",
        "class A { @dec\nfoo<T>(a: T, x): T { return  a } }",
      ],
      [
        "class A { foo /* b */ (a) /* c */ {} }",
        "class A { foo/* b */ (a, x) /* c */ {} }",
      ],
      [
        "class A { async foo( // b\n  a) {} }",
        "class A { async foo(\n  // b\n  a,\n  x\n) {} }",
      ],
    ]) {
      const ast = recast.parse(source, { parser: parsers["flow-parser"] });
      addParam(getMethod(ast));
      const { code } = recast.print(ast, { tabWidth: 2, lineTerminator: "\n" });
      assert.strictEqual(code, expected);
    }
  });
});
