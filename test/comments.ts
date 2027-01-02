"use strict";

import * as recast from "../main";
const n = recast.types.namedTypes;
const b = recast.types.builders;
import { Printer } from "../lib/printer";
import { fromString } from "../lib/lines";
import assert from "assert";
import { EOL as eol } from "os";
import { SourceMapConsumer } from "source-map-js";

const annotated = [
  "function dup(/* string */ s,",
  "             /* int */ n) /* string */",
  "{",
  "  // Use an array full of holes.",
  "  return Array(n + /*",
  "                    * off-by-*/ 1).join(s);",
  "}",
];

describe("comments", function () {
  [
    "../parsers/acorn",
    "../parsers/babel",
    "../parsers/esprima",
    "../parsers/flow",
    "../parsers/typescript",
  ].forEach(runTestsForParser);
});

function runTestsForParser(parserId: any) {
  const parserName = parserId.split("/").pop();
  const parser = require(parserId);

  function pit(message: any, callback: any) {
    it("[" + parserName + "] " + message, callback);
  }

  pit("attachment and reprinting", function () {
    const code = annotated.join(eol);
    const ast = recast.parse(code, { parser });

    const dup = ast.program.body[0];
    n.FunctionDeclaration.assert(dup);
    assert.strictEqual(dup.id.name, "dup");

    // More of a basic sanity test than a comment test.
    assert.strictEqual(recast.print(ast).code, code);
    assert.strictEqual(recast.print(ast.program).code, code);
    assert.strictEqual(recast.print(dup).code, code);

    assert.strictEqual(recast.print(dup.params[0]).code, "/* string */ s");

    assert.strictEqual(recast.print(dup.params[1]).code, "/* int */ n");

    assert.strictEqual(
      recast.print(dup.body).code,
      ["/* string */"].concat(annotated.slice(2)).join(eol),
    );

    const retStmt = dup.body.body[0];
    n.ReturnStatement.assert(retStmt);

    const indented = annotated.slice(3, 6).join(eol);
    const flush = fromString(indented).indent(-2);

    assert.strictEqual(recast.print(retStmt).code, flush.toString());

    const join = retStmt.argument;
    n.CallExpression.assert(join);

    const one = join.callee.object.arguments[0].right;
    n.Literal.assert(one);
    assert.strictEqual(one.value, 1);
    assert.strictEqual(
      recast.print(one).code,
      ["/*", " * off-by-*/ 1"].join(eol),
    );
  });

  pit(
    "keeps a separated line comment when the preceding statement is removed",
    function () {
      for (const beforeGap of [
        ["a();"],
        ["a(); // first", "  // continued", "  // still continued"],
      ]) {
        const source = [...beforeGap, "", "  // keep with b", "b();"].join(eol);
        const ast = recast.parse(source, { parser });
        assert.strictEqual(recast.print(ast).code, source);
        const [first, second] = ast.program.body;
        assert.deepStrictEqual(
          first.comments?.map((comment: any) => comment.value.trim()) || [],
          beforeGap.length === 1
            ? []
            : ["first", "continued", "still continued"],
        );
        assert.deepStrictEqual(
          second.comments?.map((comment: any) => [
            comment.value.trim(),
            comment.leading,
            comment.trailing,
          ]),
          [["keep with b", true, false]],
        );

        ast.program.body.shift();
        assert.strictEqual(
          recast.print(ast).code,
          ["// keep with b", "b();"].join(eol),
        );
      }
    },
  );

  pit("keeps separated line comments in nested statement lists", function () {
    for (const [sourceLines, expectedLines, getStatements] of [
      [
        ["function fn() {", "  a(); // A", "", "    // B", "  b();", "}"],
        ["function fn() {", "  // B", "  b();", "}"],
        (ast: any) => ast.program.body[0].body.body,
      ],
      [
        [
          "switch (x) {",
          "  case 1:",
          "    a(); // A",
          "",
          "      // B",
          "    b();",
          "}",
        ],
        ["switch (x) {", "  case 1:", "    // B", "    b();", "}"],
        (ast: any) => ast.program.body[0].cases[0].consequent,
      ],
    ] as const) {
      const source = sourceLines.join(eol);
      const ast = recast.parse(source, { parser });
      const statements = getStatements(ast);
      assert.strictEqual(recast.print(ast).code, source);
      assert.deepStrictEqual(
        statements.map((stmt: any) =>
          stmt.comments?.map((comment: any) => [
            comment.value.trim(),
            comment.leading,
            comment.trailing,
          ]),
        ),
        [[["A", false, true]], [["B", true, false]]],
      );
      statements.shift();
      assert.strictEqual(recast.print(ast).code, expectedLines.join(eol));
    }
  });

  pit(
    "keeps call-argument comment associations across a blank line",
    function () {
      for (const beforeGap of [
        ["f(a // inline A", "  ,"],
        ["f(a, // inline A"],
        ["f(a, // inline A", "     // continuation A"],
      ]) {
        const source = [...beforeGap, "", "       // leading B", "  b);"].join(
          eol,
        );
        const firstLabels = beforeGap
          .filter((line) => line.includes("//"))
          .map((line) => line.split("//")[1].trim());
        for (const index of [0, 1]) {
          const ast = recast.parse(source, { parser });
          const args = ast.program.body[0].expression.arguments;
          assert.strictEqual(recast.print(ast).code, source);
          assert.deepStrictEqual(
            args.map((arg: any) =>
              arg.comments?.map((comment: any) => [
                comment.value.trim(),
                comment.leading,
                comment.trailing,
              ]),
            ),
            [
              firstLabels.map((label) => [label, false, true]),
              [["leading B", true, false]],
            ],
          );

          args.splice(index, 1);
          assert.strictEqual(
            recast.print(ast).code,
            (index === 0
              ? ["f(// leading B", "b);"]
              : [
                  "f(// inline A",
                  ...firstLabels.slice(1).map((label) => "// " + label),
                  "a);",
                ]
            ).join(eol),
          );
        }
      }
    },
  );

  const trailing = [
    "Foo.prototype = {",
    "// Copyright (c) 2013 Ben Newman <bn@cs.stanford.edu>",
    "",
    "  /**",
    "   * Leading comment.",
    "   */",
    "  constructor: Foo, // Important for instanceof",
    "                    // to work in all browsers.",
    '  bar: "baz", // Just in case we need it.',
    "  qux: { // Here is an object literal.",
    "    zxcv: 42",
    "    // Put more properties here when you think of them.",
    "  } // There was an object literal...",
    "    // ... and here I am continuing this comment.",
    "",
    "};",
  ];

  const trailingExpected = [
    "Foo.prototype = {",
    "  // Copyright (c) 2013 Ben Newman <bn@cs.stanford.edu>",
    "",
    "  /**",
    "   * Leading comment.",
    "   */",
    "  // Important for instanceof",
    "  // to work in all browsers.",
    "  constructor: Foo,",
    "",
    "  // Just in case we need it.",
    '  bar: "baz",',
    "",
    "  // There was an object literal...",
    "  // ... and here I am continuing this comment.",
    "  qux: {",
    "    // Here is an object literal.",
    "    // Put more properties here when you think of them.",
    "    zxcv: 42,",
    "",
    "    asdf: 43",
    "  },",
    "",
    '  extra: "property"',
    "};",
  ];

  pit("TrailingComments", function () {
    const code = trailing.join(eol);
    const ast = recast.parse(code, { parser });
    assert.strictEqual(recast.print(ast).code, code);

    // Drop all original source information to force reprinting.
    recast.visit(ast, {
      visitNode: function (path) {
        this.traverse(path);
        path.value.original = null;
      },
    });

    const assign = ast.program.body[0].expression;
    n.AssignmentExpression.assert(assign);

    const esprimaInfo = {
      Property: n.Property,
      propBuilder(key: any, value: any) {
        return b.property("init", key, value);
      },
      literalBuilder(value: any) {
        return b.literal(value);
      },
    };

    const babelInfo = {
      Property: n.ObjectProperty,
      propBuilder(key: any, value: any) {
        return b.objectProperty(key, value);
      },
      literalBuilder(value: any) {
        if (typeof value === "string") {
          return b.stringLiteral(value);
        }
        if (typeof value === "number") {
          return b.numericLiteral(value);
        }
        throw new Error("unexpected literal: " + value);
      },
    };

    const info = (
      {
        acorn: esprimaInfo,
        babel: babelInfo,
        esprima: esprimaInfo,
        flow: babelInfo,
        typescript: babelInfo,
      } as any
    )[parserName];

    const props = assign.right.properties;
    info.Property.arrayOf().assert(props);

    props.push(
      info.propBuilder(b.identifier("extra"), info.literalBuilder("property")),
    );

    const quxVal = props[2].value;
    n.ObjectExpression.assert(quxVal);
    quxVal.properties.push(
      info.propBuilder(b.identifier("asdf"), info.literalBuilder(43)),
    );

    const actual = recast.print(ast, { tabWidth: 2 }).code;
    const expected = trailingExpected.join(eol);

    // Check semantic equivalence:
    recast.types.astNodesAreEquivalent.assert(
      ast,
      recast.parse(actual, { parser }),
    );

    assert.strictEqual(actual, expected);
  });

  const bodyTrailing = [
    "module.exports = {};",
    "/**",
    " * Trailing comment.",
    " */",
  ];

  const bodyTrailingExpected = [
    "module.exports = {};",
    "/**",
    " * Trailing comment.",
    " */",
  ];

  pit("BodyTrailingComments", function () {
    const code = bodyTrailing.join(eol);
    const ast = recast.parse(code, { parser });

    // Drop all original source information to force reprinting.
    recast.visit(ast, {
      visitNode: function (path) {
        this.traverse(path);
        path.value.original = null;
      },
    });

    const actual = recast.print(ast, { tabWidth: 2 }).code;
    const expected = bodyTrailingExpected.join(eol);

    assert.strictEqual(actual, expected);
  });

  const paramTrailing = [
    "function foo(bar, baz /* = null */) {",
    "  assert.strictEqual(baz, null);",
    "}",
  ];

  const paramTrailingExpected = [
    "function foo(zxcv, bar, baz /* = null */) {",
    "  assert.strictEqual(baz, null);",
    "}",
  ];

  pit("ParamTrailingComments", function () {
    const code = paramTrailing.join(eol);
    const ast = recast.parse(code, { parser });

    const func = ast.program.body[0];
    n.FunctionDeclaration.assert(func);

    func.params.unshift(b.identifier("zxcv"));

    const actual = recast.print(ast, { tabWidth: 2 }).code;
    const expected = paramTrailingExpected.join(eol);

    assert.strictEqual(actual, expected);
  });

  const statementTrailing = [
    "if (true) {",
    "  f();",
    "  // trailing 1",
    "  /* trailing 2 */",
    "  // trailing 3",
    "  /* trailing 4 */",
    "}",
  ];

  const statementTrailingExpected = [
    "if (true) {",
    "  e();",
    "  f();",
    "  // trailing 1",
    "  /* trailing 2 */",
    "  // trailing 3",
    "  /* trailing 4 */",
    "}",
  ];

  pit("StatementTrailingComments", function () {
    const code = statementTrailing.join(eol);
    const ast = recast.parse(code, { parser });

    const block = ast.program.body[0].consequent;
    n.BlockStatement.assert(block);

    block.body.unshift(
      b.expressionStatement(b.callExpression(b.identifier("e"), [])),
    );

    const actual = recast.print(ast, { tabWidth: 2 }).code;
    const expected = statementTrailingExpected.join(eol);

    assert.strictEqual(actual, expected);
  });

  const protoAssign = [
    "A.prototype.foo = function() {",
    "  return this.bar();",
    "}", // Lack of semicolon screws up location info.
    "",
    "// Comment about the bar method.",
    "A.prototype.bar = function() {",
    "  return this.foo();",
    "}",
  ];

  pit("ProtoAssignComment", function () {
    const code = protoAssign.join(eol);
    const ast = recast.parse(code, { parser });

    const foo = ast.program.body[0];
    const bar = ast.program.body[1];

    n.ExpressionStatement.assert(foo);
    n.ExpressionStatement.assert(bar);

    assert.strictEqual(foo.expression.left.property.name, "foo");
    assert.strictEqual(bar.expression.left.property.name, "bar");

    assert.ok(!foo.comments);
    assert.ok(bar.comments);
    assert.strictEqual(bar.comments.length, 1);

    const barComment = bar.comments[0];
    assert.strictEqual(barComment.leading, true);
    assert.strictEqual(barComment.trailing, false);

    assert.strictEqual(barComment.value, " Comment about the bar method.");
  });

  const conciseMethods = [
    "var obj = {",
    "  a(/*before*/ param) {},",
    "  b(param /*after*/) {},",
    "  c(param) /*body*/ {}",
    "};",
  ];

  pit("should correctly attach to concise methods", function () {
    const code = conciseMethods.join(eol);
    const ast = recast.parse(code, { parser });

    const objExpr = ast.program.body[0].declarations[0].init;
    n.ObjectExpression.assert(objExpr);

    const a = objExpr.properties[0];
    n.Identifier.assert(a.key);
    assert.strictEqual(a.key.name, "a");

    const aComments = (a.value || a).params[0].comments;
    assert.strictEqual(aComments.length, 1);

    const aComment = aComments[0];
    assert.strictEqual(aComment.leading, true);
    assert.strictEqual(aComment.trailing, false);
    assert.ok(aComment.type.endsWith("Block"));
    assert.strictEqual(aComment.value, "before");

    assert.strictEqual(recast.print(a).code, "a(/*before*/ param) {}");

    const b = objExpr.properties[1];
    n.Identifier.assert(b.key);
    assert.strictEqual(b.key.name, "b");

    const bComments = (b.value || b).params[0].comments;
    assert.strictEqual(bComments.length, 1);

    const bComment = bComments[0];
    assert.strictEqual(bComment.leading, false);
    assert.strictEqual(bComment.trailing, true);
    assert.ok(bComment.type.endsWith("Block"));
    assert.strictEqual(bComment.value, "after");

    assert.strictEqual(recast.print(b).code, "b(param /*after*/) {}");

    const c = objExpr.properties[2];
    n.Identifier.assert(c.key);
    assert.strictEqual(c.key.name, "c");

    const cComments = (c.value || c).body.comments;
    assert.strictEqual(cComments.length, 1);

    const cComment = cComments[0];
    assert.strictEqual(cComment.leading, true);
    assert.strictEqual(cComment.trailing, false);
    assert.ok(cComment.type.endsWith("Block"));
    assert.strictEqual(cComment.value, "body");

    assert.strictEqual(recast.print(c).code, "c(param) /*body*/ {}");
  });

  pit("keeps // comments out of the modifiers of a method", function () {
    const method = ["async a( // b", "    c,", "    d", "  ) {}"].join(eol);
    const expected = ["async a(", "    // b", "    c", "  ) {}"].join(eol);

    [
      ["class A {" + eol + "  ", eol + "}"],
      ["x = {" + eol + "  ", eol + "};"],
    ].forEach(function ([before, after]) {
      const ast = recast.parse(before + method + after, { parser });
      recast.visit(ast, {
        visitFunction(path) {
          path.value.params.pop();
          return false;
        },
      });
      assert.strictEqual(recast.print(ast).code, before + expected + after);
    });
  });

  pit("should attach comments as configurable", function () {
    // Given
    const simpleCommentedCode = ["// A comment", "var obj = {", "};"];
    const code = simpleCommentedCode.join(eol);
    const ast = recast.parse(code, { parser });

    // When
    Object.defineProperty(ast.program, "comments", {
      value: undefined,
      enumerable: false,
    });

    // Then
    // An exception will be thrown if `comments` aren't configurable.
  });

  pit("should be reprinted when modified", function () {
    const code = ["foo;", "// bar", "bar;"].join(eol);

    const ast = recast.parse(code, { parser });

    const comments = ast.program.body[1].comments;
    assert.strictEqual(comments.length, 1);
    let comment = comments[0];
    assert.ok(comment.type.endsWith("Line"));
    assert.strictEqual(comment.value, " bar");

    comment.value = " barbara";
    assert.strictEqual(
      recast.print(ast).code,
      ["foo;", "// barbara", "bar;"].join(eol),
    );

    ast.program.body[0].comments = comments;
    delete ast.program.body[1].comments;
    assert.strictEqual(
      recast.print(ast).code,
      ["// barbara", "foo;", "bar;"].join(eol),
    );

    ast.program.body[0] = b.blockStatement([ast.program.body[0]]);
    assert.strictEqual(
      recast.print(ast).code,
      ["{", "  // barbara", "  foo;", "}", "", "bar;"].join(eol),
    );

    comment = ast.program.body[0].body[0].comments[0];
    comment.type = "Block";
    assert.strictEqual(
      recast.print(ast).code,
      ["{", "  /* barbara*/", "  foo;", "}", "", "bar;"].join(eol),
    );

    comment.value += "\n * babar\n ";
    assert.strictEqual(
      recast.print(ast).code,
      [
        "{",
        "  /* barbara",
        "   * babar",
        "   */",
        "  foo;",
        "}",
        "",
        "bar;",
      ].join(eol),
    );

    ast.program.body[1].comments = [comment];
    assert.strictEqual(
      recast.print(ast).code,
      [
        "{",
        "  /* barbara",
        "   * babar",
        "   */",
        "  foo;",
        "}",
        "",
        "/* barbara",
        " * babar",
        " */",
        "bar;",
      ].join(eol),
    );

    delete ast.program.body[0].body[0].comments;
    ast.program.comments = [b.line(" program comment")];
    assert.strictEqual(
      recast.print(ast).code,
      [
        "// program comment",
        "{",
        "  foo;",
        "}",
        "",
        "/* barbara",
        " * babar",
        " */",
        "bar;",
      ].join(eol),
    );

    ast.program.body.push(ast.program.body.shift());
    assert.strictEqual(
      recast.print(ast).code,
      [
        "// program comment",
        "/* barbara",
        " * babar",
        " */",
        "bar;",
        "",
        "{",
        "  foo;",
        "}",
      ].join(eol),
    );

    recast.visit(ast, {
      visitNode: function (path) {
        delete path.value.comments;
        this.traverse(path);
      },
    });
    assert.strictEqual(
      recast.print(ast).code,
      ["bar;", "", "{", "  foo;", "}"].join(eol),
    );

    ast.program.body[1] = ast.program.body[1].body[0];
    assert.strictEqual(recast.print(ast).code, ["bar;", "foo;"].join(eol));
  });

  pit("should preserve stray non-comment syntax", function () {
    const code = [
      "[",
      "  foo",
      "  , /* comma */",
      "  /* hole */",
      "  , /* comma */",
      "  bar",
      "]",
    ].join(eol);

    const ast = recast.parse(code, { parser });
    assert.strictEqual(recast.print(ast).code, code);

    const elems = ast.program.body[0].expression.elements;
    elems[0].comments.push(b.line(" line comment", true, false));
    assert.strictEqual(
      recast.print(ast).code,
      [
        "[",
        "  // line comment",
        "  foo /* comma */",
        "  /* hole */",
        "  ,",
        "  , /* comma */",
        "  bar",
        "]",
      ].join(eol),
    );
  });

  pit("should be reprinted even if dangling", function () {
    const code = "[/*dangling*/] // array literal";
    const ast = recast.parse(code, { parser });
    const array = ast.program.body[0].expression;
    const stmt = ast.program.body[0];
    let danglingComment: any;
    let trailingComment: any;

    function handleComment(comment: any) {
      if (comment.trailing) {
        trailingComment = comment;
      } else if (!comment.leading) {
        danglingComment = comment;
      }
    }

    (stmt.comments || []).forEach(handleComment);
    (stmt.expression.comments || []).forEach(handleComment);

    assert.strictEqual(danglingComment.leading, false);
    assert.strictEqual(danglingComment.trailing, false);

    assert.strictEqual(trailingComment.leading, false);
    assert.strictEqual(trailingComment.trailing, true);

    danglingComment.value = " neither leading nor trailing ";
    assert.strictEqual(
      recast.print(ast).code,
      ["[/* neither leading nor trailing */] // array literal"].join(eol),
    );

    trailingComment.value = " trailing";
    assert.strictEqual(
      recast.print(ast).code,
      ["[/* neither leading nor trailing */] // trailing"].join(eol),
    );

    // Reprinting changed elements also preserves the array's own comment.
    array.elements.push(b.literal(1));
    assert.strictEqual(
      recast.print(ast).code,
      [
        "[",
        "  /* neither leading nor trailing */",
        "  1",
        "] // trailing",
      ].join(eol),
    );
  });

  // Each case checks that a dangling comment (one with no sibling to attach
  // to) survives a no-op print, prettyPrint, and a reprint after the
  // container gains a child.
  const declaration = (ast: any) => ast.program.body[0].declarations[0];
  const shorthand = (name: string) => {
    const property = b.property("init", b.identifier(name), b.identifier(name));
    property.shorthand = true;
    return property;
  };
  const tsProperty = () =>
    b.tsPropertySignature(
      b.identifier("a"),
      b.tsTypeAnnotation(b.tsNumberKeyword()),
    );
  const danglingCases: {
    name: string;
    parsers?: string[];
    source: string[];
    append: (ast: any) => void;
    pretty: string[];
    changed: string[];
  }[] = [
    {
      name: "array, block comment",
      source: ["const value = [/* c */];"],
      append: (ast) => declaration(ast).init.elements.push(b.literal(1)),
      pretty: ["const value = [", "  /* c */", "];"],
      changed: ["const value = [", "  /* c */", "  1", "];"],
    },
    {
      name: "array, line comment",
      source: ["const value = [", "  // c", "];"],
      append: (ast) => declaration(ast).init.elements.push(b.literal(1)),
      pretty: ["const value = [", "  // c", "];"],
      changed: ["const value = [", "  // c", "  1", "];"],
    },
    {
      // Valid, but the hole's comma lands oddly; this records the current
      // multi-line hole formatting rather than endorsing it.
      name: "array with a hole",
      source: ["const value = [, /* c */];"],
      append: (ast) => declaration(ast).init.elements.push(b.literal(1)),
      pretty: ["const value = [", "  /* c */", ",];"],
      changed: ["const value = [", "  /* c */", ",  1", "];"],
    },
    {
      name: "object pattern",
      source: ["const {/* c */} = source;"],
      append: (ast) => declaration(ast).id.properties.push(shorthand("value")),
      pretty: ["const {", "  /* c */", "} = source;"],
      changed: ["const {", "  /* c */", "  value", "} = source;"],
    },
    {
      name: "object, line comment",
      source: ["const value = {", "  // c", "};"],
      append: (ast) =>
        declaration(ast).init.properties.push(
          b.property("init", b.identifier("value"), b.literal(1)),
        ),
      pretty: ["const value = {", "  // c", "};"],
      changed: ["const value = {", "  // c", "  value: 1", "};"],
    },
    {
      name: "block, line comment",
      source: ["function f() {", "  // c", "}"],
      append: (ast) =>
        ast.program.body[0].body.body.push(b.returnStatement(b.literal(1))),
      pretty: ["function f() {", "  // c", "}"],
      changed: ["function f() {", "  // c", "  return 1;", "}"],
    },
    {
      name: "class body",
      source: ["class A {", "  // c", "}"],
      append: (ast) =>
        ast.program.body[0].body.body.push(
          b.methodDefinition(
            "method",
            b.identifier("m"),
            b.functionExpression(null, [], b.blockStatement([])),
          ),
        ),
      pretty: ["class A {", "  // c", "}"],
      changed: ["class A {", "  // c", "  m() {}", "}"],
    },
    {
      name: "call, block comment",
      source: ["f(/* c */);"],
      append: (ast) =>
        ast.program.body[0].expression.arguments.push(b.literal(1)),
      pretty: ["f(/* c */);"],
      changed: ["f(/* c */ 1);"],
    },
    {
      name: "new, line comment",
      source: ["new A(", "  // c", ");"],
      append: (ast) =>
        ast.program.body[0].expression.arguments.push(b.literal(1)),
      pretty: ["new A(", "  // c", ");"],
      changed: ["new A(", "  // c", "  1", ");"],
    },
    {
      name: "exported function, line comment",
      source: ["export function f(", "  // c", ") {}"],
      append: (ast) =>
        ast.program.body[0].declaration.params.push(b.identifier("a")),
      pretty: ["export function f(", "  // c", ") {}"],
      changed: ["export function f(", "  // c", "  a", ") {}"],
    },
    {
      name: "arrow function, several comments",
      source: ["const f = (/* c */ /* d */) => {};"],
      append: (ast) => declaration(ast).init.params.push(b.identifier("a")),
      pretty: ["const f = (", "  /* c */", "  /* d */", ") => {};"],
      changed: ["const f = (", "  /* c */", "  /* d */", "  a", ") => {};"],
    },
    {
      name: "method, block comment",
      source: ["class A {", "  m(/* c */) {}", "}"],
      append: (ast) => {
        const [method] = ast.program.body[0].body.body;
        (method.value || method).params.push(b.identifier("a"));
      },
      pretty: ["class A {", "  m(/* c */) {}", "}"],
      changed: ["class A {", "  m(/* c */ a) {}", "}"],
    },
    {
      name: "program",
      source: ["// c", ""],
      append: (ast) =>
        ast.program.body.push(
          b.expressionStatement(b.callExpression(b.identifier("done"), [])),
        ),
      pretty: ["// c"],
      changed: ["// c", "done();"],
    },
    {
      name: "TS interface body",
      parsers: ["typescript"],
      source: ["interface I {", "  // c", "}"],
      append: (ast) => ast.program.body[0].body.body.push(tsProperty()),
      pretty: ["interface I {", "  // c", "}"],
      changed: ["interface I {", "  // c", "  a: number;", "}"],
    },
    {
      name: "TS type literal",
      parsers: ["typescript"],
      source: ["type T = {", "  // c", "};"],
      append: (ast) =>
        ast.program.body[0].typeAnnotation.members.push(tsProperty()),
      pretty: ["type T = {", "  // c", "};"],
      changed: ["type T = {", "  // c", "  a: number;", "};"],
    },
    {
      name: "TS namespace body",
      parsers: ["typescript"],
      source: ["namespace N {", "  // c", "}"],
      append: (ast) =>
        ast.program.body[0].body.body.push(
          b.expressionStatement(b.identifier("x")),
        ),
      pretty: ["namespace N {", "  // c", "}"],
      changed: ["namespace N {", "  // c", "  x;", "}"],
    },
    {
      name: "Flow tuple type",
      parsers: ["flow", "babel"],
      source: ["type T = [/* c */];"],
      append: (ast) =>
        ast.program.body[0].right.types.push(b.numberTypeAnnotation()),
      pretty: ["type T = [", "  /* c */", "];"],
      changed: ["type T = [", "  /* c */", "  number", "];"],
    },
    {
      name: "JSX, block comment",
      parsers: ["babel", "esprima", "flow"],
      source: ["<div>{/* c */}</div>;"],
      append: (ast) =>
        ast.program.body[0].expression.children.push(b.jsxText("text")),
      pretty: ["<div>{/* c */}</div>;"],
      changed: ["<div>{/* c */}text</div>;"],
    },
    {
      name: "JSX, line comment",
      parsers: ["babel", "esprima", "flow"],
      source: ["<div>{", "  // c", "}</div>;"],
      append: (ast) =>
        ast.program.body[0].expression.children.push(b.jsxText("text")),
      pretty: ["<div>{", "    // c", "  }</div>;"],
      changed: ["<div>{", "    // c", "  }text</div>;"],
    },
  ];

  danglingCases.forEach(function (testCase) {
    if (testCase.parsers && !testCase.parsers.includes(parserName)) {
      return;
    }

    pit("preserves dangling comments: " + testCase.name, function () {
      const source = testCase.source.join(eol);
      const ast = recast.parse(source, { parser });
      assert.strictEqual(recast.print(ast).code, source);
      assert.strictEqual(
        recast.prettyPrint(ast, { tabWidth: 2 }).code.trimEnd(),
        testCase.pretty.join(eol),
      );

      testCase.append(ast);
      // trimEnd: esprima drops the program's trailing newline and the other
      // parsers keep it.
      assert.strictEqual(
        recast.print(ast, { tabWidth: 2 }).code.trimEnd(),
        testCase.changed.join(eol),
      );
    });
  });

  pit("should attach to program.body[0] instead of program", function () {
    const code = [
      "// comment 1",
      "var a;",
      "// comment 2",
      "var b;",
      "if (true) {",
      "  // comment 3",
      "  var c;",
      "}",
    ].join("\n");

    const ast = recast.parse(code, { parser });

    assert.ok(!ast.program.comments);

    const aDecl = ast.program.body[0];
    n.VariableDeclaration.assert(aDecl);
    assert.strictEqual(aDecl.comments.length, 1);
    assert.strictEqual(aDecl.comments[0].leading, true);
    assert.strictEqual(aDecl.comments[0].trailing, false);
    assert.strictEqual(aDecl.comments[0].value, " comment 1");

    const bDecl = ast.program.body[1];
    n.VariableDeclaration.assert(bDecl);
    assert.strictEqual(bDecl.comments.length, 1);
    assert.strictEqual(bDecl.comments[0].leading, true);
    assert.strictEqual(bDecl.comments[0].trailing, false);
    assert.strictEqual(bDecl.comments[0].value, " comment 2");

    const cDecl = ast.program.body[2].consequent.body[0];
    n.VariableDeclaration.assert(cDecl);
    assert.strictEqual(cDecl.comments.length, 1);
    assert.strictEqual(cDecl.comments[0].leading, true);
    assert.strictEqual(cDecl.comments[0].trailing, false);
    assert.strictEqual(cDecl.comments[0].value, " comment 3");
  });

  pit("should not collapse multi line function definitions", function () {
    const code = [
      "var obj = {",
      "  a(",
      "    /*before*/ param",
      "  ) /*after*/ {",
      "  },",
      "};",
    ].join(eol);

    const ast = recast.parse(code, { parser });
    const printer = new Printer({
      tabWidth: 2,
    });

    assert.strictEqual(printer.print(ast).code, code);
  });

  pit("keeps the comments around and inside an exported value", function () {
    [
      "export default /* a */ b;",
      "export default b /* a */;",
      "export default // a" + eol + "b;",
      "export default /* a */ `b`;",
      "export default /* a */ [];",
      "export default /* a */ b(c);",
      "export default b(c) /* a */;",
      "export default /* a */ {" + eol + "  // b" + eol + "};",
      "export default [" + eol + "  // a" + eol + "];",
      "export /* a */ const b = 1;",
      "export {" + eol + "  // a" + eol + "};",
    ].forEach(function (code) {
      const ast = recast.parse(code, { parser });
      assert.strictEqual(recast.prettyPrint(ast, { tabWidth: 2 }).code, code);
    });
  });

  pit("can add specifiers to an export with a comment", function () {
    const [x, y] = [b.identifier("x"), b.identifier("y")];
    const [specifierX, specifierY] = [x, y].map((id) =>
      b.exportSpecifier.from({ local: id, exported: id }),
    );
    const code = ["export {", "  // a", "};"].join(eol);

    [
      [[specifierX], null, ["export {", "  // a", "  x", "};"]],
      [
        [specifierX, specifierY],
        b.literal("b"),
        ["export {", "  // a", "  x,", "  y", '} from "b";'],
      ],
      [
        [b.exportNamespaceSpecifier(x)],
        b.literal("b"),
        ["export // a", '* as x from "b";'],
      ],
      [
        [b.exportBatchSpecifier()],
        b.literal("b"),
        ["export // a", '* from "b";'],
      ],
    ].forEach(function ([specifiers, source, expected]: any) {
      const ast = recast.parse(code, { parser });
      ast.program.body[0].specifiers.push(...specifiers);
      ast.program.body[0].source = source;
      assert.strictEqual(
        recast.print(ast, { tabWidth: 2 }).code,
        expected.join(eol),
      );
    });
  });

  pit("can add a declaration to an export with a comment", function () {
    const code = ["export {", "  // a", "};"].join(eol);
    const ast = recast.parse(code, { parser });
    ast.program.body[0].declaration = b.variableDeclaration("const", [
      b.variableDeclarator(b.identifier("x"), b.literal(1)),
    ]);
    assert.strictEqual(
      recast.print(ast).code,
      ["export // a", "const x = 1;"].join(eol),
    );
  });

  pit("keeps the comments of a declaration outside a new export", function () {
    const exportNamed = (node: any) => b.exportNamedDeclaration(node);
    const exportDefault = (node: any) => b.exportDefaultDeclaration(node);

    [
      [
        exportNamed,
        ["/**", " * Adds.", " */", "function add(a, b) {}"],
        ["/**", " * Adds.", " */", "export function add(a, b) {}"],
      ],
      [
        exportNamed,
        ["// a", "const b = 1; // c"],
        ["// a", "export const b = 1; // c"],
      ],
      [
        exportNamed,
        ["/* a */ const b = 1; /* c */"],
        ["/* a */ export const b = 1; /* c */"],
      ],
      [
        exportDefault,
        ["// a", "class B {} // c"],
        ["// a", "export default class B {} // c"],
      ],
      // These comments were after the export keyword before.
      [
        ({ declaration }: any) => exportNamed(declaration),
        ["export default /* a */ function b() {}"],
        ["export /* a */ function b() {}"],
      ],
    ].forEach(function ([edit, source, expected]: any) {
      const ast = recast.parse(source.join(eol), { parser });
      ast.program.body[0] = edit(ast.program.body[0]);
      assert.strictEqual(recast.print(ast).code, expected.join(eol));
      assert.strictEqual(
        recast.prettyPrint(ast, { tabWidth: 2 }).code,
        expected.join(eol),
      );
    });
  });

  pit("prints the comments of a new declaration in an export", function () {
    const ast = recast.parse(["// a", "export default b;"].join(eol), {
      parser,
    });
    const declaration = b.functionDeclaration(
      b.identifier("c"),
      [],
      b.blockStatement([]),
    );
    declaration.comments = [b.commentLine(" d", true, false)];
    ast.program.body[0].declaration = declaration;
    assert.strictEqual(
      recast.print(ast).code,
      ["// a", "// d", "export default function c() {}"].join(eol),
    );
  });

  pit("can add a property to an exported object with a comment", function () {
    const ast = recast.parse("export default {" + eol + "  // a" + eol + "};", {
      parser,
    });
    ast.program.body[0].declaration.properties.push(
      b.property("init", b.identifier("b"), b.literal(1)),
    );
    assert.strictEqual(
      recast.print(ast).code,
      ["export default {", "  // a", "  b: 1", "};"].join(eol),
    );
  });

  pit("should be pretty-printable in illegal positions", function () {
    const code = [
      "var sum = function /*anonymous*/(/*...args*/) /*int*/ {",
      "  // TODO",
      "};",
    ].join(eol);

    const ast = recast.parse(code, { parser });
    const funExp = ast.program.body[0].declarations[0].init;
    n.FunctionExpression.assert(funExp);

    funExp.original = null;

    const comments = funExp.body.comments;
    assert.strictEqual(comments.length, 3);
    funExp.id = comments.shift();
    funExp.params.push(funExp.comments.shift());
    funExp.body.body.push(comments.pop());

    assert.strictEqual(recast.print(ast).code, code);
  });

  pit(
    "should preserve correctness when a return expression has a comment",
    function () {
      const code = ["function f() {", "  return 3;", "}"].join(eol);

      const ast = recast.parse(code, { parser });
      ast.program.body[0].body.body[0].argument.comments = [b.line("Foo")];

      assert.strictEqual(
        recast.print(ast).code,
        [
          "function f() {",
          "  return (",
          "    //Foo",
          "    3",
          "  );",
          "}",
        ].join(eol),
      );
    },
  );

  pit("should wrap a throw argument with a leading comment", function () {
    const ast = recast.parse("throw err;", { parser });
    ast.program.body[0].argument.comments = [b.line(" report")];

    const expected = ["throw (// report", "err);"].join(eol);
    assert.strictEqual(recast.print(ast).code, expected);
    assert.strictEqual(recast.prettyPrint(ast).code, expected);
    recast.parse(expected, { parser });
  });

  pit("should wrap a throw argument with a leftmost comment", function () {
    const ast = recast.parse("throw err  ||  fallback", { parser });
    ast.program.body[0].argument.left.comments = [b.line(" report")];

    const output = recast.print(ast).code;
    assert.strictEqual(
      output,
      ["throw (// report", "err  ||  fallback)"].join(eol),
    );
    recast.parse(output, { parser });
  });

  pit("should keep a thrown destructuring assignment valid", function () {
    const ast = recast.parse("throw [err] = errors;", { parser });
    ast.program.body[0].argument.left.comments = [b.line(" report")];

    const output = recast.print(ast).code;
    assert.strictEqual(
      output,
      ["throw (// report", "[err] = errors);"].join(eol),
    );
    recast.parse(output, { parser });
  });

  pit("should preserve parentheses around a throw argument", function () {
    const ast = recast.parse("throw (err);", { parser });
    ast.program.body[0].argument.comments = [b.line(" report")];

    assert.strictEqual(
      recast.print(ast).code,
      ["throw (// report", "err);"].join(eol),
    );
  });

  pit(
    "should keep a statement after a property named throw separate",
    function () {
      const ast = recast.parse(["x.throw", "foo()"].join(eol), { parser });
      ast.program.body[1].expression.callee.comments = [b.line(" report")];

      const output = recast.print(ast).code;
      assert.strictEqual(output, ["x.throw", "// report", "foo()"].join(eol));
      assert.strictEqual(
        recast.parse(output, { parser }).program.body.length,
        2,
      );
    },
  );

  pit(
    "should wrap in parens when the return expression has nested leftmost comment",
    function () {
      const code = ["function f() {", "  return 1 + 2;", "}"].join(eol);

      const ast = recast.parse(code, { parser });
      ast.program.body[0].body.body[0].argument.left.comments = [b.line("Foo")];

      assert.strictEqual(
        recast.print(ast).code,
        [
          "function f() {",
          "  return (",
          "    //Foo",
          "    1 + 2",
          "  );",
          "}",
        ].join(eol),
      );
    },
  );

  pit(
    "should not wrap in parens when the return expression has an interior comment",
    function () {
      const code = ["function f() {", "  return 1 + 2;", "}"].join(eol);

      const ast = recast.parse(code, { parser });
      ast.program.body[0].body.body[0].argument.right.comments = [
        b.line("Foo"),
      ];

      assert.strictEqual(
        recast.print(ast).code,
        ["function f() {", "  return 1 + //Foo", "  2;", "}"].join(eol),
      );
    },
  );

  pit("should correctly handle a lonesome comment (alt 1)", function () {
    const code = ["", "// boo", ""].join(eol);

    const ast = recast.parse(code);

    assert.strictEqual(recast.print(ast).code, ["", "// boo", ""].join(eol));
  });

  pit(
    "should correctly handle a not-so-lonesome comment (alt 2 - trailing whitespace)",
    function () {
      const code = ["", "// boo ", ";"].join(eol);

      const ast = recast.parse(code);

      assert.strictEqual(
        recast.print(ast).code,
        ["", "// boo ", ";"].join(eol),
      );
    },
  );

  pit(
    "should correctly handle a lonesome comment (alt 3 - trailing whitespace)",
    function () {
      const code = ["", "// boo ", ""].join(eol);

      const ast = recast.parse(code);

      assert.strictEqual(recast.print(ast).code, ["", "// boo ", ""].join(eol));
    },
  );

  pit(
    "should not reformat a return statement that is not modified",
    function () {
      const code = [
        "function f() {",
        "  return      {",
        "    a:     1,",
        "    b: 2,",
        "  };",
        "}",
      ].join(eol);

      const ast = recast.parse(code, { parser });

      assert.strictEqual(recast.print(ast).code, code);
    },
  );

  pit(
    "should correctly handle a removing the argument from a return",
    function () {
      const code = ["function f() {", "  return 'foo';", "}"].join(eol);

      const ast = recast.parse(code, { parser });
      ast.program.body[0].body.body[0].argument = null;

      assert.strictEqual(
        recast.print(ast).code,
        ["function f() {", "  return;", "}"].join(eol),
      );
    },
  );

  // See issue #391.
  pit("can edit the comment after a return argument", function () {
    const ast = recast.parse("function f() {\n  return x/*old*/;\n}", {
      parser,
    });
    ast.program.body[0].body.body[0].argument.comments[0].value = "new";
    assert.strictEqual(
      recast.print(ast).code,
      "function f() {\n  return x/*new*/;\n}",
    );
  });

  pit("keeps the argument of yield after a comment", function () {
    [
      ["// a\nb()", "yield (\n    // a\n    b()\n  );"],
      ["/* a\n */ b()", "yield (\n    /* a\n"],
      ["// a\nb().c", "yield (\n    // a\n    b().c\n  );"],
      ["/* a */ b()", "yield /* a */ b();"],
      ["/* a */ [\n// b\nb]", "yield /* a */ ["],
    ].forEach(function ([argument, expected]) {
      // Unlike yield, await can be followed by a line break.
      const ast = recast.parse(
        `async function f() {\n  await ${argument};\n}`,
        { parser },
      );
      const fn = ast.program.body[0];
      fn.async = false;
      fn.generator = true;
      const statement = fn.body.body[0];
      statement.expression = b.yieldExpression(statement.expression.argument);

      const { code } = recast.print(ast, { tabWidth: 2 });
      assert.ok(code.includes(expected.split("\n").join(eol)), code);
      const [printed] = recast.parse(code, { parser }).program.body[0].body
        .body;
      recast.types.astNodesAreEquivalent.assert(
        printed.expression.argument,
        statement.expression.argument,
      );
    });
  });

  pit("keeps the argument of yield before a // comment", function () {
    [
      ["  yield a // c", "    .b();"],
      ["  yield a // c", "    .b;"],
      ["  yield a // c", "    + b;"],
      ["  yield a.b // c", "    .d(e);"],
      ["  yield* a // c", "    .b();"],
    ].forEach(function (lines) {
      const source = ["function* f() {", ...lines, "}"].join(eol);
      const ast = recast.parse(source, { parser });
      const { code } = recast.prettyPrint(ast, { tabWidth: 2 });
      assert.ok(code.includes("// c"), code);
      recast.types.astNodesAreEquivalent.assert(
        recast.parse(code, { parser }).program.body[0].body,
        ast.program.body[0].body,
      );
    });
  });

  pit("keeps the argument of yield when a comment is added", function () {
    const parse = () =>
      recast.parse("function* f() {\n  yield a.b;\n  yield* a.b;\n}", {
        parser,
      });
    const parenthesized = ["  yield (", "    // c", "    a.b", "  );"];

    [(argument: any) => argument, (argument: any) => argument.object].forEach(
      function (getNode) {
        const ast = parse();
        const [first, second] = ast.program.body[0].body.body;
        [first, second].forEach(({ expression }) => {
          getNode(expression.argument).comments = [
            b.commentLine(" c", true, false),
          ];
        });
        assert.strictEqual(
          recast.print(ast).code,
          [
            "function* f() {",
            ...parenthesized,
            "  yield* // c",
            "  a.b;",
            "}",
          ].join(eol),
        );
      },
    );
  });

  pit("keeps the argument of yield when a comment is edited", function () {
    const parenthesized = (argument: string) =>
      ["yield (", "    /* c", "     */ " + argument, "  );"].join(eol);

    [
      ["yield /* */ a.b;", parenthesized("a.b")],
      ["yield /* */ (a, b);", parenthesized("(a, b)")],
      // A line break is not allowed between yield and * either.
      ["yield /* */ * a.b;", ["yield* /* c", "   */ a.b;"].join(eol)],
      // These can be patched.
      [
        "yield  (/* */ a.b);",
        ["yield  (/* c", "           */ a.b);"].join(eol),
      ],
      ["yield*  /* */ a.b;", ["yield*  /* c", "           */ a.b;"].join(eol)],
      ["/* */ yield  a.b;", ["/* c", "   */ yield  a.b;"].join(eol)],
    ].forEach(function ([statement, expected]) {
      const ast = recast.parse(
        ["function* f() {", "  " + statement, "}"].join(eol),
        { parser },
      );
      recast.visit(ast, {
        visitComment(path) {
          path.value.value = " c\n ";
          return false;
        },
      });
      assert.strictEqual(
        recast.print(ast, { tabWidth: 2 }).code,
        ["function* f() {", "  " + expected, "}"].join(eol),
      );
    });
  });

  pit("doesn't change parentheses that yield already has", function () {
    const code = [
      "function* f() {",
      "  yield (",
      "    // a",
      "    b(c)",
      "  );",
      "}",
    ].join(eol);
    const ast = recast.parse(code, { parser });
    ast.program.body[0].body.body[0].expression.argument.callee.name = "d";
    assert.strictEqual(recast.print(ast).code, code.replace("b(c)", "d(c)"));
  });

  pit("can edit a trailing comment and add a statement", function () {
    const ast = recast.parse("a(); // old\nb();", { parser });
    ast.program.body[0].comments[0].value = " new";
    ast.program.body.push(b.expressionStatement(b.identifier("c")));
    assert.strictEqual(recast.print(ast).code, "a(); // new\nb();\nc;");
  });

  pit("puts a comment added after a // comment on a new line", function () {
    [
      [b.commentLine(" two", false, true), "// two"],
      [b.commentBlock(" two ", false, true), "/* two */"],
    ].forEach(([comment, printed]: any) => {
      const code = ["function f() {", "  a(); // one", "  b();", "}"];
      const ast = recast.parse(code.join(eol), { parser });
      ast.program.body[0].body.body[0].comments.push(comment);
      code.splice(2, 0, "  " + printed);
      assert.strictEqual(recast.print(ast).code, code.join(eol));
    });
  });

  pit("puts a comment moved after a // comment on a new line", function () {
    ["/* two */", "// two"].forEach((printed) => {
      const code = [
        "function f() {",
        "  a(); // one",
        "  b(); " + printed,
        "}",
      ];
      const ast = recast.parse(code.join(eol), { parser });
      const [a, b] = ast.program.body[0].body.body;
      a.comments.push(...b.comments.splice(0));
      code.splice(2, 1, "  " + printed, "  b();");
      assert.strictEqual(recast.print(ast).code, code.join(eol));
    });
  });

  // Babel also lists this comment among the trailingComments of a().
  pit("can edit a leading comment and remove a statement", function () {
    const ast = recast.parse("a();\n\n// old\nb();\nc();", { parser });
    ast.program.body[1].comments[0].value = " new";
    ast.program.body.pop();
    assert.strictEqual(recast.print(ast).code, "a();\n\n// new\nb();");
  });

  // See issue #297.
  pit("keeps the indentation of an edited block comment", function () {
    const code = [
      "class A {",
      "  /**",
      "   * @param {string} a",
      "",
      "   */",
      "  f(a) {}",
      "}",
    ].join(eol);
    const ast = recast.parse(code, { parser });
    const comment = ast.program.body[0].body.body[0].comments[0];
    comment.value = comment.value.replace("string", "number");
    assert.strictEqual(
      recast.print(ast).code,
      code.replace("string", "number"),
    );
  });

  pit("keeps the tabs before an edited block comment", function () {
    const options = { parser, tabWidth: 4, useTabs: true };
    const code = [
      "class A {",
      "\t/**",
      "\t * @param {string} a",
      "\t",
      "\t */",
      "\tf(a) {}",
      "}",
    ].join(eol);
    const ast = recast.parse(code, options);
    const comment = ast.program.body[0].body.body[0].comments[0];
    comment.value = comment.value.replace("string", "number");
    assert.strictEqual(
      recast.print(ast, options).code,
      code.replace("string", "number"),
    );
  });

  pit(
    "keeps the spaces of blank lines in an edited block comment",
    function () {
      ["", " ", "  ", "    "].forEach((blank) => {
        const code = [
          "class A {",
          "  /**",
          "   * @param {string} a",
          blank,
          "   */",
          "  f(a) {}",
          "}",
        ].join(eol);
        const ast = recast.parse(code, { parser });
        const comment = ast.program.body[0].body.body[0].comments[0];
        comment.value = comment.value.replace("string", "number");
        assert.strictEqual(
          recast.print(ast).code,
          code.replace("string", "number"),
        );
      });
    },
  );

  pit("indents a block comment with a new value", function () {
    [
      ["*\n * new\n ", "   * new", "   */"],
      // The old comment was on one line, so these spaces belong to the value.
      ["*\n   * new\n   ", "     * new", "     */"],
    ].forEach(([value, ...tail]) => {
      const ast = recast.parse(
        ["class A {", "  /** old */", "  f(a) {}", "}"].join(eol),
        { parser },
      );
      ast.program.body[0].body.body[0].comments[0].value = value;
      assert.strictEqual(
        recast.print(ast).code,
        ["class A {", "  /**", ...tail, "  f(a) {}", "}"].join(eol),
      );
    });
  });

  pit("keeps the whitespace of a new comment", function () {
    const ast = recast.parse("foo;", { parser });
    ast.program.body[0].comments = [b.commentBlock("*\n\tnew\n ", true, false)];
    assert.strictEqual(
      recast.print(ast, { tabWidth: 4 }).code,
      ["/**", "\tnew", " */", "foo;"].join(eol),
    );
  });

  pit("should preserve comments attached to EmptyStatement", function () {
    const code = [
      "removeThisStatement;",
      "// comment",
      ";(function() {})();",
    ].join(eol);

    const ast = recast.parse(code, { parser });
    ast.program.body.shift();

    assert.strictEqual(
      recast.print(ast).code,
      ["// comment", ";(function() {})();"].join(eol),
    );
  });

  pit(
    "does not duplicate outer comments when preserving an inner comment",
    function () {
      const code = "// before\nconst value = [/* inside */]; // after";
      const ast = recast.parse(code, { parser });
      ast.program.body[0].declarations[0].init.elements.push(b.literal(1));
      [recast.print(ast).code, recast.prettyPrint(ast).code].forEach(
        function (printed) {
          recast.parse(printed, { parser });
          ["before", "inside", "after"].forEach(function (comment) {
            assert.strictEqual(printed.split(comment).length - 1, 1);
          });
        },
      );
    },
  );

  pit(
    "preserves source mappings for a dangling comment in a changed array",
    function () {
      const code = "const value = [/* original */];";
      const ast = recast.parse(code, { parser, sourceFileName: "input.js" });
      ast.program.body[0].declarations[0].init.elements.push(b.literal(1));
      const printed = recast.print(ast, { sourceMapName: "output.js.map" });
      const before = printed.code
        .slice(0, printed.code.indexOf("original"))
        .split(/\r\n|\r|\n/);
      const consumer = new SourceMapConsumer(printed.map);
      assert.deepStrictEqual(
        consumer.originalPositionFor({
          line: before.length,
          column: before[before.length - 1].length,
        }),
        {
          source: "input.js",
          line: 1,
          column: code.indexOf("original"),
          name: null,
        },
      );
    },
  );

  pit(
    "should preserve comments attached to CallExpression argument",
    function () {
      const code = "testFunc (/** @type {string} */ (a), b);";
      const ast = recast.parse(code, { parser });
      const args = ast.program.body[0].expression.arguments;

      args.unshift(args[1]);
      const expected = "testFunc(b, /** @type {string} */ a, b);";

      assert.strictEqual(recast.print(ast).code, expected);
    },
  );

  pit("should preserve comments attached: no enclosed", function () {
    const code = [
      "hello.world; // has computed value",
      'hello["world"]; // has computed value',
    ].join(eol);

    const ast = recast.parse(code, { parser });

    const expected = [
      "hello.world; // has computed value",
      'hello["world"]; // has computed value',
    ].join(eol);

    assert.strictEqual(recast.print(ast).code, expected);
  });
  // Comments live in loc.tokens for the babel, babel-ts, typescript and flow
  // parsers, but not for esprima or acorn. Indexing the adjacent token without
  // skipping comments made hasParens miss the parenthesis and print a second
  // pair, so identical input round-tripped differently depending on the parser.
  [
    ["a leading line comment", "const a = (\n  // c\n  1\n);"],
    ["a trailing line comment", "const a = (\n  1\n  // c\n);"],
    ["a leading block comment", "const a = (\n  /* c */ 1\n);"],
    ["a trailing block comment", "const a = (\n  1 /* c */\n);"],
    ["comments on both sides", "const a = (\n  // a\n  1 /* b */\n);"],
  ].forEach(function ([description, code]) {
    pit("preserves parentheses around " + description, function () {
      const ast = recast.parse(code, { parser });
      assert.strictEqual(recast.print(ast).code, code);
    });
  });

  pit("keeps line comments out of the head of a loop", function () {
    [
      "for (let i = 0; // c\n  i < 3; i++) {}",
      "for (let i = 0, // c\n  j = 1; i < j; i++) {}",
      "for (let k // c\n  in o) {}",
      "for (let x // c\n  of xs) {}",
    ].forEach(function (code) {
      const ast = recast.parse(code, { parser });
      const output = recast.prettyPrint(ast, { tabWidth: 2 }).code;
      assert.ok(output.includes("// c" + eol), output);
      recast.types.astNodesAreEquivalent.assert(
        recast.parse(output, { parser }).program,
        ast.program,
      );
    });
  });

  pit("keeps a line comment in the head of a changed loop", function () {
    const ast = recast.parse(
      ["for (", "  let i = 0; // start", "  i < 3;", "  i++", ") {", "}"].join(
        eol,
      ),
      { parser },
    );
    ast.program.body[0].test = null;
    const { code } = recast.print(ast);
    assert.ok(code.includes("// start" + eol), code);
    recast.parse(code, { parser });
  });

  pit("keeps the next clause out of // comments after a block", function () {
    [
      "try {} // one\ncatch (e) {}",
      "try {} // one\nfinally {}",
      "try {} // {one}\ncatch (e) {} finally {}",
      "if (a) {} // {one}\nelse {}",
      "do {} // {one}\nwhile (a);",
      "try {} /* one */ // {two}\ncatch (e) {}",
    ].forEach(function (code) {
      const ast = recast.parse(code, { parser });
      const output = recast.prettyPrint(ast, { tabWidth: 2 }).code;
      assert.strictEqual(output, code);
    });
  });

  pit("keeps the next clause out of any other // comment", function () {
    [
      ["try {}\n  // {one}\ncatch (e) {}", "try {}\n// {one}\ncatch (e) {}"],
      ["if (a) {}\n  // {one}\nelse {}", "if (a) {}\n// {one}\nelse {}"],
      ["do {}\n  // {one}\nwhile (a);", "do {}\n// {one}\nwhile (a);"],
      ["if (a) b(); // {one}\nelse {}", "if (a)\n  b(); // {one}\nelse {}"],
      ["do b(); // {one}\nwhile (a);", "do\n  b(); // {one}\nwhile (a);"],
    ].forEach(function ([code, expected]) {
      const ast = recast.parse(code, { parser });
      const output = recast.prettyPrint(ast, { tabWidth: 2 }).code;
      assert.strictEqual(output, expected);
    });
  });

  pit("doesn't add a semicolon after the comment of a clause", function () {
    [
      ["if (a) b(); // one\nelse c();", "if (a)\n  b(); // one\nelse\n  c();"],
      ["if (a) b(); /* one */ else {}", "if (a)\n  b(); /* one */\nelse {}"],
      // The tab is printed as spaces.
      ["if (a) b(); /*\tone */ else {}", "if (a)\n  b(); /*  one */\nelse {}"],
      ["if (a) ; // one\nelse {}", "if (a)\n  ; // one\nelse {}"],
      [
        "if (a) /* one */ ; // two\nelse {}",
        "if (a)\n  /* one */ ; // two\nelse {}",
      ],
      ["if (a)\n  // one\n  ;\nelse {}", "if (a) // one\n;\nelse {}"],
      ["do b(); /* one */ while (a);", "do\n  b(); /* one */\nwhile (a);"],
      [
        "do b(); /* one */ // two\nwhile (a);",
        "do\n  b(); /* one */ // two\nwhile (a);",
      ],
    ].forEach(function ([code, expected]) {
      const ast = recast.parse(code, { parser });
      const output = recast.prettyPrint(ast, { tabWidth: 2 }).code;
      assert.strictEqual(output, expected);
      recast.parse(output, { parser });
    });
  });

  pit("adds the semicolon of a reused clause before its comments", function () {
    [
      ["b()", "b();"],
      ["b() // one", "b(); // one"],
      ['b("; // c") // one', 'b("; // c"); // one'],
      ["b() /* one */ // two", "b(); /* one */ // two"],
      ["b() /* one\n two */", "b(); /* one\n two */"],
      ["x = {} /* one */", "x = {}; /* one */"],
      ["x = {\n  y: 1\n}", "x = {\n  y: 1\n};"],
      ["while (c) x = {} // one", "while (c) x = {}; // one"],
      ["while (c) {} // one", "while (c) {} // one"],
    ].forEach(function ([clause, expected]) {
      const code = `if (a) ${clause}\nelse {}\n(d);`;
      const ast = recast.parse(code, { parser });
      const { consequent } = ast.program.body[0];
      // Without its semicolon, a clause can run into the else or into (d).
      ast.program.body[0] = b.ifStatement(
        b.identifier("z"),
        consequent,
        consequent,
      );
      const output = recast.print(ast).code;
      assert.strictEqual(
        output.replace(/\s+/g, " "),
        `if (z) ${expected} else ${expected} (d);`.replace(/\s+/g, " "),
      );
      recast.types.astNodesAreEquivalent.assert(
        recast.parse(output, { parser }).program,
        ast.program,
      );
    });
  });

  pit("adds the semicolon of a clause before nested comments", function () {
    const ast = recast.parse("while (a) b()", { parser });
    const [loop] = ast.program.body;
    loop.body.comments = [b.commentBlock(" one ", false, true)];
    ast.program.body[0] = b.ifStatement(
      b.identifier("z"),
      loop,
      b.blockStatement([]),
    );
    assert.strictEqual(
      recast.print(ast, { tabWidth: 2 }).code,
      "if (z)\n  while (a) b();/* one */\nelse {}",
    );
  });

  pit("adds no semicolon to a clause that ends with a block", function () {
    [
      "try {} finally {}",
      "try {} catch (e) {}",
      "function f() {}",
      "while (a) {}",
    ].forEach(function (code) {
      const block = b.commentBlock(" one ", false, true);
      const line = b.commentLine(" one", false, true);
      [block, line].forEach(function (comment) {
        const ast = recast.parse(code, { parser });
        const [clause] = ast.program.body;
        const lastBlock = clause.finalizer || (clause.handler ?? clause).body;
        lastBlock.comments = [comment];
        ast.program.body[0] = b.ifStatement(
          b.identifier("z"),
          clause,
          b.blockStatement([]),
        );
        const printedComment = comment === block ? "/* one */" : "// one";
        assert.strictEqual(
          recast.print(ast, { tabWidth: 2 }).code,
          `if (z)\n  ${code}${printedComment}\nelse {}`,
        );
      });
    });
  });

  pit("adds a finally clause after a // comment", function () {
    const ast = recast.parse("try {\n  a();\n} // one\ncatch (e) {}", {
      parser,
    });
    ast.program.body[0].finalizer = b.blockStatement([]);
    assert.strictEqual(
      recast.print(ast).code,
      "try {\n  a();\n} // one\ncatch (e) {} finally {}",
    );
  });

  // See issue #509.
  pit("keeps comments before a parenthesized branch", function () {
    [
      ["x = a ? /* b */ (b) : c;", "x = y ? /* b */ (b) : c;"],
      ["x = a /* a */ ? /* b */ (b) : c;", "x = y ? /* b */ (b) : c;"],
      ["x = a ? /* 1 */ (/* 2 */ b) : c;", "x = y ? /* 1 */ (/* 2 */ b) : c;"],
      ["x = a ?\n// b\n(b) : c;", "x = y ?\n// b\n(b) : c;"],
    ].forEach(function ([code, expected]) {
      const ast = recast.parse(code, { parser });
      ast.program.body[0].expression.right.test = b.identifier("y");
      assert.strictEqual(recast.print(ast).code, expected);
    });
  });

  pit("keeps comments on their side of an operator", function () {
    [
      ["x = /* a */ (a);", "x = /* a */ a;"],
      ["x = a /* a */ + (b);", "x = a /* a */ + b;"],
      ["x = a + /* b */ (b);", "x = a + /* b */ b;"],
      ["x = [a, /* b */ (b)];", "x = [a, /* b */ b];"],
      ["x = a => /* b */ (b);", "x = a => /* b */ b;"],
      ["x = a ? b : /* c */ (c);", "x = a ? b : /* c */ c;"],
      ["x = { a: /* b */ (b) };", "x = {\n  a: /* b */ b\n};"],
      ["new F(/* a */ (a));", "new F(/* a */ a);"],
    ].forEach(function ([code, expected]) {
      const ast = recast.parse(code, { parser });
      assert.strictEqual(
        recast.prettyPrint(ast, { tabWidth: 2 }).code,
        expected.split("\n").join(eol),
      );
    });
  });

  const templateComments = [
    ["x = `${// a\na}`;", "x = `${// a\na}`;"],
    ["x = `b${ // a\n  a\n}c`;", "x = `b${// a\na}c`;"],
    ["x = `b${\n  a // a\n}c`;", "x = `b${// a\na}c`;"],
    ["x = `b${/* a */ a}c`;", "x = `b${/* a */ a}c`;"],
    ["x = `b${a /* a */}c`;", "x = `b${a /* a */}c`;"],
    ["x = `${a /* a */}${/* b */ b}`;", "x = `${a /* a */}${/* b */ b}`;"],
    ["x = `${a}${ // b\n  b}`;", "x = `${a}${// b\nb}`;"],
    ["x = f`b${ // a\n  a}`;", "x = f`b${// a\na}`;"],
  ];
  if (parserName === "typescript") {
    templateComments.push([
      "type A = `b${ // a\n  string}c`;",
      "type A = `b${// a\nstring}c`;",
    ]);
  }

  templateComments.forEach(function ([code, expected]) {
    pit("keeps comments out of the text in " + code, function () {
      const ast = recast.parse(code, { parser });
      assert.strictEqual(
        recast.prettyPrint(ast).code,
        expected.split("\n").join(eol),
      );
    });
  });

  // Esprima's positions of the text next to a comment are wrong, so printing an
  // edited template with it still duplicates the ${ here.
  if (parserName !== "esprima") {
    pit("keeps comments out of the text of an edited template", function () {
      const code = [
        "x = css`",
        "  color: ${ // the brand color",
        "    brand",
        "  };",
        "`;",
      ].join(eol);
      const ast = recast.parse(code, { parser });
      const { quasi } = ast.program.body[0].expression.right;
      quasi.expressions.push(b.identifier("extra"));
      quasi.quasis.push(b.templateElement({ cooked: "", raw: "" }, true));

      const printed = recast.print(ast).code;
      assert.ok(printed.includes("${// the brand color" + eol), printed);

      const reparsed = recast.parse(printed, { parser }).program.body[0]
        .expression.right.quasi;
      assert.deepEqual(
        reparsed.quasis.map((element: any) => element.value.raw),
        ["\n  color: ", ";\n", ""],
      );
      assert.deepEqual(
        reparsed.expressions.map((expression: any) => expression.name),
        ["brand", "extra"],
      );
    });
  }

  // These parentheses belong to the enclosing node and don't wrap the next one.
  const casesBeforeOtherParens = [
    ["function f /* f */ (a) {}", "function f /* f */(a) {}"],
    ["function f /* 1 */ /* 2 */ (a) {}", "function f /* 1 */ /* 2 */(a) {}"],
    ["new F /* F */ (a);", "new F /* F */(a);"],
    ["f /* 1 */ (/* 2 */ (a));", "f /* 1 */(/* 2 */ a);"],
    ["class A { [k] /* k */ (a) {} }", "class A {\n  [k /* k */](a) {}\n}"],
    ["x = { [k] /* k */ (a) {} };", "x = {\n  [k /* k */](a) {}\n};"],
    ["do {} while /* b */ (a);", "do {} /* b */\nwhile (a);"],
  ];
  if (["babel", "flow", "typescript"].includes(parserName)) {
    casesBeforeOtherParens.push(["f?. /* f */ (a);", "f /* f */?.(a);"]);
  }
  if (parserName === "typescript") {
    casesBeforeOtherParens.push(
      [
        "class A { m? /* m */ (a): void }",
        "class A {\n  m /* m */?(a): void;\n}",
      ],
      [
        "interface I { m? /* m */ (a): void }",
        "interface I {\n  m /* m */?(a): void;\n}",
      ],
    );
  }

  casesBeforeOtherParens.forEach(function ([code, expected]) {
    pit("keeps the comment outside the parentheses in " + code, function () {
      const ast = recast.parse(code, { parser });
      assert.strictEqual(
        recast.prettyPrint(ast, { tabWidth: 2 }).code,
        expected.split("\n").join(eol),
      );
    });
  });

  pit("keeps the label of a jump that has a comment", function () {
    const code = [
      "outer: for (const row of rows) {",
      "  for (const cell of row) {",
      "    if (cell) continue outer // next row",
      "    ;[cell].forEach(use)",
      "    break outer // done",
      "    ;",
      "  }",
      "}",
    ].join(eol);

    assert.strictEqual(
      recast.prettyPrint(recast.parse(code, { parser }), { tabWidth: 2 }).code,
      [
        "outer:",
        "for (const row of rows) {",
        "  for (const cell of row) {",
        "    if (cell) // next row",
        "    continue outer;",
        "",
        "    [cell].forEach(use);",
        "",
        "    // done",
        "    break outer;",
        "  }",
        "}",
      ].join(eol),
    );
  });

  pit("keeps the label of a jump that gets a line comment", function () {
    const ast = recast.parse("a: for (;;) { break a; }", { parser });
    recast.types.visit(ast, {
      visitBreakStatement(path) {
        path.node.label!.comments = [b.commentLine(" done", true, false)];
        return false;
      },
    });
    const { code } = recast.print(ast);
    recast.types.visit(recast.parse(code, { parser }), {
      visitBreakStatement(path) {
        assert.strictEqual(path.node.label?.name, "a", code);
        return false;
      },
    });
  });

  pit("keeps comments in the default of a shorthand property", function () {
    const code = [
      "function load({",
      "  onError /* a */ = /* b */ error => {",
      "    // Never throw from here.",
      "    log(error);",
      "  }",
      "}) {}",
    ].join(eol);
    const ast = recast.parse(code, { parser });

    recast.types.visit(ast, {
      visitArrowFunctionExpression(path) {
        path
          .get("body", "body")
          .push(b.expressionStatement(b.identifier("done")));
        return false;
      },
    });
    assert.strictEqual(
      recast.print(ast).code,
      code.replace("log(error);", "log(error);" + eol + "    done;"),
    );

    assert.strictEqual(
      recast.prettyPrint(recast.parse(code, { parser }), { tabWidth: 2 }).code,
      [
        "function load(",
        "  {",
        "    onError /* a */ = /* b */ error => {",
        "      // Never throw from here.",
        "      log(error);",
        "    }",
        "  }",
        ") {}",
      ].join(eol),
    );
  });

  pit("keeps code on the same line out of new line comments", function () {
    const other = "foo(a); // why" + eol + "bar();";
    const getOther = () => recast.parse(other, { parser }).program.body[0];
    const getBody = (program: any) => {
      const [{ consequent, expression }] = program.body;
      return (consequent || expression.arguments[0].body).body;
    };

    for (const [source, getStatements, expected] of [
      ["y(); z();", (program: any) => program.body, "foo(a); // why\nz();"],
      ["  if (x) { y() }", getBody, "  if (x) { foo(a); // why\n  }"],
      [
        "f(function () { y(); });",
        getBody,
        "f(function () { foo(a); // why\n});",
      ],
      [
        "if (x) { y(); /* o */ z() }",
        getBody,
        "if (x) { foo(a); // why\n/* o */ z() }",
      ],
      ["if (x) {\n  y(); // old\n}", getBody, "if (x) {\n  foo(a); // why\n}"],
    ] as const) {
      const ast = recast.parse(source, { parser });
      getStatements(ast.program)[0] = getOther();
      const { code } = recast.print(ast, { lineTerminator: "\n" });
      assert.strictEqual(code, expected);
    }

    const ast = recast.parse("if (x) y(); else z();", { parser });
    ast.program.body[0].consequent = getOther();
    assert.strictEqual(
      recast.print(ast, { lineTerminator: "\n" }).code,
      "if (x) foo(a); // why\nelse z();",
    );
  });

  pit("keeps code out of a line comment within a new node", function () {
    const comment = () => [b.commentLine(" why", false, true)];
    const fn = b.functionDeclaration(
      b.identifier("f"),
      [],
      b.blockStatement([]),
    );
    fn.comments = comment();
    const declarator = b.variableDeclarator(b.identifier("a"), b.literal(1));
    const declaration = b.variableDeclaration("const", [declarator]);
    declaration.comments = comment();
    const commented = b.variableDeclaration("const", [declarator]);
    commented.comments = [...comment(), b.commentBlock(" o ", false, true)];

    for (const node of [fn, declaration, commented]) {
      const ast = recast.parse("var x; export { x }; z();", { parser });
      ast.program.body[1] = b.exportNamedDeclaration(node);
      const { code } = recast.print(ast, { lineTerminator: "\n" });
      // A comment after the // comment starts a line of its own.
      assert.ok(/\/\/ why(;?\n|\n\/\* o \*\/;? ?)z\(\);$/.test(code), code);
    }

    const statement = b.expressionStatement(b.identifier("w"));
    statement.comments = comment();
    const ast = recast.parse("switch (x) { case 1: y(); case 2: z() }", {
      parser,
    });
    ast.program.body[0].cases[0] = b.switchCase(b.literal(3), [statement]);
    const { code } = recast.print(ast, { lineTerminator: "\n" });
    assert.ok(/\/\/ why\n\s*case 2: z\(\)/.test(code), code);
  });

  pit("keeps comments at the end of a switch case", function () {
    const ast = recast.parse(
      [
        "switch (x) {",
        "  case 1:",
        "    a();",
        "    // falls through",
        "  case 2: // b",
        "  case 3:",
        "    c();",
        "    break; // d",
        "  // e",
        "  default:",
        "    // f",
        "  // g",
        "}",
      ].join(eol),
      { parser },
    );
    const expected = [
      "switch (x) {",
      "case 1:",
      "  a();",
      "  // falls through",
      "case 2: // b",
      "case 3:",
      "  c();",
      "  break; // d",
      "// e",
      "default:",
      "  // f",
      "// g",
      "}",
    ];

    assert.strictEqual(
      recast.prettyPrint(ast, { tabWidth: 2 }).code,
      expected.join(eol),
    );

    const newCase = b.switchCase(b.identifier("y"), []);
    newCase.comments = [
      b.commentLine(" z", false, true),
      b.commentLine(" falls through", false, true),
    ];
    ast.program.body[0].cases.unshift(newCase);
    expected.splice(1, 0, "case y:", "  // z", "  // falls through");
    assert.strictEqual(recast.print(ast).code, expected.join(eol));
  });

  pit("adds a comment next to the comments of a switch case", function () {
    const code = ["switch (x) {", "case 1: // a", "case 2:", "  b();", "}"];
    for (const [comments, expected] of [
      [
        (a: any) => [b.commentLine(" c", false, true), a],
        ["case 1:", "  // c", "  // a"],
      ],
      [
        (a: any) => [a, b.commentLine(" c", false, true)],
        ["case 1: // a", "  // c"],
      ],
      [
        (a: any) => [b.commentBlock(" c ", false, true), a],
        ["case 1:", "  /* c */ // a"],
      ],
    ] as const) {
      const ast = recast.parse(code.join(eol), { parser });
      const [first] = ast.program.body[0].cases;
      first.comments = comments(first.comments[0]);
      assert.strictEqual(
        recast.print(ast).code,
        [code[0], ...expected, ...code.slice(2)].join(eol),
      );
    }
  });

  pit("adds no line break for comment text inside a string", function () {
    for (const literal of [
      b.stringLiteral("// why"),
      b.templateLiteral(
        [b.templateElement({ raw: "// why", cooked: "// why" }, true)],
        [],
      ),
    ]) {
      const ast = recast.parse("x++;", { parser });
      const argument = b.memberExpression(b.identifier("obj"), literal, true);
      argument.comments = [b.commentLine(" why", true, false)];
      ast.program.body[0].expression.argument = argument;
      const { code } = recast.print(ast, { lineTerminator: "\n" });
      assert.ok(/\]\+\+;$/.test(code), code);
    }
  });

  pit("finds a line comment with tabs or before a block comment", function () {
    for (const [comments, expected] of [
      [[b.commentLine("\twhy", false, true)], "//    why"],
      [[b.commentLine("  \twhy", false, true)], "//    why"],
    ] as const) {
      const ast = recast.parse("if (x) { y() }", { parser });
      ast.program.body[0].consequent.body[0].comments = comments;
      const { code } = recast.print(ast, {
        lineTerminator: "\n",
        tabWidth: 4,
      });
      assert.strictEqual(code, "if (x) { y();" + expected + "\n}");
    }

    // The block comment starts a line of its own, so the } can follow it.
    const ast = recast.parse("if (x) { y() }", { parser });
    ast.program.body[0].consequent.body[0].comments = [
      b.commentLine(" why", false, true),
      b.commentBlock(" o ", false, true),
    ];
    const { code } = recast.print(ast, { lineTerminator: "\n" });
    assert.ok(/^if \(x\) \{ y\(\);\/\/ why\n\/\* o \*\/ ?\}$/.test(code), code);
  });

  pit("prints a statement alone after adding a line comment", function () {
    const ast = recast.parse("if (x) y(); z();", { parser });
    const [statement] = ast.program.body;
    statement.consequent.comments = [b.commentLine(" why", false, true)];
    assert.strictEqual(
      recast.print(statement, { lineTerminator: "\n" }).code,
      "if (x) y();// why",
    );
  });

  pit("keeps code out of a line comment added to a statement", function () {
    const ast = recast.parse("if (x) { y() }", { parser });
    const [statement] = ast.program.body[0].consequent.body;
    statement.comments = [b.commentLine(" new", false, true)];
    assert.strictEqual(
      recast.print(ast, { lineTerminator: "\n" }).code,
      "if (x) { y();// new\n}",
    );
  });
}
