import assert from "assert";
import * as babelParser from "@babel/parser";
import * as recast from "../main";
import FastPath from "../lib/fast-path";
import * as recastBabelParser from "../parsers/babel";
import * as babelTsParser from "../parsers/babel-ts";
import * as flowParser from "../parsers/flow";
import { EXPRESSION_LEVELS, kindOf } from "../lib/precedence";
import {
  EXPRESSIONS,
  flattenTypes,
  FLOW_DECLARATIONS,
  FLOW_TYPE_POSITIONS,
  FLOW_TYPES,
  FLOW_TYPES_NESTED_DEEPER,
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
        !type.startsWith("LateExpression") && // Added by the next test.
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
    const late = `LateExpression${Object.keys(namedTypes).length}`;
    assert.strictEqual(check(late).isExpression, false);
    recast.types.Type.def(late).bases("Expression");
    recast.types.finalize();
    assert.strictEqual(check(late).isExpression, true);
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
        const { code } = recast.prettyPrint(ast);
        const want = serialize(flattenTypes(ast));
        let got;
        try {
          got = serialize(flattenTypes(parse(code)));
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
      const ast = unwrapTypes(parsers.babel.parse(source));
      assert.strictEqual(recast.prettyPrint(ast).code, source);
    };
    check("x = (a as T) <= b;");
    check("x = a as boolean <= b;");
    check("x = a as T[] < b;");
    check("x = (a as () => T) < b;");
    check("x = (a as T) < b;");
    check("x = a + (b<T>) >= c;");
    // parsers/babel-ts, which reads JSX as well, rejects these without them.
    check("x = (b<T>) <= c;");
    check("x = (b<T>) << c;");
    assert.throws(() => babelTsParser.parse("x = b<T> <= c;"));
    assert.throws(() => babelTsParser.parse("x = b<T> << c;"));
    babelTsParser.parse("x = (b<T>) << c;");
    check("x = b<T> === c;");
    check("x = a == (b as T) | c;");
    check("x = (c || a as T) | b;");
    check("for (let i = () => (a in b); ; ) {}");
    check("for (let i = [a in b]; ; ) {}");
    check("for (let i = (z, a in b); ; ) {}");
    check("for (let i = c ? a in b : d; ; ) {}");
    check("(a as any) = 1;");
    check("type A = -1[];");
    check("type A = (infer U extends K) | Z;");
    check("type A = B<<T>(a: T) => T>;");
    check("f<<T>(a: T) => T>();");
    check("class C extends B<(<T>(a: T) => T)> {}");
    check("x = <(<T>(a: T) => T)> y;");
    check("x = a?.b<c>;");
  });

  it("parenthesizes `infer U extends K` before the `?` of a conditional type", function () {
    const check = (source: string, expected = source) => {
      const ast = unwrapTypes(parsers.babel.parse(source));
      const { code } = recast.prettyPrint(ast);
      assert.strictEqual(code, expected);
      assert.strictEqual(
        serialize(unwrapTypes(parsers.babel.parse(code))),
        serialize(ast),
      );
    };
    const infer = "(infer U extends K)";
    check(`type A = X extends () => ${infer} ? Y : Z;`);
    check(`type A = X extends new () => ${infer} ? Y : Z;`);
    check(`type A = X extends abstract new () => ${infer} ? Y : Z;`);
    check(`type A = X extends (a: any) => a is ${infer} ? Y : Z;`);
    check(`type A = X extends (a: any) => asserts a is ${infer} ? Y : Z;`);
    check(`type A = X extends () => () => ${infer} ? Y : Z;`);
    // Nothing but the end of the type that follows `extends` is affected.
    const bare = (position: string) =>
      check(
        `type A = ${position.replace("HOLE", infer)};`,
        `type A = ${position.replace("HOLE", "infer U extends K")};`,
      );
    bare("X extends HOLE ? Y : Z");
    bare("X extends (a: HOLE) => void ? Y : Z");
    bare("X extends (a: () => HOLE) => void ? Y : Z");
    bare("X extends <V extends HOLE>() => void ? Y : Z");
    bare("X extends () => [HOLE] ? Y : Z");
    bare("X extends () => G<HOLE> ? Y : Z");
    bare("X extends [() => HOLE] ? Y : Z");
    bare("X extends infer V extends HOLE ? Y : Z");
    check(
      "type A = X extends () => (infer U) ? Y : Z;",
      "type A = X extends () => infer U ? Y : Z;",
    );
  });

  it("answers for where the path is, wherever it was before", function () {
    const k = (name: string) => b.identifier(name);
    const sum = () => b.binaryExpression("+", k("a"), k("b"));
    const needsParens = (path: any) => path.needsParens();
    const isFirst = (path: any) => path.firstInStatement();

    // `a + b + (a + b)`, with different nodes and with the same one twice.
    const shared = sum();
    [
      b.binaryExpression("+", sum(), sum()),
      b.binaryExpression("+", shared, shared),
    ].forEach((expression) => {
      const path = new FastPath(b.expressionStatement(expression));
      const ask = (callback: any, name: string) =>
        path.call(callback, "expression", name);
      assert.strictEqual(ask(needsParens, "left"), false);
      assert.strictEqual(ask(needsParens, "right"), true);
      assert.strictEqual(ask(needsParens, "left"), false);
      assert.strictEqual(ask(isFirst, "left"), true);
      assert.strictEqual(ask(isFirst, "right"), false);
      const copy = path.copy();
      copy.stack.push("expression", expression, "right", expression.right);
      assert.strictEqual(copy.needsParens(), true);
      copy.stack.length -= 2;
      copy.stack.push("left", expression.left);
      assert.strictEqual(copy.needsParens(), false);
    });

    const sequence = () => b.sequenceExpression([k("a"), k("b")]);
    const path = new FastPath(
      b.callExpression(sequence(), [sequence(), k("c"), sequence()]),
    );
    assert.deepStrictEqual(path.map(needsParens, "arguments"), [
      true,
      false,
      true,
    ]);
    const seen: boolean[] = [];
    path.each(
      (argument: any) => seen.push(argument.needsParens()),
      "arguments",
    );
    assert.deepStrictEqual(seen, [true, false, true]);
    assert.strictEqual(path.call(needsParens, "callee"), true);
    assert.strictEqual(path.call(needsParens, "arguments", 1), false);
  });

  it("answers for the tree as it is, whatever it was before", function () {
    const inner = b.binaryExpression("+", b.identifier("a"), b.identifier("b"));
    const outer = b.binaryExpression("+", inner, b.identifier("c"));
    const statement = b.expressionStatement(outer);
    const path = new FastPath(statement);
    path.stack.push("expression", outer, "left", inner);
    assert.strictEqual(path.needsParens(), false);
    outer.operator = "*";
    assert.strictEqual(path.needsParens(), true);
    inner.operator = "*";
    assert.strictEqual(path.needsParens(), false);
    assert.strictEqual(path.firstInStatement(), true);
    outer.left = outer.right;
    outer.right = inner;
    path.stack.splice(-2, 2, "right", inner);
    assert.strictEqual(path.firstInStatement(), false);
    assert.strictEqual(path.needsParens(), true);
  });

  it("parenthesizes around operators it does not know", function () {
    const k = (name: string) => b.identifier(name);
    const unknown = (left: any = k("a"), right: any = k("b")): any => ({
      type: "BinaryExpression",
      operator: "???",
      left,
      right,
    });
    const check = (expression: any, expected: string) =>
      assert.strictEqual(
        recast.prettyPrint(b.expressionStatement(expression)).code,
        expected,
      );
    check(b.memberExpression(unknown(), k("c")), "(a ??? b).c;");
    check(b.callExpression(unknown(), []), "(a ??? b)();");
    check(b.unaryExpression("!", unknown()), "!(a ??? b);");
    // Where no other operator is involved, nothing changes.
    check(b.callExpression(k("f"), [unknown()]), "f(a ??? b);");
    check(b.assignmentExpression("=", k("x"), unknown()), "x = a ??? b;");
    check(
      b.conditionalExpression(unknown(), unknown(), unknown()),
      "a ??? b ? a ??? b : a ??? b;",
    );
    check(b.binaryExpression("*", unknown(), k("c")), "(a ??? b) * c;");
    check(b.logicalExpression("||", k("c"), unknown()), "c || (a ??? b);");
    check(unknown(unknown(), unknown()), "(a ??? b) ??? (a ??? b);");
    check(
      unknown(b.binaryExpression("+", k("a"), k("b")), k("c")),
      "(a + b) ??? c;",
    );
    check(
      unknown(b.assignmentExpression("=", k("a"), k("b")), k("c")),
      "(a = b) ??? c;",
    );
    check(unknown(b.unaryExpression("!", k("a")), k("b.c")), "!a ??? b.c;");
    check(Object.assign(unknown(), { type: "LogicalExpression" }), "a ??? b;");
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

  describe("Flow types", function () {
    this.timeout(20000);

    // Babel as recast/parsers/flow sets it up, Babel with Flow's syntax
    // everywhere (which leaves out JSX), and Flow's own parser. They disagree
    // about what needs parentheses, so each one judges the code it can read.
    const judges: { [name: string]: (source: string) => any } = {
      "recast/parsers/flow": (source) => flowParser.parse(source),
      "Babel with all Flow syntax": (source) =>
        babelParser.parse(source, {
          sourceType: "module",
          tokens: true,
          plugins: [["flow", { all: true }]],
        }),
      "flow-parser": (source) => {
        const ast = require("flow-parser").parse(source, { tokens: true });
        assert.deepStrictEqual(ast.errors, []);
        delete ast.errors;
        return ast;
      },
    };
    // The printer cannot print these nodes of flow-parser yet.
    const unprintable = /"type":"(PropertyDefinition|TupleType\w*Element)"/;

    // What each parser reads in a piece of code, or null if it can't.
    const meanings = new Map<string, string | null>();
    const meaningTo = (judge: string, code: string) => {
      const key = `${judge}\n${code}`;
      let meaning = meanings.get(key);
      if (meaning === undefined) {
        try {
          meaning = serialize(flattenTypes(forgetParens(judges[judge](code))));
        } catch {
          meaning = null;
        }
        meanings.set(key, meaning);
      }
      return meaning;
    };
    const fill = (position: string, type: string) =>
      position.replace(/HOLE/g, () => `(${type})`);

    // Replaces the types called HOLE, unless `type` is not valid at all.
    const editFlow = (name: string, source: string, type: string) => {
      const parser = { parse: judges[name] };
      let ast: any;
      let moved: any;
      try {
        ast = recast.parse(source, { parser });
        moved = recast.parse(`type Moved = ${type};`, { parser });
      } catch {
        return null;
      }
      visit(ast, {
        visitGenericTypeAnnotation(path: any) {
          if (path.node.id.name !== "HOLE") return this.traverse(path);
          path.replace(moved.program.body[0].right);
          return false;
        },
      });
      const { code } = recast.print(ast);
      const expected = serialize(flattenTypes(forgetParens(ast.program.body)));
      let got = null;
      try {
        const file = judges[name](code);
        got = serialize(
          flattenTypes(forgetParens((file.program || file).body)),
        );
      } catch {}
      assert.strictEqual(got, expected, `${source} became ${code} (${name})`);
      return code;
    };

    Object.keys(judges).forEach((name) => {
      it(`keep their source and meaning when edited (${name})`, function () {
        const parser = { parse: judges[name] };
        let count = 0;
        const types = [
          ...FLOW_TYPES,
          "?(A)",
          "(?A) | U",
          "typeof (A)",
          "?typeof (A)",
          "(A)[]",
          "?(A)[]",
          "[(?A)]",
        ];
        const positions = [
          ...FLOW_TYPE_POSITIONS,
          "HOLE => R",
          "?HOLE => R",
          "typeof HOLE => R",
          "(typeof (HOLE)) => R",
          "?((HOLE) => R)",
          "<T>(HOLE) => R",
          "<T>((HOLE)) => R",
          "{ m((HOLE)): R }",
        ];
        positions.forEach((position) => {
          types.forEach((type) => {
            const source = `type A = ${fill(position, type)};`;
            let ast;
            try {
              ast = recast.parse(source, { parser });
            } catch {}
            if (ast) assert.strictEqual(recast.print(ast).code, source);
            if (editFlow(name, `type A = ${position};`, type)) ++count;
          });
        });
        // Edits after and within parameters that have parentheses.
        for (const param of ["(K | L)", "((?K) | L)", "((?K)[])", "([?K])"]) {
          for (const position of [
            `{ m(${param}): HOLE }`,
            `(X, ${param}) => HOLE`,
            `(...${param}) => HOLE`,
            `<T>(${param}) => HOLE`,
            `{ (${param}): HOLE }`,
          ]) {
            for (const type of ["N", "?N", "N | M", "() => N"]) {
              editFlow(name, `type A = ${position};`, type);
              editFlow(
                name,
                `type A = ${position.replace("K", "HOLE")};`,
                type,
              );
            }
          }
        }
        assert.ok(count > 500, `only ${count} were valid`);
      });

      it(`keep the parentheses they need when edited (${name})`, function () {
        const check = (source: string, type: string, expected: string) => {
          const code = editFlow(name, source, type);
          if (code !== null) assert.strictEqual(code, expected);
        };
        const unedited = [
          "declare export default ((() => K), G) => Y;",
          "declare export default (...typeof ((?K)[]) => X) => Y;",
          "type A = typeof (K) => X;",
          "type A = <T>(((??K) & L)) => X;",
        ];
        unedited.forEach((source) => check(source, "K", source));

        // These were lost if only the type after the parameters changed.
        for (const [before, after] of [
          ["type A = { m(([?K])): ", " };"],
          ["type A = { m(((?K)[])): ", " };"],
          ["declare function f(([?K])): ", ";"],
          ["type A = (...([?K])) => ", ";"],
        ]) {
          check(`${before}HOLE${after}`, "?N", `${before}?N${after}`);
        }
        check(
          "type A = HOLE[];",
          "(X, ([?K])) => L",
          "type A = ((X, ([?K])) => L)[];",
        );
        check("type A = { [([K])]: HOLE };", "?N", "type A = { [([K])]: ?N };");
        check("type A = { [HOLE]: X };", "[?K]", "type A = { [([?K])]: X };");

        check("type A = typeof (K) => HOLE;", "N", "type A = typeof (K) => N;");

        // `?(A | U) => B` means `?((A | U) => B)`.
        check("type A = ?HOLE => B;", "A | U", "type A = (?(A | U)) => B;");
        check("type A = ?HOLE[] => B;", "A | U", "type A = ?(A | U)[] => B;");
        check(
          "type A = HOLE => B;",
          "typeof (K)",
          "type A = (typeof (K)) => B;",
        );

        // With an arrow after it, `((a): B)` is a function.
        for (const start of ["(a)", "(a, b)", "(a: X)", "(a = b)"]) {
          check(`(${start}: HOLE);`, "K => L", `(${start}: (K => L));`);
          check(
            `(${start}: HOLE);`,
            "{ p: K => L }",
            `(${start}: { p: K => L });`,
          );
        }
        check(
          "x = (b): ({ p: HOLE }) => c;",
          "P => R",
          "x = (b): ({ p: P => R }) => c;",
        );
      });

      it(`have the parentheses they need (${name})`, function () {
        for (const source of [
          "type A = (X, ((??K) | L)) => Y;",
          "type A = (X, ((??K) & L)) => Y;",
          "type A = (X, ((?K)[] & L)) => Y;",
          "type A = { m((this => B)): Y };",
          "type A = typeof (a['b']) => B;",
          "type A = (typeof (a['b'])) => B;",
          "x = (a): ({ m((K => L)): M }) => b;",
          "x = (a): { m((K => L)): M } => b;",
          "x = (a): { p: <T: (K => L)>() => M } => b;",
          "((a, b): (K => L));",
          "((a: K): (L => M));",
          "((a: K): ?((L) => M));",
          "((a: K): { p: L => M });",
          "f?.<(<T>() => K)>();",
          "declare function f([??K]): X;",
        ]) {
          const meaning = meaningTo(name, source);
          if (meaning === null) continue;
          const { code } = recast.prettyPrint(
            forgetParens(judges[name](source)),
          );
          assert.strictEqual(meaningTo(name, code), meaning, code);
        }

        // Edited so that everything around the parameters is printed again.
        const check = (source: string, type: string) =>
          editFlow(name, source, type);
        check("type A = { m((this)): HOLE };", "?N");
        check("type A = (this) => HOLE;", "?N");
        check("type A = { m((this => B)): HOLE };", "?N");
        check("x = (a): { m((K => L)): HOLE } => b;", "?N");
        check("x = (a): { m(HOLE): M } => b;", "K => L");
        check("x = (a): ({ m(HOLE): M }) => b;", "K => L");
        check("type A = { m(HOLE): M };", "this => B");
        check("type A = { m(HOLE): M };", "this");
        assert.strictEqual(
          editFlow(name, "type A = (X, ((?K)  |  HOLE)) => R;", "Z"),
          "type A = (X, ((?K)  |  Z)) => R;",
        );
        assert.strictEqual(
          editFlow(name, "type A = (X, (HOLE)) => R;", "(?K)  |  L"),
          "type A = (X, ((?K)  |  L)) => R;",
        );
        assert.strictEqual(
          editFlow(name, "type A = { m(((?K)  |  HOLE)): R };", "Z"),
          "type A = { m(?K | Z): R };",
        );
      });

      it(`keep their meaning when nested (${name})`, function () {
        let count = 0;
        const check = (source: string) => {
          const expected = meaningTo(name, source);
          if (!expected || unprintable.test(expected)) return;
          const { code } = recast.prettyPrint(
            forgetParens(judges[name](source)),
          );
          // The other parsers must read the same in it, if they can read
          // the source.
          Object.keys(judges).forEach((judge) => {
            const meaning = meaningTo(judge, source);
            if (!meaning) return;
            assert.strictEqual(
              meaningTo(judge, code),
              meaning,
              `${source} became ${code} (according to ${judge})`,
            );
          });
          ++count;
        };
        FLOW_TYPES.forEach((type) => {
          FLOW_TYPE_POSITIONS.forEach((outer) => {
            check(`type A = ${fill(outer, type)};`);
            // Every declaration, and three levels, for some of the types, to
            // keep this fast.
            if (FLOW_TYPES_NESTED_DEEPER.includes(type)) {
              FLOW_DECLARATIONS.forEach((declaration) =>
                check(fill(declaration, fill(outer, type))),
              );
              FLOW_TYPE_POSITIONS.forEach((inner) =>
                check(`type A = ${fill(outer, fill(inner, type))};`),
              );
            }
          });
        });
        assert.ok(count > 5000, `only ${count} were valid`);
      });
    });

    const check = (source: string, expected = source) =>
      assert.strictEqual(
        recast.prettyPrint(forgetParens(flowParser.parse(source))).code,
        expected,
      );

    it("get parentheses where their first characters would be misread", function () {
      // `[[` begins an internal slot.
      check("type A = { [([K])]: X };");
      check("type A = { [([K] | L)]: X };");
      check("type A = { [k: [K]]: X };");
      // `<<` is an operator here, but not after a type's name.
      check("class C implements I<(<T>() => K)> {}");
      check("interface I extends J<(<T>() => K)> {}");
      check("declare class C extends B<(<T>() => K)> {}");
      check("f?.<(<T>() => K)>();");
      // recast/parsers/flow takes these for JSX.
      ["new C<(<T>() => K)>();", "f<<T>() => K>();"].forEach((source) =>
        assert.strictEqual(
          recast.prettyPrint(
            forgetParens(judges["Babel with all Flow syntax"](source)),
          ).code,
          source,
        ),
      );
      check("type A = G<<T>() => K>;");
      check("class C extends B<<T>() => K> {}");
      check("class C implements I<X, <T>() => K> {}");
      // A parameter without a name that looks like one with: `(a?: K)`.
      check("type A = (X, ((?K)[])) => Y;");
      check("type A = (X, ([?K])) => Y;");
      check("type A = (...((?K)[])) => X;");
      check("type A = { m(((?K)[])): X };");
      check("type A = { (([?K])): X };");
      check("declare function f(((?K) => X)): Y;");
      check("declare function f((<T>() => K)): X;");
      check("type A = (?K)[] => Y;");
      check("type A = ([?K], X) => Y;");
      check("type A = (X, (K | L)[]) => Y;");
      check("type A = (X, <T>() => K) => Y;");
      // `??` is an operator where a type isn't expected.
      check("type A = (X, ?(?K)) => Y;");
      check("declare function f(?(?K)): X;");
      check("declare export default ?(?K);");
      check("declare export default (<T>() => K);");
      check("type A = (??K) => Y;");
      check("type A = ??K;");
    });

    it("get parentheses after `typeof`", function () {
      check("type A = typeof (K | L);");
      check("type A = typeof (K & L);");
      check("type A = typeof (?K);");
      check("type A = typeof (K[]);");
      check('type A = typeof (K["a"]);');
      check('type A = typeof (K?.["a"]);');
      check("type A = typeof (A => K);");
      check("type A = (typeof (K[])) => X;");
      check("type A = typeof k => X;");
      check("type A = typeof () => K;");
      check("type A = typeof k[];");
      check("x = (a): typeof () => K => b;");
      check("x = (a): typeof (() => K) | X => b;");
    });

    it("get parentheses if `this` would name a parameter", function () {
      check("type A = { m((this)): X };");
      check("type A = { m((this[])): X };");
      check("type A = (X, (this)) => Y;");
      check("type A = (this) => X;", "type A = this => X;");
      check("type A = { m(X, this): X };");
      check("type A = (this, X) => Y;");
      check("declare function f((this)): X;");
    });

    it("tell their own parentheses from those of a parameter list", function () {
      const check = (source: string, expected: boolean[]) => {
        const parens: boolean[] = [];
        const find = (path: any) => {
          const node = path.getValue();
          if (!node || typeof node !== "object") return;
          if (node.type === "FunctionTypeParam") {
            parens.push(path.call((p: any) => p.hasParens(), "typeAnnotation"));
            return;
          }
          Object.keys(node).forEach((key) => {
            if (key !== "loc" && key !== "original") path.call(find, key);
          });
        };
        find(FastPath.from(recast.parse(source, { parser: flowParser })));
        assert.deepStrictEqual(parens, expected, source);
      };
      check("type A = { m(K): X };", [false]);
      check("type A = { m((K)): X };", [true]);
      check("type A = { m /* ( */ (K): X };", [false]);
      check("type A = { m<T>(K): X };", [false]);
      check("type A = { m<T>((K)): X };", [true]);
      check("type A = { (K): X };", [false]);
      check("type A = { ((K)): X };", [true]);
      check("declare function f(K): X;", [false]);
      check("declare function f((K)): X;", [true]);
    });

    it("end an optional indexed access with parentheses", function () {
      check('type A = (K?.["a"][])["p"];');
      check('type A = (K?.["a"][][])["p"];');
      check('type A = K?.["a"][]["p"];');
      check('type A = K?.["a"][]?.["p"];');
      check('type A = (K?.["a"])["p"][];');
    });

    it("get parentheses in the return type of an arrow function", function () {
      check("x = (a): { p: (K => L) } => b;");
      check("x = (a): { m(): (K => L) } => b;");
      check("x = (a): { m((K => L)): X } => b;");
      check("x = (a): X[(K => L)] => b;");
      check("x = (a): { p: ((K, L) => M) } => b;");
      check("x = (a): { p: (c: (K => L)) => M } => b;");
      check("x = (a): (K => L) => b;");
      // These are function types whatever follows them.
      check("x = (a): { p: () => K } => b;");
      check("x = (a): { p: (c: K) => L } => b;");
      check("x = (a): { p: <T>(T) => L } => b;");
      check("x = (a): { m(K): L } => b;");
      // Brackets and type arguments begin anew.
      check("x = (a): [K => L] => b;");
      check("x = (a): G<K => L> => b;");
      check("x = (a): { p: G<K => L> } => b;");
      // Other return types and annotations are not affected.
      check("function f(): { p: K => L } {}");
      check("x = (a: { p: K => L }) => b;");
    });

    it("take no longer per level however deeply they nest", function () {
      // Each level of these used to double or triple the time.
      const depth = 40;
      [
        `type A = ${"(".repeat(depth)}K${" => L)".repeat(depth)} => L;`,
        `x = (a): (${"K => ".repeat(depth)}L) => b;`,
      ].forEach((source) =>
        assert.strictEqual(
          recast.prettyPrint(forgetParens(flowParser.parse(source)), {
            wrapColumn: Infinity,
          }).code,
          source,
        ),
      );
    });

    it("keep an assignment in a type cast within parentheses", function () {
      check("x = ((k = l): U);");
      check("x = ((k += l): U);");
      check("x = (k ? l : m: U);");
      check("x = (() => k: U);");
    });

    function edit(source: string, replacement: any, parser: any = flowParser) {
      const ast = recast.parse(source, { parser });
      let found = false;
      visit(ast, {
        visitGenericTypeAnnotation(path) {
          if ((path.node.id as any).name !== "HOLE") return this.traverse(path);
          found = true;
          path.replace(replacement);
          return false;
        },
      });
      assert.ok(found);
      return recast.print(ast).code;
    }
    const nullable = () =>
      b.nullableTypeAnnotation(
        b.genericTypeAnnotation(b.identifier("N"), null),
      );
    const flowParserItself = {
      parse: (source: string) =>
        require("flow-parser").parse(source, { tokens: true }),
    };
    const bothParsers = [flowParser, flowParserItself];

    it("get parentheses when they are put into existing code", function () {
      bothParsers.forEach((parser) => {
        const check = (source: string, replacement: any, expected: string) =>
          assert.strictEqual(edit(source, replacement, parser), expected);
        // The parentheses of a parameter list group nothing.
        check(
          "type A = { m(HOLE[]): X };",
          nullable(),
          "type A = { m(((?N)[])): X };",
        );
        check(
          "type A = { (HOLE[]): X };",
          nullable(),
          "type A = { (((?N)[])): X };",
        );
        check(
          "declare function f(HOLE[]): X;",
          nullable(),
          "declare function f(((?N)[])): X;",
        );
        check("type A = { m(HOLE): X };", nullable(), "type A = { m(?N): X };");
        check(
          "type A = { m((HOLE)[]): X };",
          nullable(),
          "type A = { m(((?N)[])): X };",
        );
        // Those of the first parameter before an arrow do.
        check("type A = (HOLE[]) => X;", nullable(), "type A = ((?N)[]) => X;");
        check(
          "type A = (X, HOLE[]) => Y;",
          nullable(),
          "type A = (X, ((?N)[])) => Y;",
        );
        check("type A = (X, HOLE) => Y;", nullable(), "type A = (X, ?N) => Y;");
        // A second pair, where one pair looks like `(a?: K)`.
        check(
          "type A = (X, (HOLE)) => Y;",
          nullable(),
          "type A = (X, ((?N))) => Y;",
        );
        check(
          "declare function f(X, (HOLE)): Y;",
          nullable(),
          "declare function f(X, ((?N))): Y;",
        );
        check("type A = ((HOLE)) => Y;", nullable(), "type A = (?N) => Y;");
        check(
          "type A = { [HOLE]: X };",
          b.tupleTypeAnnotation([
            b.genericTypeAnnotation(b.identifier("N"), null),
          ]),
          "type A = { [([N])]: X };",
        );
      });
    });

    it("stay as they are where their parser needed no parentheses", function () {
      // Flow's own parser takes all of these, and Babel takes none.
      [
        "x = (a): { p: K => L } => b;",
        "x = (a): { p: (K, L) => M }[] => b;",
        "class C implements I<<T>() => K> {}",
        "interface I extends J<<T>() => K> {}",
        "declare function f([?K]): X;",
        "declare function f(<T>() => K): X;",
        "type A = (X, [?K]) => Y;",
        "declare export default <T>() => K;",
        "declare export default ??K;",
        "x = (k = l: U);",
      ].forEach((source) => {
        const ast = recast.parse(`${source}\nq;`, { parser: flowParserItself });
        ast.program.body[1].expression = b.identifier("r");
        assert.strictEqual(recast.print(ast).code, `${source}\nr;`);
      });

      // An edit within such a type does not add them either.
      assert.strictEqual(
        edit(
          "x = (a): { p: K => HOLE } => b;",
          b.genericTypeAnnotation(b.identifier("N"), null),
          flowParserItself,
        ),
        "x = (a): { p: K => N } => b;",
      );
      assert.strictEqual(
        edit("x = (a): { p: (K) => HOLE } => b;", nullable(), flowParserItself),
        "x = (a): { p: K => ?N } => b;",
      );
      assert.strictEqual(
        edit(
          "x = (a): { p: (X, K) => HOLE } => b;",
          nullable(),
          flowParserItself,
        ),
        "x = (a): { p: (X, K) => ?N } => b;",
      );
    });

    it("do not get a space after the `<` of type arguments", function () {
      assert.strictEqual(
        edit("type A = G<<T>() => HOLE>;", nullable()),
        "type A = G<<T>() => ?N>;",
      );
    });

    it("get a space after a word they would fuse with", function () {
      const check = (source: string, expected: string) => {
        const ast = recast.parse(source, { parser: flowParser });
        visit(ast, {
          visitFunctionTypeAnnotation(path) {
            path.node.params = [
              b.functionTypeParam(
                null,
                b.genericTypeAnnotation(b.identifier("A"), null),
                false,
              ),
            ];
            return false;
          },
        });
        assert.strictEqual(recast.print(ast).code, expected);
      };
      check("declare export default()=>K;", "declare export default A => K;");
      check("type X = G<()=>K>;", "type X = G<A => K>;");
      // `typeof A => K` would mean `(typeof A) => K`.
      check("type X = { m: typeof()=>K };", "type X = { m: typeof(A => K) };");
    });
  });

  describe("syntax proposals", function () {
    this.timeout(20000);
    const parse = (plugins: any[]) => (source: string) =>
      babelParser.parse(source, {
        sourceType: "module",
        tokens: true,
        plugins,
      });
    const common = [
      "functionBind",
      "doExpressions",
      "asyncDoExpressions",
      "moduleBlocks",
      "throwExpressions",
    ];
    const dialects: { [name: string]: (source: string) => any } = {
      typescript: parse([
        ...common,
        "typescript",
        ["pipelineOperator", { proposal: "minimal" }],
      ]),
      flow: parse([
        ...common,
        "flow",
        ["pipelineOperator", { proposal: "fsharp" }],
      ]),
      hack: parse([
        ...common,
        ["pipelineOperator", { proposal: "hack", topicToken: "#" }],
      ]),
    };
    const expressions = [
      ...Object.values(EXPRESSIONS),
      "o::k",
      "::k.m",
      "o.p::k.m",
      "{k:1}::k",
      "function(){}::k",
      "(k ? ::k.m : m)",
      "throw k",
      "do{k}",
      "async do{k}",
      "module {}",
      "k |> l",
      "k |> l(#)",
    ];
    const positions = [
      ...POSITIONS,
      "HOLE::b;",
      "x=HOLE::b;",
      "x=a::HOLE;",
      "x=a::HOLE.p;",
      "x=::HOLE.p;",
      "x=HOLE?.<U>();",
      "x=new HOLE<U>();",
      "x=HOLE<U>();",
      "x=HOLE|>b;",
      "x=b|>HOLE;",
      "x=b|>HOLE<<c;",
      "x=b|>HOLE+#;",
      "class C extends HOLE<U>{}",
      "class C extends HOLE.p{}",
      "class C extends new HOLE(){}",
    ];

    Object.keys(dialects).forEach((name) => {
      it(`keep their meaning in every position (${name})`, function () {
        const failures: string[] = [];
        let count = 0;
        positions.forEach((position) => {
          expressions.forEach((expression) => {
            // `throw k;` is a statement either way.
            if (position === "HOLE;" && expression === "throw k") return;
            const source = wrap(
              position.replace("HOLE", () => `(${expression})`),
            );
            let ast;
            try {
              ast = dialects[name](source);
            } catch {
              return;
            }
            ++count;
            const want = serialize(ast);
            const { code } = recast.prettyPrint(forgetParens(ast));
            try {
              if (serialize(dialects[name](code)) === want) return;
            } catch {}
            failures.push(`${position} <- ${expression}: ${code}`);
          });
        });
        assert.deepStrictEqual(failures, []);
        assert.ok(count > 3000, `only ${count} were valid`);
      });
    });

    it("get no parentheses that they don't need", function () {
      const check = (name: string, source: string) =>
        assert.strictEqual(
          recast.prettyPrint(forgetParens(dialects[name](source))).code,
          source,
        );
      ["typescript", "flow"].forEach((name) => {
        check(name, "a::b.c();");
        check(name, "a::b::c;");
        check(name, "x = o::k?.<U>();");
        check(name, "x = a.b::c.d;");
        check(name, "x = new ::a.b();");
        check(name, "x = a::::b.c;");
      });
      check("typescript", "x = a::k<T>;");
      check("typescript", "x = a::k<T>();");
      check("typescript", "x = a::(k()<T>);");
      check("typescript", "x = (a::k<T>)?.<U>();");
      check("typescript", "class C extends (a::k<T>) {}");
      check("typescript", "class C extends k<T> {}");
      check("typescript", "x = a::(k?.m<T>);");
      check("hack", "x = (k |> l(#)) ? b : c;");
      check("hack", "async () => a |> await # + 1;");
      check("typescript", "async () => a |> (await b) << c;");
      check("hack", "throw k;");
      check("hack", "(throw k) + b;");
    });

    it("keep `::` apart from a colon before it", function () {
      const ast = recast.parse("x={p:HOLE};", {
        parser: { parse: dialects.typescript },
      });
      replaceHole(
        ast,
        b.bindExpression(
          null,
          b.memberExpression(b.identifier("a"), b.identifier("b")),
        ),
      );
      const { code } = recast.print(ast);
      assert.strictEqual(code, "x={p: ::a.b};");
      dialects.typescript(code);
    });
  });

  it("prints negative zero as zero only for noncomputed keys", function () {
    [recastBabelParser, parsers.acorn].forEach((parser) => {
      const ast = recast.parse(
        "const obj = { 0: 1, [0]: 2 }; class C { 0() {} }",
        { parser },
      );
      const [variable, cls] = ast.program.body;
      const props = variable.declarations[0].init.properties;
      props[0].key.value = props[1].key.value = cls.body.body[0].key.value = -0;
      [recast.print, recast.prettyPrint].forEach((print) => {
        const code = print(ast).code;
        assert.ok(code.includes("[-0]"));
        recast.parse(code, { parser });
      });
    });
  });

  it("preserves ASI before a replacement negative zero", function () {
    [recastBabelParser, parsers.acorn].forEach((parser) => {
      const ast = recast.parse("let x = 1\n0 * Infinity;\nx;", { parser });
      ast.program.body[1].expression.left.value = -0;
      const code = recast.print(ast).code;
      assert.strictEqual(recast.parse(code, { parser }).program.body.length, 3);
      assert.ok(code.includes("-0 * Infinity"));
    });
  });

  it("preserves ASI when reprinting an enclosing expression", function () {
    const ast = recast.parse("let x = 1\n0 * 2;");
    const expr = ast.program.body[1].expression;
    expr.operator = "/";
    expr.left.value = -0;
    const code = recast.print(ast).code;
    assert.strictEqual(recast.parse(code).program.body.length, 2);
    assert.ok(code.includes("-0 / 2"));
  });

  it("preserves ASI when rebuilding a statement list", function () {
    for (const prefix of ["", "/* note */ ", "// note\n"]) {
      const ast = recast.parse("f()\n" + prefix + "0 * Infinity;\nremove();");
      ast.program.body.pop();
      ast.program.body[1].expression.left.value = -0;
      const code = recast.print(ast).code;
      assert.strictEqual(recast.parse(code).program.body.length, 2);
      assert.ok(code.includes("-0 * Infinity"));
    }
  });

  it("preserves a directive before negative zero", function () {
    const parser = recastBabelParser;
    const ast = recast.parse('function f() { "use strict"\n0; }', { parser });
    ast.program.body[0].body.body[0].expression.value = -0;
    const code = recast.print(ast).code;
    const block = recast.parse(code, { parser }).program.body[0].body;
    assert.strictEqual(block.directives[0].value.value, "use strict");
    assert.strictEqual(block.body[0].expression.operator, "-");
  });

  it("discards cached negative zero when printing positive zero", function () {
    const babel = b.numericLiteral(0);
    babel.extra = { rawValue: -0, raw: "-0" };
    const estree = { ...b.literal(0), raw: "-0" };
    [babel, estree].forEach((node) => {
      assert.strictEqual(recast.print(node).code, "0");
    });
  });

  it("prints Flow enum zero as a numeric token", function () {
    const parser = flowParser;
    const ast = recast.parse("enum E of number { A = 0 }", { parser });
    ast.program.body[0].body.members[0].init.value = -0;
    [recast.print, recast.prettyPrint].forEach((print) => {
      recast.parse(print(ast).code, { parser });
    });
  });

  it("preserves the sign when zero is changed in place", function () {
    [recastBabelParser, parsers.acorn].forEach((parser) => {
      const ast = recast.parse("1 / 0;", { parser });
      ast.program.body[0].expression.right.value = -0;
      assert.strictEqual(recast.print(ast).code, "1 / -0;");
      assert.strictEqual(recast.prettyPrint(ast).code, "1 / -0;");
    });
  });

  it("parenthesizes negative numbers like unary expressions", function () {
    const literals: { [source: string]: () => any } = {
      "-0": () => b.numericLiteral(-0),
      "-1": () => b.numericLiteral(-1),
      "-2": () => b.literal(-2),
      "-3n": () => b.bigIntLiteral("-3"),
      "-4m": () => b.decimalLiteral("-4"),
    };
    Object.keys(literals).forEach((source) => {
      const check = (position: string, expected: string) => {
        expected = expected.replace("HOLE", source);
        [recast.print, recast.prettyPrint].forEach((print) => {
          const ast = recast.parse(position, { parser: parsers.babel });
          replaceHole(ast, literals[source]());
          assert.strictEqual(print(ast).code, expected);
        });
      };
      check("HOLE ** 2;", "(HOLE) ** 2;");
      check("2 ** HOLE;", "2 ** HOLE;");
      check("HOLE.p;", "(HOLE).p;");
      check("HOLE[p];", "(HOLE)[p];");
      check("HOLE();", "(HOLE)();");
      check("HOLE!;", "(HOLE)!;");
      check("HOLE * 2;", "HOLE * 2;");
      check("f(HOLE);", "f(HOLE);");
      check("!HOLE;", "!HOLE;");
    });

    // A type like `-1[]` needs none.
    const type = b.tsLiteralType(b.numericLiteral(-1));
    const print = (node: any) => recast.print(node).code;
    assert.strictEqual(print(b.tsArrayType(type)), "-1[]");
    assert.strictEqual(
      print(b.tsUnionType([type, b.tsStringKeyword()])),
      "-1 | string",
    );
  });

  it("parenthesizes a conditional type that looks like an arrow function", function () {
    const check = (source: string) =>
      assert.strictEqual(
        recast.prettyPrint(
          unwrapTypes(forgetParens(parsers.babel.parse(source))),
        ).code,
        source,
      );
    check("x = <(X extends Y ? () => K : Z)> k;");
    check("x = <X extends Y ? <T>() => K : Z> k;");
    check("x = <X extends Y ? A : Z> k;");
    check("x = <(X extends Y ? Z : () => K)> k;");
    check("x = <(X extends Y ? A : X extends Z ? () => K : B)> k;");
  });

  it("compares nested sources without the usual parentheses once", function () {
    // Every level used to compare everything below it.
    const parser = {
      parse: (source: string) =>
        babelParser.parse(source, { tokens: true, plugins: ["functionBind"] }),
    };
    const countReads = (before: string, after: string, depth: number) => {
      const source = before.repeat(depth) + "K" + after.repeat(depth);
      const ast = recast.parse(`x = ${source};`, { parser });
      ast.program.body[0].expression.left.name = "y";
      let reads = 0;
      recast.visit(ast, {
        visitIdentifier({ node }) {
          if (node.name === "K") {
            Object.defineProperty(node, "name", {
              enumerable: true,
              get() {
                ++reads;
                return "K";
              },
            });
          }
          return false;
        },
      });
      assert.strictEqual(recast.print(ast).code, `y = ${source};`);
      return reads;
    };
    for (const [before, after] of [
      ["new ", ""],
      ["a ? ::b[", "] : c"],
    ]) {
      assert.strictEqual(
        countReads(before, after, 40),
        countReads(before, after, 20),
      );
    }
  });

  it("parenthesizes JSX that is followed by `<`", function () {
    const check = (source: string) =>
      assert.strictEqual(
        recast.prettyPrint(forgetParens(flowParser.parse(source))).code,
        source,
      );
    check("x = (<a />) < b;");
    check("x = (<></>) < b;");
    check("x = (c + <a />) < b;");
    check("x = (!<a />) < b;");
    check("x = c + (() => <a />) < b;");
    check("x = c * (d + <a />) < b;");
    check("x = <a /> << b;");
    check("x = <a /> <= b;");
    check("x = <a /> > b;");
    check("x = b < <a />;");
    check("x = <a />.p < b;");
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
    // Thousands of sources are parsed three times each.
    this.timeout(20000);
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

  it("keeps moved source that is valid where it is moved to", function () {
    const parser = {
      parse: (source: string) =>
        babelParser.parse(source, {
          sourceType: "module",
          tokens: true,
          plugins: ["typescript", "decorators", "functionBind"],
        }),
    };
    const check = (source: string, position: string, expected: string) => {
      const ast = recast.parse(`f(${source});\n${position}`, { parser });
      const [node] = ast.program.body.shift().expression.arguments;
      replaceHole(ast, node);
      const { code } = recast.print(ast);
      assert.strictEqual(code, expected);
      assert.strictEqual(
        serialize(parser.parse(code)),
        serialize(parser.parse(position.replace("HOLE", `(${source})`))),
        code,
      );
    };

    for (const source of ["new new A", "new new A<T>", "new new new A.b"]) {
      check(source, "x = HOLE;", `x = ${source};`);
      check(source, "f(HOLE);", `f(${source});`);
      check(source, "x = HOLE * b;", `x = ${source} * b;`);
    }
    check(
      "new new A",
      "class C extends HOLE {}",
      "class C extends new new A {}",
    );
    check("new A", "HOLE::b;", "new A::b;");
    check("new new A", "HOLE::b;", "new new A::b;");
    check("new A", "x = a::HOLE;", "x = a::new A;");
    check("new new A", "HOLE.p;", "new new A()().p;");

    // The type arguments of a `new` without `()` can't be followed by these.
    for (const operator of [
      "<",
      "<=",
      "<<",
      ">",
      ">=",
      ">>",
      ">>>",
      "+",
      "-",
      "%",
    ]) {
      check(
        "new A<T>",
        `x = HOLE ${operator} b;`,
        `x = new A<T>() ${operator} b;`,
      );
      check(
        "-new A<T>",
        `x = HOLE ${operator} b;`,
        `x = -new A<T>() ${operator} b;`,
      );
      check(
        "new A<T>",
        `x = b ${operator} HOLE;`,
        `x = b ${operator} new A<T>;`,
      );
      check(
        "new A<T>",
        `x = (HOLE) ${operator} b;`,
        `x = (new A<T>) ${operator} b;`,
      );
    }
    for (const operator of ["*", "==", "|"]) {
      check(
        "new A<T>",
        `x = HOLE ${operator} b;`,
        `x = new A<T> ${operator} b;`,
      );
    }
    check(
      "new A<T>",
      "class C extends HOLE {}",
      "class C extends new A<T>() {}",
    );
    check("a::new A", "HOLE();", "a::new A()();");

    for (const source of [
      "new A",
      "a  +  b",
      "a  =>  b",
      "a[ b ]",
      "a  ?  b  :  c",
      "{ a:1 }",
      "function  () {}",
      "a  as  T",
    ]) {
      check(source, "@(HOLE) class C {}", `@(${source}) class C {}`);
      check(source, "@HOLE class C {}", `@(${source}) class C {}`);
    }
    check("a.b", "@HOLE class C {}", "@a.b class C {}");
    check("a( b )", "@HOLE class C {}", "@a( b ) class C {}");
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
    check("/r/", "x=HOLE in b;", "x=/r/ in b;");
    check("/r/", "x=HOLE/**/in b;", "x=/r/ in b;");

    // A comment that is deleted doesn't keep them apart anymore.
    check("b", "typeof/*c*/HOLE;", "typeof b;");
    check("-b", "x-/*c*/HOLE;", "x- -b;");
    check("!--b", "x</*c*/HOLE;", "x< !--b;");
    check("z", "HOLE/*c*/in b;", "z in b;");

    // The end of a comment, or a `!` alone, can't fuse with anything.
    check("b", "f(/*c*/HOLE.p);", "f(/*c*/b.p);");
    check("/r/", "f(/*c*/HOLE.p);", "f(/*c*//r/.p);");
    check("!b", "x=a<HOLE;", "x=a<!b;");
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

  it("prints an expression that is the root of the tree", function () {
    const check = (parser: any, source: string, expected: string) => {
      const { expression } = recast.parse(source, { parser }).program.body[0];
      assert.strictEqual(recast.print(expression).code, expected);
    };
    // Babel marks the node as parenthesized, but its location excludes them.
    check(recastBabelParser, "(a in b);", "(a in b)");
    check(recastBabelParser, "(a, b);", "(a, b)");
    check(parsers.acorn, "(a in b);", "a in b");
    check(parsers.acorn, "a.b;", "a.b");
  });

  it("parenthesizes a decorator that continues after parentheses", function () {
    const parse = (source: string) =>
      babelParser.parse(source, {
        sourceType: "module",
        tokens: true,
        createParenthesizedExpressions: true,
        plugins: ["decorators"],
      });
    const call = () => b.callExpression(b.identifier("f"), []);
    const check = (expression: any, expected: string) => {
      const ast = recast.parse("@x class C {}", { parser: { parse } });
      ast.program.body[0].decorators[0].expression = expression;
      const { code } = recast.print(ast);
      assert.strictEqual(code, expected);
      parse(code);
    };
    const member = (object: any) =>
      b.memberExpression(object, b.identifier("p"));
    const parenthesized = () => b.parenthesizedExpression(call());
    check(parenthesized(), "@(f()) class C {}");
    check(b.callExpression(parenthesized(), []), "@(f())() class C {}");
    check(member(parenthesized()), "@((f()).p) class C {}");
    check(
      b.callExpression(member(parenthesized()), []),
      "@((f()).p()) class C {}",
    );
    check(member(call()), "@(f().p) class C {}");
    check(member(b.identifier("a")), "@a.p class C {}");
  });

  it("prints each of these with just the parentheses it needs", function () {
    const parse = (plugins: any[], source: string) =>
      babelParser.parse(source, {
        sourceType: "module",
        plugins: ["decorators", ...plugins],
        createImportExpressions: source.includes("import("),
      });
    const check = (plugins: any[], sources: string[]) =>
      sources.forEach((source) => {
        const clean = (ast: any) => unwrapTypes(forgetParens(ast));
        const ast = clean(parse(plugins, source));
        const { code } = recast.prettyPrint(ast);
        assert.strictEqual(code, source);
        assert.strictEqual(
          serialize(clean(parse(plugins, code))),
          serialize(clean(parse(plugins, source))),
        );
      });

    check(
      [],
      [
        'new (import("a").b)();',
        "for (o?.[a in b]; ; ) {}",
        "for (new F(a in b); ; ) {}",
        "for (f?.(a in b); ; ) {}",
        "for (import(a in b); ; ) {}",
        "for (x = (a in b); ; ) {}",
        "for ((async) of y) {}",
        "1, {};",
      ],
    );
    check(
      ["functionBind", "doExpressions", "asyncDoExpressions"],
      [
        "x = a ? (::b.c)() : d;",
        "x = a ? (::b.c) : d;",
        "(async do {});",
        "async do {}::a;",
      ],
    );
    check(["moduleBlocks"], ["@(module {\n\n})\nclass A {}"]);
    check(
      ["typescript"],
      [
        "({})<T>;",
        "type A = X extends (x: any) => x is (Y extends Z ? A : B) ? C : D;",
        "type A = X extends <T extends (Y extends Z ? A : B)>() => K ? C : D;",
        "x = a as K[] < b;",
        'x = a as K["p"] < b;',
        "x = a as [K] < b;",
        "x = a as {\n    a: K;\n} < b;",
        'x = a as "k" < b;',
        "x = (a as K | L) < b;",
        "x = (a as keyof K) < b;",
      ],
    );
    check(["typescript", "jsx"], ["class A extends (<a />)<T> {}"]);
    check(
      [["pipelineOperator", { proposal: "fsharp" }]],
      ["x = async () => a |> await + 1;", "x = async () => a |> (await);"],
    );
  });

  it("parenthesizes `let` before `[` where that would begin a declaration", function () {
    const ast = babelParser.parse("(let)[a] = 1;", { sourceType: "script" });
    const { code } = recast.prettyPrint(forgetParens(ast));
    assert.strictEqual(code, "(let)[a] = 1;");
  });

  it("sees the parentheses that the source keeps in a `for` head", function () {
    const ast = recast.parse("for ((a); ; );", { parser: parsers.babel });
    ast.program.body[0].init = b.logicalExpression(
      "||",
      b.binaryExpression("in", b.identifier("p"), b.identifier("q")),
      b.identifier("s"),
    );
    assert.strictEqual(recast.print(ast).code, "for ((p in q || s); ; );");
  });

  it("needs no parentheses in `let?.[a]`", function () {
    const member: any = b.memberExpression(
      b.identifier("let"),
      b.identifier("a"),
      true,
    );
    member.optional = true;
    assert.strictEqual(
      recast.print(b.expressionStatement(member)).code,
      "let?.[a];",
    );
  });

  it("keeps two expressions in one argument", function () {
    for (const position of ["f?.(HOLE);", "import(HOLE);", "f(HOLE);"]) {
      const ast = recast.parse(`x = (a, b);\n${position}`, {
        parser: {
          parse: (source: string) =>
            babelParser.parse(source, {
              sourceType: "module",
              tokens: true,
              createImportExpressions: true,
            }),
        },
      });
      const node = ast.program.body.shift().expression.right;
      delete node.extra;
      replaceHole(ast, node);
      assert.strictEqual(
        recast.print(ast).code,
        position.replace("HOLE", "(a, b)"),
      );
    }
  });

  it("adds no parentheses next to ones that are kept", function () {
    const parser = {
      parse: (source: string) =>
        babelParser.parse(source, {
          sourceType: "module",
          tokens: true,
          plugins: ["typescript", "decorators", "functionBind"],
        }),
    };
    for (const source of [
      "(this.x?.y)!.z = 1;",
      "(a?.b)!();",
      "((await f())?.data)!.items;",
      "total + (x as number * 2);",
      "a[0] + (b as any as number / 2);",
      "(-f<T>) + a;",
      "(q * a<T>) + a;",
      "if (x as Foo<A> < y) {}",
      "x as this < y;",
      "x as typeof q<A> <= y;",
      "(x as typeof q) < y;",
      "@(a?.b)()\nclass A {}",
      "@(x || y)()\nclass A {}",
      "::(q()).b;",
      "a::(f(x)).b;",
      "type T = A | B | C;",
      "type T = (infer U extends K) | X;",
    ]) {
      const { code } = recast.prettyPrint(recast.parse(source, { parser }));
      assert.strictEqual(code, source);
    }
  });

  it("parenthesizes a decorated class at the start of a statement", function () {
    const parse = (source: string) =>
      babelParser.parse(source, {
        sourceType: "module",
        plugins: ["decorators"],
      });
    for (const source of [
      "(@dec\nclass {}).x;",
      "(@dec\nclass A {});",
      "(@dec\nclass {})();",
      "export default (@dec\nclass {}).x;",
      "x = @dec\nclass {};",
      "x = (@dec\nclass {}).y;",
    ]) {
      const { code } = recast.prettyPrint(parse(source));
      // Where the class comes first anyway, they are not needed.
      const expected = source.replace(/^x = \((.*)\)/s, "x = $1");
      assert.strictEqual(code, expected);
      assert.strictEqual(serialize(parse(code)), serialize(parse(source)));
    }
  });

  it("parenthesizes what is not decorator syntax", function () {
    const parse = (source: string) =>
      babelParser.parse(source, {
        sourceType: "module",
        tokens: true,
        plugins: ["decorators"],
      });
    const optional = (node: any) => Object.assign(node, { optional: true });
    const member = (object: any) =>
      b.memberExpression(object, b.identifier("p"));
    const call = (callee: any) => b.callExpression(callee, []);
    const check = (
      operand: string,
      build: (node: any) => any,
      expected: string,
    ) => {
      const ast = recast.parse(`x = ${operand};\n@HOLE class C {}`, {
        parser: { parse },
      });
      const node = ast.program.body.shift().expression.right;
      ast.program.body[0].decorators[0].expression = build(node);
      for (const { code } of [recast.print(ast), recast.prettyPrint(ast)]) {
        assert.strictEqual(
          code.replace(/\s+/g, " "),
          `@${expected} class C {}`,
        );
        parse(code);
      }
    };

    // Links of a chain can be marked as optional in nodes of the usual types.
    check("a", (a) => optional(member(a)), "(a?.p)");
    check("a", (a) => optional(call(a)), "(a?.())");
    check("a", (a) => call(optional(member(a))), "(a?.p())");
    check("a", (a) => member(optional(member(a))), "(a?.p.p)");
    check("(a.b)", (ab) => optional(call(ab)), "((a.b)?.())");

    // Parentheses that Babel has seen are printed again.
    check("(a.b)", member, "((a.b).p)");
    check("(a.b)", (ab) => call(member(ab)), "((a.b).p())");
    check("(a.b)", call, "(a.b)()");
    check("a.b", member, "a.b.p");

    // The decorators of a class are printed before its parentheses.
    check("@a class {}", (node) => node, "(@a class {})");
    check("(@a class {})", (node) => node, "(@a class {})");
    check("@a class {}", call, "(@a class {}())");
    check("(@a class {})", call, "(@a class {}())");
    check("(class {})", call, "(class {})()");
  });

  it("adds a type to a union without parentheses", function () {
    const check = (old: string, expected: string, add: (type: any) => any) => {
      const ast = recast.parse(`type T = ${old};`, { parser: parsers.babel });
      const [declaration] = ast.program.body;
      declaration.typeAnnotation = add(declaration.typeAnnotation);
      assert.strictEqual(recast.print(ast).code, `type T = ${expected};`);
      assert.strictEqual(
        recast.prettyPrint(ast).code,
        `type T = ${expected.replace(/^\| /, "")};`,
      );
    };
    const nil = b.tsNullKeyword();
    const last = (type: any) => b.tsUnionType([type, nil]);
    const first = (type: any) => b.tsUnionType([nil, type]);
    check("A | B", "A | B | null", last);
    check("A | B", "null | A | B", first);
    check("| A | B", "| A | B | null", last);
    check("| A | B", "null | A | B", first);
    check("A & B", "A & B & null", (type) => b.tsIntersectionType([type, nil]));
    check("() => A", "(() => A) | null", last);
  });

  it("keeps a moved `new K` from taking what comes after `extends`", function () {
    const ast = recast.parse("new K;\nclass A extends B<T> {}", {
      parser: parsers.babel,
    });
    const [statement, declaration] = ast.program.body;
    declaration.superClass = statement.expression;
    ast.program.body.shift();
    assert.strictEqual(recast.print(ast).code, "class A extends new K()<T> {}");
  });

  it("answers for paths that begin with a name", function () {
    const FastPath = require("../lib/fast-path").default;
    const { program } = parsers.babel.parse("(a, b).c;");
    const { expression } = program.body[0];
    const path = FastPath.from(expression);
    path.stack = ["expression", expression, "object", expression.object];
    delete expression.object.extra;
    assert.strictEqual(path.needsParens(), true);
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
