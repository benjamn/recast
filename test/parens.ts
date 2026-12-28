import assert from "assert";
import { parseExpression as parseBabelExpression } from "@babel/parser";
import * as esprima from "esprima";
import { parse } from "../lib/parser";
import { Printer } from "../lib/printer";
import * as acorn from "../parsers/acorn";
import * as babel from "../parsers/babel";
import * as typescript from "../parsers/typescript";
import * as types from "ast-types";
import { EOL as eol } from "os";

const acornParser = require("../parsers/acorn");
const babelParser = require("../parsers/babel");
const printer = new Printer();
const { namedTypes: n, builders: b, NodePath } = types;

function parseExpression(expr: any) {
  let ast: any = esprima.parse(expr);
  n.Program.assert(ast);
  ast = ast.body[0];
  return n.ExpressionStatement.check(ast) ? ast.expression : ast;
}

function check(expr: any) {
  const ast = parse(expr);
  const reprinted = printer.print(ast).code;
  assert.strictEqual(reprinted, expr);

  const expressionAst = parseExpression(expr);
  const generic = printer.printGenerically(expressionAst).code;
  types.astNodesAreEquivalent.assert(expressionAst, parseExpression(generic));
}

const operators = [
  "==",
  "!=",
  "===",
  "!==",
  "<",
  "<=",
  ">",
  ">=",
  "<<",
  ">>",
  ">>>",
  "+",
  "-",
  "*",
  "/",
  "%",
  "&", // TODO Missing from the Parser API.
  "|",
  "^",
  "in",
  "instanceof",
  "&&",
  "||",
];

