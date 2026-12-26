import assert from "assert";
import * as babelParser from "@babel/parser";
import * as recast from "../main";
import { EXPRESSION_LEVELS, kindOf } from "../lib/precedence";
import {
  EXPRESSIONS,
  forgetParens,
  parsers,
  POSITIONS,
  serialize,
  TS_EXPRESSIONS,
  TS_POSITIONS,
  TYPE_POSITIONS,
  TYPES,
  unwrapTypes,
  wrap,
} from "./precedence-cases";

const { namedTypes, builders: b, getSupertypeNames, visit } = recast.types;

function replaceHole(ast: any, replacement: any) {
  let found = false;
  visit(ast, {
    visitIdentifier(path) {
      if (path.node.name === "HOLE") {
        found = true;
        path.replace(replacement);
      }
      return false;
    },
  });
  assert.ok(found);
}

describe("operator precedence", function () {
  it("assigns a level to every Expression type", function () {
    const missing = Object.keys(namedTypes).filter(
      (type) =>
        type !== "Expression" &&
        getSupertypeNames(type).includes("Expression") &&
        !(type in EXPRESSION_LEVELS),
    );
    assert.deepStrictEqual(missing, []);
  });

  it("agrees with ast-types about the kind of every node type", function () {
    const check = (type: string) => {
      const node: any = { type };
      const expected = {
        isExpression: namedTypes.Expression.check(node),
        isStatement: namedTypes.Statement.check(node),
        isTSType: namedTypes.TSType.check(node),
      };
      assert.deepStrictEqual(kindOf(node), expected, type);
      return expected;
    };
    Object.keys(namedTypes).forEach(check);

    // Types can also be defined after they were first seen.
    assert.strictEqual(check("LateExpression").isExpression, false);
    recast.types.Type.def("LateExpression").bases("Expression");
    recast.types.finalize();
    assert.strictEqual(check("LateExpression").isExpression, true);
  });

  Object.keys(parsers).forEach((parserName) => {
    const parser = parsers[parserName];
    const expressions = Object.values(
      parser.ts ? { ...EXPRESSIONS, ...TS_EXPRESSIONS } : EXPRESSIONS,
    ).filter(
      // ESTree BigInt literals currently lose their suffix (#1455).
      (expression) => parser.ts || expression !== "1n",
    );
    const positions = parser.ts
      ? [...POSITIONS, ...TS_POSITIONS]
      : // ast-types does not define ESTree's PropertyDefinition yet.
        POSITIONS.filter((position) => !position.startsWith("class C{"));

    // Calls check for every valid combination, and reports every failure.
    function forEachPair(
      minimum: number,
      print: (position: string, expression: string, expected: any) => string,
    ) {
      const failures: string[] = [];
      let count = 0;
      positions.forEach((position) => {
        expressions.forEach((expression) => {
          let expected;
          try {
            expected = parser.parse(
              wrap(position.replace("HOLE", () => `(${expression})`)),
            );
          } catch {
            return; // Not a valid combination, e.g. `(a + b) = c`.
          }
          ++count;
          const want = serialize(expected);
          let output = "";
          try {
            output = print(position, expression, expected);
            if (serialize(parser.parse(output)) === want) return;
          } catch (e: any) {
            output += ` (${e.message})`;
          }
          failures.push(`${position} <- ${expression}: ${output}`);
        });
      });
      assert.deepStrictEqual(failures, []);
      assert.ok(count >= minimum, `only ${count} combinations were valid`);
    }

    describe(parserName, function () {
      this.timeout(20000);
      const minimum = 3000;

      it("pretty-prints every expression in every position", function () {
        forEachPair(
          minimum,
          (_position, _expression, ast) => recast.prettyPrint(ast).code,
        );
      });

      const origins: { [description: string]: (e: string) => string } = {
        "without parentheses": (e) => (e === "k,l" ? `(${e})` : e),
        "with parentheses": (e) => `(${e})`,
        "from a sole argument": (e) => (e === "k,l" ? `d((${e}))` : `d(${e})`),
      };
      Object.keys(origins).forEach((description) => {
        it(`moves original nodes ${description}`, function () {
          forEachPair(minimum, (position, expression) => {
            const donor = `async function* d(){ x = ${origins[description](
              expression,
            )}; }\n`;
            const ast = recast.parse(donor + wrap(position), { parser });
            const statement = ast.program.body.shift().body.body[0];
            let node = statement.expression.right;
            if (description === "from a sole argument") {
              node = node.arguments[0];
            }
            replaceHole(ast, node);
            return recast.print(ast).code;
          });
        });
      });

      it("replaces a node that already had parentheses", function () {
        forEachPair(minimum, (position, expression) => {
          const ast = recast.parse(wrap(position.replace("HOLE", "(HOLE)")), {
            parser,
          });
          const donor = parser.parse(wrap(`x = (${expression});`));
          replaceHole(
            ast,
            donor.body
              ? donor.body[0].body.body[0].expression.right
              : donor.program.body[0].body.body[0].expression.right,
          );
          return recast.print(ast).code;
        });
      });
    });
  });

  it("parenthesizes TypeScript types", function () {
    const parse = (source: string) => unwrapTypes(parsers.babel.parse(source));

    const failures: string[] = [];
    let count = 0;
    TYPE_POSITIONS.forEach((position) => {
      TYPES.forEach((operand) => {
        let ast;
        try {
          ast = parse(`type A = ${position.replace("HOLE", `(${operand})`)};`);
        } catch {
          return;
        }
        ++count;
        const want = serialize(ast);
        const { code } = recast.prettyPrint(ast);
        let got;
        try {
          got = serialize(parse(code));
        } catch {
          got = "";
        }
        if (got !== want) failures.push(code);
      });
    });
    assert.deepStrictEqual(failures, []);
    assert.ok(count >= 200, `only ${count} combinations were valid`);
    const idiomatic = "type A = X extends () => infer R ? R : N;";
    assert.strictEqual(recast.prettyPrint(parse(idiomatic)).code, idiomatic);
  });

  it("handles context beyond the immediate parent", function () {
    const check = (source: string) => {
      const ast = parsers.babel.parse(source);
      assert.strictEqual(recast.prettyPrint(ast).code, source);
    };
    check("x = (a as T) <= b;");
    check("x = a as boolean <= b;");
    check("x = a as T[] < b;");
    check("x = (a as () => T) < b;");
    check("x = (a as T) < b;");
    check("x = a + (b<T>) >= c;");
    check("x = b<T> === c;");
    check("x = a == (b as T) | c;");
    check("x = (c || a as T) | b;");
    check("for (let i = () => (a in b); ; ) {}");
    check("for (let i = [a in b]; ; ) {}");
    check("for (let i = (z, a in b); ; ) {}");
    check("for (let i = c ? a in b : d; ; ) {}");
    check("(a as any) = 1;");
    check("type A = (-1)[];");
    check("type A = (infer U extends K) | Z;");
    check("type A = X extends (infer U extends K) ? Y : Z;");
    check("type A = B<<T>(a: T) => T>;");
    check("f<<T>(a: T) => T>();");
    check("class C extends B<(<T>(a: T) => T)> {}");
    check("x = <(<T>(a: T) => T)> y;");
    check("x = a?.b<c>;");
  });

  it("treats |> as the loosest binary operator", function () {
    const parse = (source: string) =>
      forgetParens(
        babelParser.parse(source, {
          plugins: [["pipelineOperator", { proposal: "minimal" }]],
        }),
      );
    [
      "(a |> b) * c;",
      "(a |> b) ?? c;",
      "a |> b ?? c;",
      "a |> b |> c;",
      "a |> (b |> c);",
      "(a |> b).c;",
      "(a ? b : c) |> d;",
    ].forEach((source) => {
      assert.strictEqual(recast.prettyPrint(parse(source)).code, source);
    });
  });

  it("does not double existing parentheses", function () {
    const sum = () =>
      b.binaryExpression("+", b.identifier("p"), b.identifier("q"));
    const check = (source: string, expected: string) => {
      const ast = recast.parse(source, { parser: parsers.babel });
      replaceHole(ast, sum());
      assert.strictEqual(recast.print(ast).code, expected);
    };
    check("x = (HOLE) * c;", "x = (p + q) * c;");
    check("x = (/* a */ HOLE) * c;", "x = (p + q) * c;");
    check("(HOLE).c;", "(p + q).c;");
    check("f(HOLE);", "f(p + q);");
    check("if (HOLE) {}", "if (p + q) {}");
  });

  // Babel's createParenthesizedExpressions and Acorn's preserveParens options.
  it("does not double parentheses that have their own nodes", function () {
    const parse = (source: string) =>
      babelParser.parse(source, {
        sourceType: "module",
        tokens: true,
        createParenthesizedExpressions: true,
        plugins: ["typescript"],
      });
    const isValid = (source: string) => {
      try {
        return !!parse(source);
      } catch {
        return false;
      }
    };
    const expressions = Object.values({ ...EXPRESSIONS, ...TS_EXPRESSIONS });
    let count = 0;
    POSITIONS.forEach((position) => {
      expressions.forEach((expression) => {
        const source = wrap(position.replace("HOLE", () => `(${expression})`));
        if (!isValid(source)) return;
        const ast = recast.parse(source, { parser: { parse } });
        assert.strictEqual(recast.print(ast).code, source);

        // The printed code has the same ParenthesizedExpression nodes.
        const pretty = recast.prettyPrint(parse(source)).code;
        assert.strictEqual(
          serialize(parse(pretty)),
          serialize(parse(source)),
          `${source} became ${pretty}`,
        );
        ++count;
      });
    });
    assert.ok(count > 3000, `only ${count} were valid`);
  });

  it("keeps parentheses that belong to the parent's syntax", function () {
    const ast = recast.parse("f(HOLE); if (HOLE) {}", {
      parser: parsers.babel,
    });
    replaceHole(
      ast,
      b.sequenceExpression([b.identifier("p"), b.identifier("q")]),
    );
    assert.strictEqual(recast.print(ast).code, "f((p, q)); if ((p, q)) {}");
  });

  it("recognizes `new K` without arguments in reused source", function () {
    const check = (source: string, expected: string) => {
      const ast = recast.parse(`x = ${source};\nHOLE.p;`, {
        parser: parsers.babel,
      });
      const node = ast.program.body[0].expression.right;
      ast.program.body[0].expression.right = b.identifier("y");
      replaceHole(ast, node);
      assert.strictEqual(recast.print(ast).code, `x = y;\n${expected};`);
    };
    check("new K", "new K().p");
    check("new (K)", "new K().p");
    check("new K<(a) => b>", "new K<(a) => b>().p");
    check("new K()", "new K().p");
  });

  it("keeps source that was parsed without the usual parentheses", function () {
    const decorators = {
      parse: (source: string) =>
        babelParser.parse(source, {
          sourceType: "module",
          tokens: true,
          plugins: ["typescript", "decorators-legacy"],
        }),
    };
    [
      "new new K;",
      "new new K().p;",
      "x = a?.b<c>;",
      "f<<T>(a: T) => void>();",
      "class C { @a[b] p; }",
      "class C { @a().b p; }",
      "x = [new new K, HOLE];",
    ].forEach((source) => {
      const ast = recast.parse(`${source}\ny;`, { parser: decorators });
      assert.strictEqual(recast.print(ast).code, `${source}\ny;`);
      // Editing something else nearby doesn't matter either.
      ast.program.body[1].expression = b.identifier("z");
      if (source.includes("HOLE")) replaceHole(ast, b.identifier("k"));
      assert.strictEqual(
        recast.print(ast).code,
        `${source.replace("HOLE", "k")}\nz;`,
      );
    });

    // But not where they are moved to.
    const ast = recast.parse("x = new new K;\nHOLE.p;", { parser: decorators });
    const node = ast.program.body[0].expression.right;
    ast.program.body.shift();
    replaceHole(ast, node);
    const { code } = recast.print(ast);
    assert.strictEqual(
      serialize(parsers.babel.parse(code)),
      serialize(parsers.babel.parse("(new new K).p;")),
      code,
    );
  });

  it("prints `new K` with parentheses for its arguments only", function () {
    const parser = require("../parsers/esprima");
    const check = (source: string, expected: string) =>
      assert.strictEqual(
        recast.prettyPrint(recast.parse(source, { parser })).code,
        expected,
      );
    check("(new K).p;", "new K().p;");
    check("(new K)();", "new K()();");
  });

  it("keeps reused source from fusing with adjacent tokens", function () {
    const check = (expression: string, position: string, expected: string) => {
      const ast = recast.parse(`y = ${expression};\n${position}`, {
        parser: parsers.babel,
      });
      const node = ast.program.body.shift().expression.right;
      replaceHole(ast, node);
      assert.strictEqual(recast.print(ast).code, expected);
    };
    check("/r/", "x=a/HOLE;", "x=a/ /r/;");
    check("<T>k", "x=a<HOLE;", "x=a< <T>k;");
    check("!--b", "x=a<HOLE;", "x=a< !--b;");
    check("k!", "HOLE=b;", "k! =b;");
    check("k<T>", "HOLE==b;", "k<T> ==b;");
    check("a + k<T>", "HOLE==b;", "a + k<T> ==b;");
    check("k as K<T>", "HOLE==b;", "k as K<T>==b;");
  });

  it("parenthesizes the callee of `new` if it contains a call", function () {
    const check = (source: string) => {
      const ast = parsers.babel.parse(source);
      assert.strictEqual(recast.prettyPrint(ast).code, source);
    };
    check("new (a[b()])();");
    check("new (a().b)();");
    check("new a[b]();");
  });

  it("prints a FunctionExpression default export as a declaration", function () {
    assert.strictEqual(
      recast.print(
        b.exportDefaultDeclaration(
          b.functionExpression(null, [], b.blockStatement([])),
        ),
      ).code,
      "export default function() {};",
    );
  });

  it("parenthesizes `let` only where it would start a declaration", function () {
    [
      "(let)[k];",
      "for ((let)[k]; ; ) {}",
      "for ((let)[k] in y) {}",
      "for ((let).p.q of y) {}",
      "(let) as T;",
      "(let) satisfies T;",
      "for ((let) as T; ; ) {}",
      "let.p;",
      "let?.[k];",
      "x = let[k];",
      "(let as T).p;",
      "for (let.p in y) {}",
    ].forEach((source) => {
      const ast = babelParser.parse(source, {
        sourceType: "script",
        plugins: ["typescript"],
      });
      const { code } = recast.prettyPrint(forgetParens(ast));
      assert.strictEqual(code, source);
    });
  });

  it("parenthesizes contextual keywords only where required", function () {
    const check = (source: string) =>
      assert.strictEqual(
        recast.prettyPrint(parsers.babel.parse(source)).code,
        source,
      );
    check("for ((async) of y) {}");
    check("for (async.x of y) {}");
    check("async = 1;");
  });
});
