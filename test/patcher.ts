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
import { Printer } from "../lib/printer";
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

describe("cast-parentheses", function () {
  ["esprima", "acorn", "babel", "babel-ts", "flow", "typescript"].forEach(
    function (parserName) {
      const parser = require("../parsers/" + parserName);
      const source =
        "function narrow(value, other) {\n" +
        "  return /** @type {number} */ (value);\n" +
        "}";

      function rename(code: string) {
        const ast = recast.parse(code, { parser });
        ast.program.body[0].body.body[0].argument.name = "other";
        return recast.print(ast).code;
      }

      function checkResult(output: string) {
        assert.strictEqual(
          new Function(output + "; return narrow(1, 7);")(),
          7,
        );
      }

      it(
        parserName + " preserves a cast when renaming its argument",
        function () {
          const output = rename(source);
          assert.match(output, /@type \{number\} \*\/\s*\(other\)/);
          checkResult(output);
        },
      );

      it(
        parserName + " preserves a cast when printing generically",
        function () {
          const output = recast.prettyPrint(
            recast.parse(source, { parser }),
          ).code;
          assert.match(output, /@type \{number\} \*\/\s*\(value\)/);
          assert.strictEqual(
            new Function(output + "; return narrow(7, 1);")(),
            7,
          );
        },
      );

      it(parserName + " preserves a cast around a changed object", function () {
        const ast = recast.parse(
          "function narrow(value, other) {\n" +
            "  return /** @type {Object} */ ({ enabled: isDef(value) });\n" +
            "}",
          { parser },
        );
        ast.program.body[0].body.body[0].argument.properties[0].value =
          b.identifier("other");
        const output = recast.print(ast).code;
        assert.match(output, /@type \{Object\} \*\/\s*\(\{/);
        assert.strictEqual(
          new Function(output + "; return narrow(1, 7).enabled;")(),
          7,
        );
      });

      it(parserName + " keeps comments on their side of a cast", function () {
        const output = rename(
          source.replace("(value)", "(/* inside */ value)"),
        );
        assert.match(
          output,
          /@type \{number\} \*\/\s*\(\/\* inside \*\/\s*other\)/,
        );
        checkResult(output);
      });

      it(
        parserName + " does not turn an inner comment into a cast",
        function () {
          const output = rename(
            source.replace(
              "/** @type {number} */ (value)",
              "(/** @type {number} */ value)",
            ),
          );
          assert.doesNotMatch(output, /@type \{number\} \*\/\s*\(/);
          checkResult(output);
        },
      );

      it(
        parserName + " protects a newly commented return from ASI",
        function () {
          const ast = recast.parse(
            "function narrow(value, other) { return other; }",
            { parser },
          );
          ast.program.body[0].body.body[0].argument.comments = [
            b.commentLine(" value", true, false),
          ];
          const output = recast.print(ast).code;
          checkResult(output);
          assert.match(output, /return \(/);
        },
      );
    },
  );
});

describe("JSDoc cast boundaries", function () {
  ["esprima", "acorn", "babel", "babel-ts", "flow", "typescript"].forEach(
    function (parserName) {
      const parser = require("../parsers/" + parserName);

      it(parserName + " keeps a for header distinct from a cast", function () {
        const ast = recast.parse(
          "for /** @type {number} */ ((value); false; ) {}",
          { parser },
        );
        assert.strictEqual(
          recast.prettyPrint(ast).code,
          "for (/** @type {number} */ value; false; ) {}",
        );
      });

      it(
        parserName + " does not transplant parameter delimiters as a cast",
        function () {
          const ast = recast.parse(
            "const fn = function /** @type {number} */ (value) {};",
            { parser },
          );
          const parameter = ast.program.body[0].declarations[0].init.params[0];
          assert.strictEqual(
            recast.prettyPrint(b.expressionStatement(parameter)).code,
            "/** @type {number} */ value;",
          );
        },
      );

      it(
        parserName + " keeps a callee's inside comment before its cast closes",
        function () {
          const source =
            "const result = /** @type {Function} */ (value /* inside */)(arg);";
          const ast = recast.parse(source, { parser });
          assert.strictEqual(recast.prettyPrint(ast).code, source);
          ast.program.body[0].declarations[0].init.arguments.push(
            b.identifier("other"),
          );
          assert.strictEqual(
            recast.print(ast).code,
            source.replace("(arg)", "(arg, other)"),
          );
        },
      );

      it(
        parserName + " rechecks edited annotations on every print",
        function () {
          const ast = recast.parse("const result = /* note */ (value);", {
            parser,
          });
          const value = ast.program.body[0].declarations[0].init;
          const printer = new Printer();
          assert.strictEqual(
            printer.printGenerically(ast).code,
            "const result = /* note */ value;",
          );
          value.comments[0].value = "* @type {number} ";
          assert.strictEqual(
            printer.printGenerically(ast).code,
            "const result = /** @type {number} */ (value);",
          );
          const replacement = b.commentBlock(" note ", true, false);
          replacement.loc = value.comments[0].loc;
          value.comments[0] = replacement;
          assert.strictEqual(
            printer.printGenerically(ast).code,
            "const result = /* note */ value;",
          );
        },
      );

      it(
        parserName + " keeps casts in arrow bodies with bare parameters",
        function () {
          for (const parameter of [
            "value",
            "(value)",
            "async value",
            "async (value)",
          ]) {
            const ast = recast.parse(
              `const fn = ${parameter} => /** @type {number} */ ((value));`,
              { parser },
            );
            assert.match(
              recast.prettyPrint(ast).code,
              /=> \/\*\* @type \{number\} \*\/\s*\(value\)/,
            );
          }
        },
      );

      it(
        parserName + " recognizes casts on newly built ancestors",
        function () {
          const ast = recast.parse("const result = /* note */ (value).prop;", {
            parser,
          });
          const declaration = ast.program.body[0].declarations[0];
          const previous = declaration.init;
          const member = b.memberExpression(
            previous.object,
            b.identifier("other"),
            false,
          );
          member.loc = previous.loc;
          const comment = b.commentBlock("* @type {Object} ", true, false);
          comment.loc = previous.comments[0].loc;
          member.comments = [comment];
          declaration.init = member;
          const expected =
            "const result = /** @type {Object} */ (value).other;";
          assert.strictEqual(recast.print(ast).code, expected);
          assert.strictEqual(recast.prettyPrint(ast).code, expected);
        },
      );
    },
  );

  it("keeps a multiline type annotation outside its parentheses", function () {
    const ast = recast.parse(
      "const result = /**\n * @type {number}\n */ (value);",
    );
    const output = recast.prettyPrint(ast).code;
    assert.match(output, /@type \{number\}[\s*]*\/\s*\(value\)/);
    assert.strictEqual(
      new Function("value", output + "; return result;")(3),
      3,
    );
  });

  it("drops unnecessary grouping after an ordinary JSDoc comment", function () {
    const ast = recast.parse("const result = /** documentation */ (value);");
    const output = recast.prettyPrint(ast).code;
    assert.match(output, /documentation/);
    assert.doesNotMatch(output, /\(value\)/);
  });
});

describe("cast-contexts", function () {
  ["esprima", "acorn", "babel", "babel-ts", "flow", "typescript"].forEach(
    function (parserName) {
      const parser = require("../parsers/" + parserName);
      const source =
        "function source() { return /** @type {*} */ /* note */ (value); }";

      function extract() {
        const ast = recast.parse(source, { parser });
        return { ast, value: ast.program.body[0].body.body[0].argument };
      }

      [
        [
          "anonymous function",
          "const f = function /* note */ (x) { return x; };",
        ],
        ["catch", "try { throw 1; } catch /* note */ (e) { e; }"],
        ["arrow function", "const f = /* note */ (x) => x;"],
        ["method", "const obj = { f /* note */ (x) { return x; } };"],
      ].forEach(function ([name, code]) {
        it(parserName + " keeps " + name + " bindings valid", function () {
          const output = recast.prettyPrint(
            recast.parse(code, { parser }),
          ).code;
          recast.parse(output, { parser });
          if (name === "anonymous function" || name === "arrow function") {
            assert.strictEqual(new Function(output + "; return f(7);")(), 7);
          } else if (name === "method") {
            assert.strictEqual(
              new Function(output + "; return obj.f(7);")(),
              7,
            );
          }
        });
      });

      const roots = [
        {
          name: "statement",
          build: (value: any) => b.expressionStatement(value),
        },
        {
          name: "program",
          build: (value: any) => b.program([b.expressionStatement(value)]),
        },
        {
          name: "file",
          build: (value: any) =>
            b.file(b.program([b.expressionStatement(value)])),
        },
      ];
      roots.forEach(function (root) {
        ["print", "prettyPrint"].forEach(function (method) {
          it(
            parserName +
              " prints a located child under an unlocated " +
              root.name +
              " with " +
              method,
            function () {
              const value = extract().value;
              const output = (
                method === "print" ? recast.print : recast.prettyPrint
              )(root.build(value)).code;
              assert.match(output, /note/);
              const parsed = recast.parse(output, { parser });
              assert.strictEqual(
                parsed.program.body[0].expression.name,
                "value",
              );
            },
          );
        });
      });

      const bindings = [
        {
          name: "variable",
          build: (value: any) =>
            b.variableDeclaration("const", [
              b.variableDeclarator(value, b.literal(1)),
            ]),
        },
        {
          name: "destructuring",
          build: (value: any) =>
            b.variableDeclaration("const", [
              b.variableDeclarator(
                b.objectPattern([
                  b.property("init", b.identifier("key"), value),
                ]),
                b.identifier("object"),
              ),
            ]),
        },
        {
          name: "import",
          build: (value: any) =>
            b.importDeclaration(
              [b.importSpecifier(b.identifier("original"), value)],
              b.literal("module"),
            ),
        },
        {
          name: "label",
          build: (value: any) =>
            b.labeledStatement(value, b.blockStatement([])),
        },
      ];
      bindings.forEach(function (binding) {
        it(
          parserName + " keeps transplanted " + binding.name + " names valid",
          function () {
            const { ast, value } = extract();
            ast.program.body = [binding.build(value)];
            const output = recast.prettyPrint(ast).code;
            recast.parse(output, { parser });
            assert.match(output, /note/);
            assert.doesNotMatch(output, /\(value\)/);
          },
        );
      });

      it(
        parserName + " preserves a default-value expression cast",
        function () {
          const ast = recast.parse(
            "function source() { return /** @type {number} */ (value); }",
            { parser },
          );
          const value = ast.program.body[0].body.body[0].argument;
          ast.program.body = [
            b.functionDeclaration(
              b.identifier("f"),
              [b.assignmentPattern(b.identifier("x"), value)],
              b.blockStatement([b.returnStatement(b.identifier("x"))]),
            ),
          ];
          const output = recast.prettyPrint(ast).code;
          assert.match(output, /@type \{number\} \*\/\s*\(value\)/);
          assert.strictEqual(
            new Function("value", output + "; return f();")(7),
            7,
          );
          recast.parse(output, { parser });
        },
      );

      it(
        parserName + " preserves a computed pattern-key expression cast",
        function () {
          const ast = recast.parse(
            "function source() { return /** @type {number} */ (value); }",
            { parser },
          );
          const value = ast.program.body[0].body.body[0].argument;
          const property = b.property("init", value, b.identifier("x"));
          property.computed = true;
          ast.program.body = [
            b.variableDeclaration("const", [
              b.variableDeclarator(
                b.objectPattern([property]),
                b.objectExpression([
                  b.property("init", b.literal(7), b.literal(1)),
                ]),
              ),
            ]),
          ];
          const output = recast.prettyPrint(ast).code;
          assert.match(output, /@type \{number\} \*\/\s*\(value\)/);
          assert.strictEqual(
            new Function("value", output + "; return x;")(7),
            1,
          );
          recast.parse(output, { parser });
        },
      );
    },
  );
});

describe("cast-type-contexts", function () {
  ["babel-ts", "typescript"].forEach(function (parserName) {
    const parser = require("../parsers/" + parserName);
    [
      {
        name: "type query",
        build: (value: any) =>
          b.tsTypeAliasDeclaration(b.identifier("T"), b.tsTypeQuery(value)),
      },
      {
        name: "type reference",
        build: (value: any) =>
          b.tsTypeAliasDeclaration(b.identifier("T"), b.tsTypeReference(value)),
      },
      {
        name: "interface base",
        build: (value: any) => {
          const node = b.tsInterfaceDeclaration(
            b.identifier("I"),
            b.tsInterfaceBody([]),
          );
          node.extends = [b.tsExpressionWithTypeArguments(value)];
          return node;
        },
      },
    ].forEach(function (context) {
      it(
        parserName + " keeps transplanted " + context.name + " names valid",
        function () {
          const ast = recast.parse(
            "function f() { return /** @type {*} */ /* note */ (value); }",
            { parser },
          );
          const value = ast.program.body[0].body.body[0].argument;
          ast.program.body = [context.build(value)];
          const output = recast.prettyPrint(ast).code;
          recast.parse(output, { parser });
          assert.match(output, /note/);
          assert.doesNotMatch(output, /\(value\)/);
        },
      );
    });
    it(
      parserName + " preserves the expression within a type assertion",
      function () {
        const ast = recast.parse(
          "function f() { return /** @type {number} */ (value); }",
          { parser },
        );
        const value = ast.program.body[0].body.body[0].argument;
        ast.program.body = [
          b.expressionStatement(b.tsAsExpression(value, b.tsNumberKeyword())),
        ];
        const output = recast.prettyPrint(ast).code;
        recast.parse(output, { parser });
        assert.match(output, /@type \{number\} \*\/\s*\(value\)/);
      },
    );
  });
  ["babel", "flow"].forEach(function (parserName) {
    const parser = require("../parsers/" + parserName);
    [
      {
        name: "generic type",
        build: (value: any) => b.genericTypeAnnotation(value, null),
      },
      {
        name: "typeof type",
        build: (value: any) =>
          b.typeofTypeAnnotation(b.genericTypeAnnotation(value, null)),
      },
    ].forEach(function (context) {
      it(
        parserName + " keeps transplanted " + context.name + " names valid",
        function () {
          const ast = recast.parse(
            "function f() { return /** @type {*} */ /* note */ (value); }",
            { parser },
          );
          const value = ast.program.body[0].body.body[0].argument;
          ast.program.body = [
            b.typeAlias(b.identifier("T"), null, context.build(value)),
          ];
          const output = recast.prettyPrint(ast).code;
          recast.parse(output, { parser });
          assert.match(output, /note/);
          assert.doesNotMatch(output, /\(value\)/);
        },
      );
    });
  });
});

describe("cast-literal-contexts", function () {
  ["esprima", "acorn"].forEach(function (parserName) {
    const parser = require("../parsers/" + parserName);
    function extract(value: string) {
      const ast = recast.parse(
        "function source() { return /** @type {*} */ /* note */ (" +
          value +
          "); }",
        { parser },
      );
      return { ast, value: ast.program.body[0].body.body[0].argument };
    }
    ["print", "prettyPrint"].forEach(function (method) {
      function print(ast: any) {
        return (method === "print" ? recast.print : recast.prettyPrint)(ast)
          .code;
      }
      ['"key"', "7"].forEach(function (source) {
        [false, true].forEach(function (computed) {
          it(
            parserName +
              " " +
              method +
              " handles " +
              (computed ? "computed" : "noncomputed") +
              " literal property " +
              source,
            function () {
              const { ast, value } = extract(source);
              const property = b.property("init", value, b.literal(1));
              property.computed = computed;
              ast.program.body = [
                b.variableDeclaration("const", [
                  b.variableDeclarator(
                    b.identifier("result"),
                    b.objectExpression([property]),
                  ),
                ]),
              ];
              const output = print(ast);
              assert.match(output, /note/);
              const parsed = recast.parse(output, { parser });
              assert.strictEqual(
                parsed.program.body[0].declarations[0].init.properties[0]
                  .computed,
                computed,
              );
              assert.deepStrictEqual(
                new Function(output + "; return result;")(),
                { [JSON.parse(source)]: 1 },
              );
            },
          );
        });
        it(
          parserName +
            " " +
            method +
            " preserves literal expression grouping " +
            source,
          function () {
            const { ast, value } = extract(source);
            ast.program.body = [
              b.variableDeclaration("const", [
                b.variableDeclarator(b.identifier("result"), value),
              ]),
            ];
            const output = print(ast);
            assert.match(output, /note/);
            assert.match(output, /\(\s*(?:"key"|'key'|7)\s*\)/);
            recast.parse(output, { parser });
            assert.strictEqual(
              new Function(output + "; return result;")(),
              JSON.parse(source),
            );
          },
        );
      });
      ["babel", "babel-ts"].forEach(function (targetParserName) {
        it(
          parserName +
            " " +
            method +
            " keeps " +
            targetParserName +
            " import attribute values valid",
          function () {
            const { ast, value } = extract('"json"');
            const targetParser = require("../parsers/" + targetParserName);
            const target = recast.parse(
              'import item from "x" assert { type: "json" };',
              { parser: targetParser },
            );
            target.program.body[0].assertions[0].value = value;
            ast.program.body = target.program.body;
            const output = print(ast);
            assert.match(output, /note/);
            const parsed = recast.parse(output, { parser: targetParser });
            assert.strictEqual(
              parsed.program.body[0].assertions[0].value.value,
              "json",
            );
          },
        );
      });
      if (parserName !== "esprima") {
        it(
          parserName +
            " " +
            method +
            " preserves a dynamic import expression argument",
          function () {
            const { ast, value } = extract('"key"');
            const expression = recast.parse('import("placeholder");', {
              parser,
            }).program.body[0].expression;
            if (expression.type === "ImportExpression") {
              expression.source = value;
            } else {
              expression.arguments[0] = value;
            }
            ast.program.body = [b.expressionStatement(expression)];
            const output = print(ast);
            assert.match(output, /note/);
            assert.match(output, /\(\s*(?:"key"|'key')\s*\)/);
            recast.parse(output, { parser });
          },
        );
      }
      [
        {
          name: "import",
          build: (value: any) =>
            b.importDeclaration(
              [b.importDefaultSpecifier(b.identifier("value"))],
              value,
            ),
        },
        {
          name: "named export",
          build: (value: any) => b.exportNamedDeclaration(null, [], value),
        },
        {
          name: "star export",
          build: (value: any) => b.exportAllDeclaration(value),
        },
      ].forEach(function (context) {
        it(
          parserName +
            " " +
            method +
            " keeps a static " +
            context.name +
            " source valid",
          function () {
            const { ast, value } = extract('"key"');
            ast.program.body = [context.build(value)];
            const output = print(ast);
            assert.match(output, /note/);
            const parsed = recast.parse(output, { parser });
            assert.strictEqual(parsed.program.body[0].source.value, "key");
          },
        );
      });
    });
  });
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

describe("cast-source-boundaries", function () {
  for (const parserName of [
    "esprima",
    "acorn",
    "babel",
    "babel-ts",
    "flow",
    "typescript",
  ]) {
    const parser = require("../parsers/" + parserName);
    for (const method of ["print", "prettyPrint"] as const) {
      it(
        parserName + " " + method + " keeps a cast under an unlocated root",
        function () {
          const ast = recast.parse(
            "function f(){ return /** @type {*} */ (value); }",
            { parser },
          );
          const value = ast.program.body[0].body.body[0].argument;
          const root = b.program([b.expressionStatement(value)]);
          const output = recast[method](root).code;
          assert.match(output, /@type \{\*\} \*\/\s*\(value\)/);
          recast.parse(output, { parser });
        },
      );
    }
  }

  for (const parserName of ["esprima", "acorn"]) {
    const parser = require("../parsers/" + parserName);
    for (const method of ["print", "prettyPrint"] as const) {
      for (const external of [false, true]) {
        it(
          parserName +
            " " +
            method +
            " keeps a TS import " +
            (external ? "source" : "name") +
            " bare",
          function () {
            const source = external ? '"module-name"' : "value";
            const ast = recast.parse(
              "function f(){ return /** @type {*} */ (" + source + "); }",
              { parser },
            );
            const value = ast.program.body[0].body.body[0].argument;
            ast.program.body = [
              b.tsImportEqualsDeclaration(
                b.identifier("X"),
                external ? b.tsExternalModuleReference(value) : value,
              ),
            ];
            const output = recast[method](ast).code;
            assert.doesNotMatch(output, /@type \{\*\} \*\/\s*\(/);
            const parsed = recast.parse(output, {
              parser: require("../parsers/typescript"),
            });
            const reference = parsed.program.body[0].moduleReference;
            assert.strictEqual(
              external ? reference.expression.value : reference.name,
              external ? "module-name" : "value",
            );
          },
        );
      }
      for (const suffix of [".prop", "()", "`template`"]) {
        it(
          parserName + " " + method + " preserves a cast before " + suffix,
          function () {
            const ast = recast.parse(
              "const result = /** @type {Object} */ (value)" + suffix + ";",
              { parser },
            );
            const init = ast.program.body[0].declarations[0].init;
            const operand = init.object || init.callee || init.tag;
            operand.name = "other";
            const output = recast[method](ast).code;
            assert.match(output, /@type \{Object\} \*\/\s*\(other\)/);
            assert.strictEqual((output.match(/@type/g) || []).length, 1);
            recast.parse(output, { parser });
          },
        );
      }
      it(
        parserName +
          " " +
          method +
          " does not turn a call's comment into an argument cast",
        function () {
          const ast = recast.parse("/** @type {Object} */ fn(value);", {
            parser,
          });
          ast.program.body[0].expression.arguments[0].name = "other";
          const output = recast[method](ast).code;
          assert.match(output, /fn\(other\)/);
          assert.doesNotMatch(output, /fn\(\(other\)\)/);
        },
      );
    }
  }
});

describe("nested-cast-receivers", function () {
  for (const parserName of [
    "esprima",
    "acorn",
    "babel",
    "babel-ts",
    "flow",
    "typescript",
  ]) {
    const parser = require("../parsers/" + parserName);
    it(
      parserName + " keeps a cast before a receiver with extra grouping",
      function () {
        for (const depth of [2, 3]) {
          for (const suffix of [".field", "[key]", "()", "`template`"]) {
            const source =
              "const result = /** @type {Object} */ " +
              "(".repeat(depth) +
              "value" +
              ")".repeat(depth) +
              suffix +
              ";";
            const ast = recast.parse(source, { parser });
            const init = ast.program.body[0].declarations[0].init;
            (init.object || init.callee || init.tag).name = "renamed";
            const output = recast.prettyPrint(ast).code;
            assert.match(output, /@type \{Object\} \*\/\s*\(renamed\)/);
            assert.strictEqual((output.match(/@type/g) || []).length, 1);
            recast.parse(output, { parser });
          }
        }
      },
    );
  }
});

describe("cast-delimiters-and-comments", function () {
  for (const parserName of [
    "esprima",
    "acorn",
    "babel",
    "babel-ts",
    "flow",
    "typescript",
  ]) {
    const parser = require("../parsers/" + parserName);
    for (const method of ["print", "prettyPrint"] as const) {
      it(
        parserName +
          " " +
          method +
          " does not turn call or condition delimiters into casts",
        function () {
          for (const source of [
            "fn /** @type {number} */ (value);",
            "fn /** @type {number} */ ((value));",
            "if /** @type {number} */ (value) {}",
          ]) {
            const ast = recast.parse(source, { parser, tokens: false });
            const statement = ast.program.body[0];
            const operand = statement.test || statement.expression.arguments[0];
            operand.name = "other";
            const output = recast[method](ast).code;
            if (method === "prettyPrint") {
              assert.doesNotMatch(output, /@type \{number\} \*\/\s*\(other\)/);
            } else {
              assert.strictEqual(output, source.replace("value", "other"));
            }
            recast.parse(output, { parser });
            const root = b.program([b.expressionStatement(operand)]);
            assert.doesNotMatch(
              recast.prettyPrint(root).code,
              /@type \{number\} \*\/\s*\(other\)/,
            );
          }
          const ast = recast.parse("fn(/** @type {number} */ (value));", {
            parser,
          });
          ast.program.body[0].expression.arguments[0].name = "other";
          assert.match(
            recast[method](ast).code,
            /@type \{number\} \*\/\s*\(other\)/,
          );
        },
      );
    }
  }
  for (const parserName of ["esprima", "acorn"]) {
    const parser = require("../parsers/" + parserName);
    for (const method of ["print", "prettyPrint"] as const) {
      for (const container of ["class", "object"]) {
        it(
          parserName +
            " " +
            method +
            " keeps " +
            container +
            " method signatures valid",
          function () {
            for (const kind of ["method", "get", "set"] as const) {
              const ast = recast.parse(
                "function source(){ return /** @type {Function} */ (function(" +
                  (kind === "get" ? "" : "value") +
                  ") { return 1; }); }",
                { parser },
              );
              const fn = ast.program.body[0].body.body[0].argument;
              let statement;
              if (container === "class") {
                statement = b.classDeclaration(
                  b.identifier("C"),
                  b.classBody([
                    b.methodDefinition(kind, b.identifier("member"), fn, false),
                  ]),
                );
              } else {
                const property = b.property(
                  kind === "method" ? "init" : kind,
                  b.identifier("member"),
                  fn,
                );
                property.method = kind === "method";
                statement = b.variableDeclaration("const", [
                  b.variableDeclarator(
                    b.identifier("object"),
                    b.objectExpression([property]),
                  ),
                ]);
              }
              recast.parse(recast[method](b.program([statement])).code, {
                parser,
              });
            }
          },
        );
      }
    }
    it(
      parserName + " keeps operand comments within an ancestor-owned cast",
      function () {
        for (const inside of [
          "/* inside */ value",
          "value /* inside */",
          "// inside\nvalue",
          "/* inside */ (value)",
          "(value) /* inside */",
        ]) {
          for (const suffix of [".prop", ""]) {
            const ast = recast.parse(
              "const result = /* outside */ /** @type {Object} */ (" +
                inside +
                ")" +
                suffix +
                ";",
              { parser },
            );
            const init = ast.program.body[0].declarations[0].init;
            (init.object || init).name = "other";
            const output = recast.prettyPrint(ast).code;
            assert.match(
              output,
              /\/\* outside \*\/[\s\S]*@type \{Object\} \*\/\s*\(/,
            );
            assert.match(output, /\([^)]*inside[^)]*\)/);
            assert.strictEqual((output.match(/inside/g) || []).length, 1);
            recast.parse(output, { parser });
          }
        }
      },
    );
  }
});

describe("cast-import-delimiters", function () {
  for (const parserName of [
    "acorn",
    "babel",
    "babel-ts",
    "flow",
    "typescript",
  ]) {
    const parser = require("../parsers/" + parserName);
    for (const method of ["print", "prettyPrint"] as const) {
      it(
        parserName +
          " " +
          method +
          " distinguishes import delimiters from casts",
        function () {
          for (const tokens of [true, false]) {
            for (const grouped of [false, true]) {
              const source = grouped
                ? 'import(/** @type {string} */ ("x"));'
                : 'import /** @type {string} */ ("x");';
              const ast = recast.parse(source, { parser, tokens });
              const expression = ast.program.body[0].expression;
              const value = expression.source || expression.arguments[0];
              value.value = "y";
              const output = recast[method](ast).code;
              assert.strictEqual((output.match(/@type/g) || []).length, 1);
              if (grouped) {
                assert.match(output, /@type \{string\} \*\/\s*\("y"\)/);
              } else {
                assert.doesNotMatch(
                  output,
                  /import\(\s*\/\*\* @type \{string\} \*\/\s*\(/,
                );
                assert.doesNotMatch(
                  recast.prettyPrint(b.expressionStatement(value)).code,
                  /@type \{string\} \*\/\s*\(/,
                );
              }
              recast.parse(output, { parser });
            }
          }
        },
      );
    }
  }
});

describe("cast-required-parentheses", function () {
  for (const parserName of [
    "esprima",
    "acorn",
    "babel",
    "babel-ts",
    "flow",
    "typescript",
  ]) {
    const parser = require("../parsers/" + parserName);
    for (const method of ["print", "prettyPrint"] as const) {
      it(
        parserName +
          " " +
          method +
          " keeps comments within a precedence-required cast",
        function () {
          for (const inside of [
            "/* inside */ value + 1",
            "value + 1 /* inside */",
            "// inside\nvalue + 1",
            "value + 1 // inside\n",
          ]) {
            const ast = recast.parse(
              "const result = /* outside */ /** @type {number} */ (" +
                inside +
                ") * 2;",
              { parser },
            );
            const operand = ast.program.body[0].declarations[0].init.left;
            operand.left.name = "other";
            for (const root of [
              ast,
              b.program([
                b.expressionStatement(ast.program.body[0].declarations[0].init),
              ]),
            ]) {
              const output = recast[method](root).code;
              assert.match(
                output,
                /\/\* outside \*\/[\s\S]*@type \{number\} \*\/\s*\([^)]*inside[^)]*\)\s*\* 2/,
              );
              assert.doesNotMatch(output, /@type \{number\} \*\/\s*\(\s*\(/);
              assert.strictEqual((output.match(/inside/g) || []).length, 1);
              recast.parse(output, { parser });
            }
          }
        },
      );
    }
  }
});

describe("distinct cast boundaries", function () {
  for (const parserName of [
    "esprima",
    "acorn",
    "babel",
    "babel-ts",
    "flow",
    "typescript",
  ]) {
    const parser = require("../parsers/" + parserName);
    const compact = (code: string) => code.replace(/\s+/g, "");

    if (parserName !== "esprima") {
      it(parserName + " keeps casts in an optional catch body", function () {
        for (const header of ["catch /* note */", "catch (error) /* note */"]) {
          const source =
            "try {} " +
            header +
            " { const result = /** @type {Object} */ (value); }";
          const ast = recast.parse(source, { parser });
          assert.strictEqual(recast.print(ast).code, source);
          const output = recast.prettyPrint(ast).code;
          assert.strictEqual(compact(output), compact(source));
          recast.parse(output, { parser });
        }
      });
    }

    it(
      parserName + " separates property casts from function parameters",
      function () {
        for (const fn of [
          "function () {}",
          "function named() {}",
          "async function () {}",
          "function* () {}",
        ]) {
          const source =
            "const obj = { f: /** @type {Function} */ (" + fn + ") };";
          const ast = recast.parse(source, { parser });
          assert.strictEqual(recast.print(ast).code, source);
          const output = recast.prettyPrint(ast).code;
          assert.strictEqual(compact(output), compact(source));
          recast.parse(output, { parser });
        }
      },
    );

    for (const [expression, expected] of [
      ["/** @type {number} */ (/** @type {*} */ (value))", ""],
      ["/** @type {*} */ (/** @type {*} */ (value))", ""],
      [
        "/** @type {number} */ (/** @type {*} */ (/** @type {Object} */ (value)))",
        "",
      ],
      [
        "/** @type {number} */ ((/** @type {*} */ ((value))))",
        "/** @type {number} */ (/** @type {*} */ (value))",
      ],
      [
        "/** @type {number} */ (/* outer */ /** @type {*} */ (/* inner */ value /* tail */))",
        "",
      ],
    ]) {
      it(
        parserName + " retains each annotated group in " + expression,
        function () {
          const source = "const result = " + expression + ";";
          const ast = recast.parse(source, { parser });
          assert.strictEqual(recast.print(ast).code, source);
          const value = ast.program.body[0].declarations[0].init;
          value.name = "other";
          for (const root of [ast, b.program([b.expressionStatement(value)])]) {
            for (const method of ["print", "prettyPrint"] as const) {
              const output = recast[method](root).code;
              const rhs = output
                .replace(/^const result =\s*/, "")
                .replace(/;$/, "");
              // Reprinting may keep redundant source grouping; generic printing
              // collapses only groups that have no separate type annotation.
              const target = (expected || expression).replace("value", "other");
              const preserved = expression.replace("value", "other");
              assert.ok(
                compact(rhs) === compact(target) ||
                  (method === "print" && compact(rhs) === compact(preserved)),
                output,
              );
              recast.parse(output, { parser });
            }
          }
        },
      );
    }
  }
});

describe("casts with comment delimiters and literal-only slots", function () {
  for (const parserName of [
    "esprima",
    "acorn",
    "babel",
    "babel-ts",
    "flow",
    "typescript",
  ]) {
    const parser = require("../parsers/" + parserName);
    for (const inside of [
      "/* inside ) */",
      "// inside )\n",
      "/* first */ /* second ) */",
      "/* inside ( */",
    ]) {
      it(parserName + " ignores parentheses in " + inside, function () {
        const source = "fn(/** @type {number} */ (" + inside + " value));";
        const ast = recast.parse(source, { parser });
        const value = ast.program.body[0].expression.arguments[0];
        assert.ok(
          value.comments.some(
            (comment: any) =>
              comment.leading && comment.value.includes("@type"),
          ),
        );
        assert.strictEqual(recast.print(ast).code, source);
        value.name = "renamed";
        assert.strictEqual(
          recast.print(ast).code,
          source.replace("value", "renamed"),
        );
        const output = recast.prettyPrint(ast).code;
        assert.match(output, /fn\(\s*\/\*\* @type \{number\} \*\/\s*\(/);
        recast.parse(output, { parser });
      });
    }
  }

  for (const parserName of ["flow", "babel"]) {
    const parser = require("../parsers/" + parserName);
    for (const [kind, literal] of [
      ["number", "7"],
      ["boolean", "true"],
      ["string", '"hello"'],
    ]) {
      it(
        parserName + " keeps a moved " + kind + " enum initializer bare",
        function () {
          const source = recast.parse(
            "const x = /** @type {*} */ (" + literal + ");",
            {
              parser,
            },
          );
          const value = source.program.body[0].declarations[0].init;
          const target = recast.parse(
            "enum E of " + kind + " { A = " + literal + ", }",
            {
              parser,
            },
          );
          target.program.body[0].body.members[0].init = value;
          for (const method of ["print", "prettyPrint"] as const) {
            const roots =
              method === "prettyPrint"
                ? [target, target.program.body[0].body.members[0]]
                : [target];
            for (const root of roots) {
              const output = recast[method](root).code;
              assert.doesNotMatch(output, /@type \{\*\} \*\/\s*\(/);
              const parsed = recast.parse(
                root === target
                  ? output
                  : "enum E of " + kind + " { " + output + " }",
                { parser },
              );
              assert.strictEqual(
                parsed.program.body[0].body.members[0].init.value,
                value.value,
              );
            }
            // The same located literal still needs its cast in an expression slot.
            const root = b.program([b.expressionStatement(value)]);
            const expression = recast[method](root).code;
            assert.match(expression, /@type \{\*\} \*\/\s*\(/);
            recast.parse(expression, { parser });
          }
        },
      );
    }
  }

  for (const parserName of ["babel-ts", "typescript"]) {
    const parser = require("../parsers/" + parserName);
    for (const literal of ["7", '"hello"']) {
      it(
        parserName +
          " keeps casts in TypeScript enum initializer expressions " +
          literal,
        function () {
          const source = recast.parse(
            "const x = /** @type {*} */ (" + literal + ");",
            {
              parser,
            },
          );
          const value = source.program.body[0].declarations[0].init;
          const target = recast.parse("enum E { A = " + literal + " }", {
            parser,
          });
          target.program.body[0].members[0].initializer = value;
          for (const method of ["print", "prettyPrint"] as const) {
            const output = recast[method](target).code;
            assert.match(output, /@type \{\*\} \*\/\s*\(/);
            recast.parse(output, { parser });
          }
        },
      );
    }
  }
});