describe("parens", function () {
  it("preserves parentheses as written in concise arrow bodies", function () {
    check("const a = b => function(a) {};");
    check("const a = b => function(a) {}();");
    check("const a = b => class {};");
    check("const a = b => ({ method() {} }).method();");
  });

  it("Arithmetic", function () {
    check("1 - 2");
    check("  2 +2 ");

    operators.forEach(function (op1) {
      operators.forEach(function (op2) {
        check("(a " + op1 + " b) " + op2 + " c");
        check("a " + op1 + " (b " + op2 + " c)");
      });
    });
  });

  it("Exponentiation", function () {
    // `**` is right-associative: `a ** b ** c` parses as `a ** (b ** c)`, so the
    // left operand needs parentheses to override that while the right does not.
    check("a ** b ** c");
    check("a ** b ** c ** d");
    check("(a ** b) ** c");
    check("(a ** b ** c) ** d");
    check("a ** b * c");
    check("a * b ** c");
  });

  it("Unary", function () {
    check("(-a).b");
    check("(+a).b");
    check("(!a).b");
    check("(~a).b");
    check("(typeof a).b");
    check("(void a).b");
    check("(delete a.b).c");
  });

  it("Update", function () {
    check("(a++).b");
    check("(a--).b");
    check("(++a).b");
    check("(--a).b");
    check("(a++)()");
    check("new (a++)");
  });

  (["++", "--"] as const).forEach(function (operator) {
    [false, true].forEach(function (prefix) {
      const operand = prefix ? operator + "a" : "a" + operator;

      it("should parenthesize " + operand + " in optional chains", function () {
        const update = b.updateExpression(operator, b.identifier("a"), prefix);
        const cases = [
          {
            node: b.optionalMemberExpression(
              update,
              b.identifier("b"),
              false,
              true,
            ),
            code: "(" + operand + ")?.b",
          },
          {
            node: b.optionalMemberExpression(
              update,
              b.identifier("b"),
              true,
              true,
            ),
            code: "(" + operand + ")?.[b]",
          },
          {
            node: b.optionalCallExpression(update, [], true),
            code: "(" + operand + ")?.()",
          },
        ];

        cases.forEach(function ({ node, code }) {
          assert.strictEqual(printer.print(node).code, code);
          assert.strictEqual(printer.printGenerically(node).code, code);
          types.astNodesAreEquivalent.assert(node, parseBabelExpression(code));
        });
      });
    });
  });

  it("Binary", function () {
    check("(a && b)()");
    check("typeof (a && b)");
    check("(a && b)[c]");
    check("(a && b).c");
  });

  it("Sequence", function () {
    check("(a, b)()");
    check("a(b, (c, d), e)");
    check("!(a, b)");
    check("a + (b, c) + d");
    check("var a = (1, 2), b = a + a;");
    check("(a, { b: 2 }).b");
    check("[a, (b, c), d]");
    check("({ a: (1, 2) }).a");
    check("(a, b) ? (a = 1, b = 2) : (c = 3)");
    check("a = (1, 2)");
  });

  it("NewExpression", function () {
    check("new (A || B)(x)");
    check("new (a + b)()");
    check("new (!a)()");
    check("new (() => {})()");
    check("new (factory())()");
    check("new (factory().ns.Ctor)(x)");
    check("new (a.b())");
    check("new (a.b())(c)");
    check("new a.b(c)");
    check("+new Date");
    check("(new Date).getTime()");
    check("new a");
    check("(new a)(b)");
    check("(new (a.b(c))(d))(e)");
    check("(new Date)['getTime']()");
    check('(new Date)["getTime"]()');
  });

  it("Numbers", function () {
    check("(1).foo");
    check("(-1).foo");
    check("+0");
    check("NaN.foo");
    check("(-Infinity).foo");
  });

  it("Assign", function () {
    check("!(a = false)");
    check("a + (b = 2) + c");
    check("(a = fn)()");
    check("(a = b) ? c : d");
    check("(a = b)[c]");
    check("(a = b).c");
  });

  it("Function", function () {
    check("a(function (){}.bind(this))");
    check("(function (){}).apply(this, arguments)");
    check("function f() { (function (){}).call(this) }");
    check("while (true) { (function (){}).call(this) }");
    check("() => ({a:1,b:2})");
    check("(x, y={z:1}) => x + y.z");
    check("a || ((x, y={z:1}) => x + y.z)");
  });

  it("ObjectLiteral", function () {
    check("a({b:c(d)}.b)");
    check("({a:b(c)}).a");
  });

  it("ArrowFunctionExpression", () => {
    check("(() => {})()");
    check("test(() => {})");

    check("(() => {}).test");
    check("test[() => {}]");

    check("(() => {}) + (() => {})");
  });

  it("AwaitExpression", function () {
    check("async () => (await a) && (await b)");
    check("async () => +(await a)");
    check("async () => (await f)()");
    check("async () => new (await C)");
    check("async () => [...(await obj)]");
    check("async () => (await a) ? b : c");
    check("async () => (await a).b");
    check("async () => await (a || b)");
    check("async () => await (a + b)");
    check("async () => await (a ? b : c)");
    check("async () => await (a = b)");
    check("async () => await (() => a)");
    check("async () => await -a");
    check("async () => await await a");
    check("async () => await (a, b)");
  });

  it("AwaitExpression without parentheses (issue #1191)", function () {
    check("async () => await a || await b");
    check("async () => a && await b");
    check("async () => await a + await b");
    check("async () => a ** await b");
    check("async () => !await a");
    check("async () => typeof await a");
    check("async () => [...await a]");
    check("async () => f(...await a)");
    check("async () => await a ? b : c");
  });

  it("AwaitExpression as an operand", function () {
    const print = (node: any) => printer.printGenerically(node).code;
    const [x, y] = [b.identifier("x"), b.identifier("y")];
    const aw = b.awaitExpression(x);

    // `await` is a unary operator, so these positions need no parentheses.
    assert.strictEqual(print(b.unaryExpression("!", aw)), "!await x");
    assert.strictEqual(print(b.unaryExpression("void", aw)), "void await x");
    assert.strictEqual(print(b.logicalExpression("||", aw, y)), "await x || y");
    assert.strictEqual(print(b.logicalExpression("??", y, aw)), "y ?? await x");
    assert.strictEqual(print(b.binaryExpression("*", aw, y)), "await x * y");
    assert.strictEqual(print(b.binaryExpression("**", y, aw)), "y ** await x");
    assert.strictEqual(
      print(b.conditionalExpression(aw, y, x)),
      "await x ? y : x",
    );
    assert.strictEqual(
      print(b.arrayExpression([b.spreadElement(aw)])),
      "[...await x]",
    );

    // These positions do.
    assert.strictEqual(
      print(b.binaryExpression("**", aw, y)),
      "(await x) ** y",
    );
    assert.strictEqual(print(b.memberExpression(aw, y)), "(await x).y");
    assert.strictEqual(print(b.memberExpression(aw, y, true)), "(await x)[y]");
    assert.strictEqual(print(b.callExpression(aw, [])), "(await x)()");
    assert.strictEqual(print(b.newExpression(aw, [])), "new (await x)()");
  });

  it("AwaitExpression argument", function () {
    const aw = (arg: any) =>
      printer.printGenerically(b.awaitExpression(arg)).code;
    const [x, y] = [b.identifier("x"), b.identifier("y")];

    assert.strictEqual(aw(b.logicalExpression("||", x, y)), "await (x || y)");
    assert.strictEqual(aw(b.binaryExpression("+", x, y)), "await (x + y)");
    assert.strictEqual(
      aw(b.conditionalExpression(x, y, x)),
      "await (x ? y : x)",
    );
    assert.strictEqual(aw(b.assignmentExpression("=", x, y)), "await (x = y)");
    assert.strictEqual(aw(b.yieldExpression(x)), "await (yield x)");
    assert.strictEqual(aw(b.unaryExpression("-", x)), "await -x");
  });

  it("as and satisfies expressions as unary operands", function () {
    const print = (node: any) => printer.printGenerically(node).code;
    const [x, y] = [b.identifier("x"), b.identifier("y")];
    const asExpr = b.tsAsExpression(x, b.tsNumberKeyword());
    const satisfies = b.tsSatisfiesExpression(x, b.tsNumberKeyword());

    // Without the parentheses, `| y` would become part of the type.
    assert.strictEqual(
      print(b.binaryExpression("|", b.awaitExpression(asExpr), y)),
      "await (x as number) | y",
    );
    assert.strictEqual(
      print(b.binaryExpression("|", b.awaitExpression(satisfies), y)),
      "await (x satisfies number) | y",
    );
    assert.strictEqual(
      print(
        b.binaryExpression(
          "|",
          b.awaitExpression(b.unaryExpression("-", asExpr)),
          y,
        ),
      ),
      "await -(x as number) | y",
    );
  });

  it("YieldExpression", function () {
    check("function* test () { return (yield a) && (yield b) }");
    check("function* test () { return +(yield a) }");
    check("function* test () { return (yield f)() }");
    check("function* test () { return new (yield C) }");
    check("function* test () { return [...(yield obj)] }");
    check("function* test () { return (yield a) ? b : c }");
    check("function* test () { return (yield a).b }");
    check("function* test () { yield yield foo }");
  });

  it("TaggedTemplateExpression", function () {
    check("(a || b)`x`");
    check("(a + b)`x`");
    check("(a ? b : c)`x`");
    check("(!a)`x`");
    check("(a++)`x`");
    check("(a = b)`x`");
    check("(() => {})`x`");
    check("async () => (await a)`x`");
    check("function* test () { return (yield a)`x` }");
  });

  it("ClassHeritage", function () {
    check("class A extends (B || C) {}");
    check("class A extends (B + C) {}");
    check("class A extends (b ? C : D) {}");
    check("class A extends (!B) {}");
    check("class A extends (B++) {}");
    check("class A extends (B = C) {}");
    check("class A extends (() => {}) {}");
    check("X = class extends (B || C) {}");
    check("async function f() { class A extends (await B) {} }");
    check("function* g() { class A extends (yield B) {} }");
  });

  it("ArrowFunctionExpression", () => {
    check("(() => {})()");
    check("test(() => {})");

    check("(() => {}).test");
    check("test[() => {}]");

    check("(() => {}) + (() => {})");
  });

  it("wraps arrow functions in unary operands and conditional tests", () => {
    check("typeof (x => x)");
    check("!(x => x)");
    check("(x => x) ? yes : no");

    const branches = "ok ? x => x : y => y";
    const ast = parseExpression(branches);
    assert.strictEqual(printer.printGenerically(ast).code, branches);
  });

  it("ReprintedParens", function () {
    const code = "a(function g(){}.call(this));";
    const ast1 = parse(code);
    const body = ast1.program.body;

    // Copy the function from a position where it does not need
    // parentheses to a position where it does need parentheses.
    body.push(b.expressionStatement(body[0].expression.arguments[0]));

    const generic = printer.printGenerically(ast1).code;
    const ast2 = parse(generic);
    types.astNodesAreEquivalent.assert(ast1, ast2);

    let reprint = printer.print(ast1).code;
    const ast3 = parse(reprint);
    types.astNodesAreEquivalent.assert(ast1, ast3);

    body.shift();
    reprint = printer.print(ast1).code;
    const ast4 = parse(reprint);
    assert.strictEqual(ast4.program.body.length, 1);
    const callExp = ast4.program.body[0].expression;
    n.CallExpression.assert(callExp);
    n.MemberExpression.assert(callExp.callee);
    n.FunctionExpression.assert(callExp.callee.object);
    types.astNodesAreEquivalent.assert(ast1, ast4);

    const objCode = "({ foo: 42 }.foo);";
    const objAst = parse(objCode);
    const memExp = objAst.program.body[0].expression;
    n.MemberExpression.assert(memExp);
    n.ObjectExpression.assert(memExp.object);
    n.Identifier.assert(memExp.property);
    assert.strictEqual(memExp.property.name, "foo");
    const blockStmt = b.blockStatement([b.expressionStatement(memExp)]);
    reprint = printer.print(blockStmt).code;
    types.astNodesAreEquivalent.assert(
      blockStmt,
      parse(reprint).program.body[0],
    );
  });

  it("don't reparenthesize valid IIFEs", function () {
    const iifeCode = "(function     spaces   () {        }.call()  )  ;";
    const iifeAst = parse(iifeCode);
    const iifeReprint = printer.print(iifeAst).code;
    assert.strictEqual(iifeReprint, iifeCode);
  });

  it("don't reparenthesize valid object literals", function () {
    const objCode = "(  {    foo   :  42}.  foo )  ;";
    const objAst = parse(objCode);
    const objReprint = printer.print(objAst).code;
    assert.strictEqual(objReprint, objCode);
  });

  it("don't parenthesize return statements with sequence expressions", function () {
    const objCode = "function foo() { return 1, 2; }";
    const objAst = parse(objCode);
    const objReprint = printer.print(objAst).code;
    assert.strictEqual(objReprint, objCode);
  });

  it("NegatedLoopCondition", function () {
    const ast = parse(
      ["for (var i = 0; i < 10; ++i) {", "  console.log(i);", "}"].join(eol),
    );

    const loop = ast.program.body[0];
    const test = loop.test;
    const negation = b.unaryExpression("!", test);

    assert.strictEqual(printer.print(negation).code, "!(i < 10)");

    loop.test = negation;

    assert.strictEqual(
      printer.print(ast).code,
      ["for (var i = 0; !(i < 10); ++i) {", "  console.log(i);", "}"].join(eol),
    );
  });

  it("MisleadingExistingParens", function () {
    const ast = parse(
      [
        // The key === "oyez" expression appears to have parentheses
        // already, but those parentheses won't help us when we negate the
        // condition with a !.
        'if (key === "oyez") {',
        "  throw new Error(key);",
        "}",
      ].join(eol),
    );

    const ifStmt = ast.program.body[0];
    ifStmt.test = b.unaryExpression("!", ifStmt.test);

    const binaryPath = new NodePath(ast).get(
      "program",
      "body",
      0,
      "test",
      "argument",
    );

    assert.ok(binaryPath.needsParens());

    assert.strictEqual(
      printer.print(ifStmt).code,
      ['if (!(key === "oyez")) {', "  throw new Error(key);", "}"].join(eol),
    );
  });

  it("DiscretionaryParens", function () {
    const code = [
      "if (info.line && (i > 0 || !skipFirstLine)) {",
      "  info = copyLineInfo(info);",
      "}",
    ].join(eol);

    const ast = parse(code);

    const rightPath = new NodePath(ast).get(
      "program",
      "body",
      0,
      "test",
      "right",
    );

    assert.ok(rightPath.needsParens());
    assert.strictEqual(printer.print(ast).code, code);
  });

  it("should not be added to multiline boolean expressions", function () {
    const code = [
      "function foo() {",
      "  return !(",
      "    a &&",
      "    b &&",
      "    c",
      "  );",
      "}",
    ].join(eol);

    const ast = parse(code);
    const printer = new Printer({
      tabWidth: 2,
    });

    assert.strictEqual(printer.print(ast).code, code);
  });

  it("should be added to callees that are function expressions", function () {
    check("(()=>{})()");
    check("(function (){})()");
  });

  it("should be added to function expressions at start of sequence", function () {
    check("(function (){})(), 0");
  });

  it("should be added at the start of tagged templates and updates", function () {
    check("({}).a`x`");
    check("(function (){})`x`");
    check("(class {}).a++");
    check("({}).a--");
    check("() => ({}).a`x`");
    check("() => ({}).a++");
    check("() => function (){}`x`");
    check("a = {}.a`x`");
    check("a = {}.a++");
    check("++{}.a");
  });

  it("issues #504 and #512", function () {
    check("() => ({})['foo']");
    check("() => ({ foo: 123 }[foo] + 2) * 3");
    check("() => ({ foo: 123 }['foo'] + 1 - 2 - 10)");
    check("() => (function () { return 123 })()");
    check("() => (function () { return 456 }())");
  });

  it("should be added to bound arrow function expressions", function () {
    check("(()=>{}).bind(x)");
  });

  it("should be added to object destructuring assignment expressions", function () {
    check("({x}={x:1})");
    // Issue #533
    check("({ foo } = bar)");
  });

  it("don't parenthesize comment (issue #575)", function () {
    const source = "(/**/{foo} = 1)";
    const ast = parse(source); // not esprima
    const expressionAst = ast.program.body[0].expression;
    const reprint = printer.print(expressionAst).code;
    if (!types.astNodesAreEquivalent(parse(reprint), ast)) {
      throw new assert.AssertionError({
        message: "Expected values to parse to equivalent ASTs",
        actual: reprint,
        expected: source,
      });
    }
  });

  it("regression test for issue #327", function () {
    const expr = "(function(){}())";
    check(expr);

    const ast = parse(expr);
    const callExpression = ast.program.body[0].expression;
    assert.strictEqual(callExpression.type, "CallExpression");
    callExpression.callee.type = "ArrowFunctionExpression";
    assert.strictEqual(printer.print(ast).code, "((() => {})())");
    // Print just the callExpression without its enclosing AST context.
    assert.strictEqual(printer.print(callExpression).code, "(() => {})()");
    // Trigger pretty-printing of the callExpression to remove the outer
    // layer of parentheses.
    callExpression.original = null;
    assert.strictEqual(printer.print(ast).code, "(() => {})();");
  });

  it("regression test for issue #366", function () {
    const code = "typeof a ? b : c";
    check(code);

    const ast = parse(code);
    const exprStmt = ast.program.body[0];
    const callee = exprStmt.expression;
    exprStmt.expression = b.callExpression(callee, []);

    assert.strictEqual(printer.print(ast).code, "(typeof a ? b : c)()");
  });

  it("should be added to operands of optional member and call expressions", function () {
    // `OptionalMemberExpression` / `OptionalCallExpression` need the same
    // parentheses around a lower-precedence operand as their non-optional
    // counterparts, e.g. `(await x)?.y` like `(await x).y`.
    assert.strictEqual(
      printer.print(
        b.optionalMemberExpression(
          b.awaitExpression(b.identifier("x")),
          b.identifier("y"),
          false,
          true,
        ),
      ).code,
      "(await x)?.y",
    );

    assert.strictEqual(
      printer.print(
        b.optionalCallExpression(
          b.awaitExpression(b.identifier("x")),
          [],
          true,
        ),
      ).code,
      "(await x)?.()",
    );

    assert.strictEqual(
      printer.print(
        b.optionalMemberExpression(
          b.assignmentExpression("=", b.identifier("a"), b.identifier("b")),
          b.identifier("c"),
          false,
          true,
        ),
      ).code,
      "(a = b)?.c",
    );

    assert.strictEqual(
      printer.print(
        b.optionalMemberExpression(
          b.binaryExpression("+", b.identifier("a"), b.identifier("b")),
          b.identifier("c"),
          false,
          true,
        ),
      ).code,
      "(a + b)?.c",
    );

    assert.strictEqual(
      printer.print(
        b.optionalMemberExpression(
          b.unaryExpression("-", b.identifier("a")),
          b.identifier("b"),
          false,
          true,
        ),
      ).code,
      "(-a)?.b",
    );

    assert.strictEqual(
      printer.print(
        b.optionalCallExpression(
          b.binaryExpression("+", b.identifier("a"), b.identifier("b")),
          [],
          true,
        ),
      ).code,
      "(a + b)?.()",
    );

    // Issue #1410: wrapping a call's base in `await` inside an optional chain.
    assert.strictEqual(
      printer.print(
        b.optionalCallExpression(
          b.optionalMemberExpression(
            b.awaitExpression(b.callExpression(b.identifier("asyncFn"), [])),
            b.identifier("filter"),
            false,
            true,
          ),
          [b.arrowFunctionExpression([b.identifier("x")], b.identifier("x"))],
          false,
        ),
      ).code,
      "(await asyncFn())?.filter(x => x)",
    );

    // A continuing chain must not gain spurious parentheses.
    assert.strictEqual(
      printer.print(
        b.optionalMemberExpression(
          b.optionalMemberExpression(
            b.identifier("a"),
            b.identifier("b"),
            false,
            true,
          ),
          b.identifier("c"),
          false,
          true,
        ),
      ).code,
      "a?.b?.c",
    );
  });

  it("keeps parentheses that end an optional chain", function () {
    // Prints the AST without the original source, for both AST formats.
    function checkChain(code: string, parsers = [acornParser, babelParser]) {
      parsers.forEach((parser) => {
        const ast = parse(code, { parser });
        types.visit(ast, {
          visitNode(path) {
            delete (path.node as any).extra;
            this.traverse(path);
          },
        });
        assert.strictEqual(printer.printGenerically(ast).code, code);
      });
    }

    checkChain("(a?.b).c;");
    checkChain("(a?.b)[c];");
    checkChain("(a?.b)();");
    checkChain("(a?.()).b;");
    checkChain("(a?.b.c)();");
    checkChain("(a?.b)?.c;", [acornParser]);

    // Babel's parser rejects these two.
    checkChain("new (a?.b)();", [acornParser]);
    checkChain("(a?.b)`x`;", [acornParser]);

    // Its AST for them can still be built.
    const member = b.optionalMemberExpression(
      b.identifier("a"),
      b.identifier("b"),
    );
    const quasi = b.templateLiteral(
      [b.templateElement({ cooked: "x", raw: "x" }, true)],
      [],
    );
    assert.strictEqual(
      printer.print(b.newExpression(member, [])).code,
      "new (a?.b)()",
    );
    assert.strictEqual(
      printer.print(b.taggedTemplateExpression(member, quasi)).code,
      "(a?.b)`x`",
    );

    // No parentheses inside a chain, or where nothing continues it.
    checkChain("a?.b.c;");
    checkChain("a?.b.c();");
    checkChain("a?.[b]?.(c).d;");
    checkChain("!a?.b;");
    checkChain("f(a?.b);");

    // An object or function that starts a statement still needs them.
    checkChain("({})?.a;");
    checkChain("(function() {})?.();");

    // The object is replaced in code that is otherwise kept as is.
    const ast = parse("x.c( y );", { parser: acornParser });
    ast.program.body[0].expression.callee.object = parse("a?.b", {
      parser: acornParser,
    }).program.body[0].expression;
    assert.strictEqual(printer.print(ast).code, "(a?.b).c( y );");
  });

  it("parenthesizes unary expressions that are called", function () {
    check("(!a)()");
    check("(typeof a)(b)");
    check("!a()");
    check("(-a).b()");

    const not = b.unaryExpression("!", b.identifier("a"));

    assert.strictEqual(printer.print(b.callExpression(not, [])).code, "(!a)()");

    assert.strictEqual(
      printer.print(b.optionalCallExpression(not, [], true)).code,
      "(!a)?.()",
    );

    assert.strictEqual(
      printer.print(
        b.unaryExpression("!", b.callExpression(b.identifier("a"), [])),
      ).code,
      "!a()",
    );

    // The callee is replaced in code that is otherwise kept as is.
    const ast = parse("fn( x );");
    ast.program.body[0].expression.callee = not;
    assert.strictEqual(printer.print(ast).code, "(!a)( x );");
  });

  it("parenthesizes `in` expressions in `for` loop initializers", function () {
    const parseAcorn = (code: string, extra?: Record<string, unknown>) =>
      parse(code, {
        parser: {
          parse(source: string, options?: any) {
            return acorn.parse(source, { ...options, ...extra });
          },
        },
      });

    function checkRoundTrip(
      code: string,
      parserObj: any = acorn,
      extra?: Record<string, unknown>,
    ) {
      const parseWith = (src: string) =>
        extra
          ? parse(src, {
              parser: {
                parse(source: string, options?: any) {
                  return parserObj.parse(source, { ...options, ...extra });
                },
              },
            })
          : parse(src, { parser: parserObj });

      const ast = parseWith(code);
      assert.strictEqual(printer.print(ast).code, code);

      const generic = printer.printGenerically(ast).code;
      assert.strictEqual(generic, code);
      types.astNodesAreEquivalent.assert(
        ast.program,
        parseWith(generic).program,
      );
    }

    // Expressions where `[~In]` requires parentheses around `in`.
    checkRoundTrip("for ((a in b); ; ) {}");
    checkRoundTrip("for (var x = (a in b); ; ) {}");
    checkRoundTrip("for (let x = 1, y = (a in b); ; ) {}");
    checkRoundTrip("for (var [x] = (a in b); ; ) {}");
    checkRoundTrip("for (x = 1, (a in b); ; ) {}");
    checkRoundTrip("for ((a in b), x = 1; ; ) {}");
    checkRoundTrip("for (x = (a in b); ; ) {}");
    checkRoundTrip("for (var x = y || (a in b); ; ) {}");
    checkRoundTrip("for (var x = (a in b) && y; ; ) {}");
    checkRoundTrip("for (var x = y ?? (a in b); ; ) {}");
    checkRoundTrip("for (var x = (a in b) === true; ; ) {}");
    checkRoundTrip("for (var x = (a in b) < c; ; ) {}");
    checkRoundTrip("for (var x = (a in b) instanceof Boolean; ; ) {}");
    checkRoundTrip("for (var x = (a in b) ? c : d; ; ) {}");
    checkRoundTrip("for (var x = c ? d : (a in b); ; ) {}");
    checkRoundTrip("for (let f = () => (a in b); ; ) {}");
    checkRoundTrip(
      ["function* g() {", "    for (yield (a in b); ; ) {}", "}"].join(eol),
    );
    checkRoundTrip("for (var x = (a in b) in c) {}", acorn, {
      sourceType: "script",
    });

    // Positions that re-enable `[+In]` must not gain spurious parentheses.
    checkRoundTrip("for (var x = c ? a in b : d; ; ) {}");
    checkRoundTrip("for (; a in b; c in d) {}");
    checkRoundTrip("for (var x in a in b) {}");
    checkRoundTrip("for (foo(a in b); ; ) {}");
    checkRoundTrip("for ([a in b]; ; ) {}");
    checkRoundTrip("for (obj[a in b]; ; ) {}");
    checkRoundTrip("for (`${a in b}`; ; ) {}");
    checkRoundTrip("for (let [x = a in b] = arr; ; ) {}");
    const blockArrow = parseAcorn(
      "for (let f = () => { return a in b; }; ; ) {}",
    );
    const blockArrowGeneric = printer.printGenerically(blockArrow).code;
    assert.ok(!blockArrowGeneric.includes("(a in b)"));
    types.astNodesAreEquivalent.assert(
      blockArrow.program,
      parseAcorn(blockArrowGeneric).program,
    );

    // Ancestors that are already parenthesized re-enable `[+In]` inside them.
    checkRoundTrip("for (var x = (a || b in c) && d; ; ) {}");
    checkRoundTrip("for (var x = (1, a in b); ; ) {}");
    checkRoundTrip("for (var x = ({} = a in b); ; ) {}");
    checkRoundTrip("for (var x = (a in b in c); ; ) {}");

    // Discretionary enclosing parentheses are preserved on reprint, stripped on
    // prettyPrint (which then parenthesizes `in`), and re-added if moved out.
    const discCode = "for (var x = (a && b in c); ; ) {}";
    const discAst = parseAcorn(discCode);
    assert.strictEqual(printer.print(discAst).code, discCode);
    assert.strictEqual(
      printer.printGenerically(discAst).code,
      "for (var x = a && (b in c); ; ) {}",
    );

    // Editing a child inside discretionary enclosing parens keeps them as-is.
    discAst.program.body[0].init.declarations[0].init.right.left.name = "z";
    assert.strictEqual(
      printer.print(discAst).code,
      "for (var x = (a && z in c); ; ) {}",
    );

    // Moving the inner expression out of its discretionary parens into a new
    // declarator must parenthesize `in` so the output remains valid.
    const movedAst = parseAcorn(discCode);
    const oldExpr = movedAst.program.body[0].init.declarations[0].init;
    movedAst.program.body[0].init.declarations[0] = b.variableDeclarator(
      b.identifier("y"),
      oldExpr,
    );
    assert.strictEqual(
      printer.print(movedAst).code,
      "for (var y = a && (b in c); ; ) {}",
    );

    // Reprinting codemod edits across parsers (replace, mutate, move).
    for (const p of [undefined, acorn, babel, typescript]) {
      const opts = p ? { parser: p } : undefined;
      const inExpr = b.binaryExpression(
        "in",
        b.identifier("a"),
        b.identifier("b"),
      );

      const replaceAst = parse("for (var x = init; x; ) {}", opts);
      replaceAst.program.body[0].init.declarations[0].init = inExpr;
      assert.strictEqual(
        printer.print(replaceAst).code,
        "for (var x = (a in b); x; ) {}",
      );

      const mutateAst = parse("for (var x = a < b; x; ) {}", opts);
      mutateAst.program.body[0].init.declarations[0].init.operator = "in";
      assert.strictEqual(
        printer.print(mutateAst).code,
        "for (var x = (a in b); x; ) {}",
      );

      const moveAst = parse(
        ["const check = a in b;", "for (var x = init; x; ) {}"].join(eol),
        opts,
      );
      moveAst.program.body[1].init.declarations[0].init =
        moveAst.program.body[0].declarations[0].init;
      assert.strictEqual(
        printer.print(moveAst).code,
        ["const check = a in b;", "for (var x = (a in b); x; ) {}"].join(eol),
      );
    }

    // TypeScript `as` and `satisfies` propagate `[~In]`.
    for (const op of ["as", "satisfies"] as const) {
      const tsAst = parse(`for (let x = init ${op} boolean; ; ) {}`, {
        parser: typescript,
      });
      tsAst.program.body[0].init.declarations[0].init.expression =
        b.binaryExpression("in", b.identifier("a"), b.identifier("b"));
      assert.strictEqual(
        printer.print(tsAst).code,
        `for (let x = (a in b) ${op} boolean; ; ) {}`,
      );
    }

    // Parenthesized `||` inside `as` already re-enables `[+In]`.
    const tsShielded = b.forStatement(
      b.variableDeclaration("let", [
        b.variableDeclarator(
          b.identifier("x"),
          b.tsAsExpression(
            b.logicalExpression(
              "||",
              b.identifier("y"),
              b.binaryExpression("in", b.identifier("a"), b.identifier("b")),
            ),
            b.tsBooleanKeyword(),
          ),
        ),
      ]),
      null,
      null,
      b.blockStatement([]),
    );
    assert.strictEqual(
      printer.print(tsShielded).code,
      "for (let x = (y || a in b) as boolean; ; ) {}",
    );

    // Deep chains of `in` expressions must remain linear time both outside
    // and inside a `for` loop initializer.
    const deepIn = Array.from({ length: 30 }, (_, i) => "a" + i).join(" in ");
    checkRoundTrip(`var x = ${deepIn};`);
    checkRoundTrip(`for (var x = (${deepIn}); ; ) {}`);
  });
});
