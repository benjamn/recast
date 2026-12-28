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
