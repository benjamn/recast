import assert from "assert";
import { execFileSync } from "child_process";
import * as types from "ast-types";
import fs from "fs";
import path from "path";
import * as recast from "../main";

const versions = {
  "Babel 7": require("@babel/parser"),
  "Babel 8": require("babel-parser-8"),
};

function getParser(babel: any) {
  return {
    parse: (source: string) =>
      babel.parse(source, {
        sourceType: "module",
        plugins: [
          "typescript",
          "sourcePhaseImports",
          "deferredImportEvaluation",
        ],
        tokens: true,
      }),
  };
}

const { namedTypes: n } = types;

describe("Babel 8", function () {
  const parser8 = getParser(versions["Babel 8"]);

  // Babel 8 renamed many of these nodes and their fields.
  Object.entries(versions).forEach(function ([version, babel]) {
    describe(`TypeScript syntax parsed by ${version}`, function () {
      const parser = getParser(babel);

      [
        "type A = <T>(a: T, ...b: B[]) => a is string;",
        "type A = abstract new (a: B) => C;",
        "type A = {\n  readonly [K in keyof B as C<K>]?: B[K];\n};",
        "type A = {\n  -readonly [K in B]-?: C;\n};",
        "type A = `a${B}c${D<E>}`;",
        'type A = import("a", {\n  with: {\n    b: "c"\n  }\n}).D.E<F>;',
        "type A = B.C<D<E>>;",
        "type A = typeof b.c<D>;",
        "type A = (() => B) extends C ? D : E;",
        "type A = (B | C)[];",
        "let a = b<C>;",
        "let a = b<C>`d`;",
        "b<C>(d), new B<C>(d), b?.<C>(d);",
        "enum A {\n  B = 1,\n  C\n}",
        "declare const enum A {}",
        "class A<B> extends C<B> implements D<B>, E.F {}",
        [
          "interface A<B> extends C<B>, D.E {",
          "  <T>(a: T): B;",
          "  new<T>(a: T): B;",
          "  f?<T>(a: T): B;",
          "  get g(): B;",
          "  h();",
          "}",
        ].join("\n"),
        "function f(this: A): typeof this.b {}",
        "declare global {\n  let a;\n}",
        "namespace A.B.C {\n  let a;\n}",
      ].forEach(function (code) {
        const print = (ast: any) =>
          recast.prettyPrint(ast, { tabWidth: 2, lineTerminator: "\n" }).code;

        it(`prints ${code}`, function () {
          assert.strictEqual(print(parser.parse(code)), code);
        });

        it(`reprints changed names in ${code}`, function () {
          const rename = (ast: any) =>
            types.visit(ast, {
              visitIdentifier(path) {
                // These are strings in Babel 7.
                if (!n.TSTypeParameter.check(path.parent.node)) {
                  path.node.name += "_";
                }
                this.traverse(path);
              },
            });

          assert.strictEqual(
            recast.print(rename(recast.parse(code, { parser })), {
              lineTerminator: "\n",
            }).code,
            print(rename(parser.parse(code))),
          );
        });
      });
    });
  });

  it("prints nodes made by builders", function () {
    const b = types.builders;
    const id = b.identifier;
    const ref = (name: string) => b.tsTypeReference(id(name));
    const args = b.tsTypeParameterInstantiation([ref("B")]);
    const quasi = (raw: string, tail: boolean) =>
      b.templateElement({ raw, cooked: raw }, tail);

    const check = (node: any, code: string) =>
      assert.strictEqual(
        recast.prettyPrint(node, { tabWidth: 2, lineTerminator: "\n" }).code,
        code,
      );

    check(b.tsClassImplements(id("A"), args), "A<B>");
    check(b.tsInterfaceHeritage(id("A"), args), "A<B>");
    check(b.tsEnumBody([b.tsEnumMember(id("A"))]), "{\n  A\n}");
    check(
      b.tsTemplateLiteralType([quasi("a", false), quasi("", true)], [ref("B")]),
      "`a${B}`",
    );
    check(
      b.tsFunctionType.from({
        params: [id("a")],
        returnType: b.tsTypeAnnotation(ref("B")),
      }),
      "(a) => B",
    );
    check(
      b.tsMappedType.from({ key: id("K"), constraint: ref("B") }),
      "{\n  [K in B]\n}",
    );
  });

  Object.entries(versions).forEach(function ([version, babel]) {
    it(`prints changed import phases parsed by ${version}`, function () {
      const parser = getParser(babel);

      const check = (code: string, phase: string | null, expected: string) => {
        assert.strictEqual(recast.prettyPrint(parser.parse(code)).code, code);
        const ast = recast.parse(code, { parser });
        const [statement] = ast.program.body;
        (statement.expression || statement).phase = phase;
        assert.strictEqual(recast.print(ast).code, expected);
      };

      check('import source a from "b";', null, 'import a from "b";');
      check('import a from "b";', "source", 'import source a from "b";');
      check('import defer * as a from "b";', null, 'import * as a from "b";');
      check('import.source("a");', "defer", 'import.defer("a");');
      check('import.defer("a", b);', null, 'import("a", b);');
    });
  });

  it("keeps comments in enums", function () {
    const code = [
      "enum A {",
      "  // a",
      "}",
      "enum B {",
      "  // b",
      "  C, // c",
      "}",
    ].join("\n");
    const ast = recast.parse(code, { parser: parser8 });
    ast.program.body.forEach((node: any) => (node.const = true));
    assert.strictEqual(
      recast.print(ast, { lineTerminator: "\n" }).code,
      code.replace(/enum/g, "const enum"),
    );
    ast.program.body.forEach((node: any) => (node.body.original = null));
    assert.strictEqual(
      recast.print(ast, { tabWidth: 2, lineTerminator: "\n" }).code,
      [
        "const enum A {",
        "  // a",
        "}",
        "const enum B {",
        "  // b",
        "  // c",
        "  C",
        "}",
      ].join("\n"),
    );
  });

  // Babel 8 leaves these parentheses out of the .loc of the conditional type.
  Object.entries(versions).forEach(function ([version, babel]) {
    it(`adds no parentheses before < after types parsed by ${version}`, function () {
      [
        "a as `b${C}` < d;",
        "a satisfies `b${C}` << d;",
        "a as (() => `b${C}`) < d;",
        "a as (() => B) < d;",
        "a as (B | C) <= d;",
      ].forEach(function (code) {
        const ast = recast.parse(code, { parser: getParser(babel) });
        assert.strictEqual(recast.prettyPrint(ast).code, code);
      });
    });
  });

  it("keeps the parentheses at the start of conditional types", function () {
    [
      "(() => A) extends B ? C : D",
      "((A)) extends B ? C : D",
      "((A) extends B ? C : D) extends E ? F : G",
      "( /* ( */ A /* ) */ ) extends B ? C : D",
      "( // (\n\tA\n) extends B ? C : D",
      "(\n  // (\n  A\n) extends B ? C : D",
      "(\n\n\t/*\n ( */ (A) /* ) */\n) extends B ? C : D",
      '(\n// "(\n"a(") extends B ? C : D',
      "((\n// (\nA) extends B ? C : D\n) extends E ? F : G",
    ].forEach(function (type) {
      const code = `type T = ${type};`;
      const ast = recast.parse(code, { parser: parser8 });
      ast.program.body[0].id.name = "U";
      assert.strictEqual(
        recast.print(ast, { lineTerminator: "\n" }).code,
        `type U = ${type};`,
      );
      ast.program.body[0].declare = true;
      assert.strictEqual(
        recast.print(ast, { lineTerminator: "\n" }).code,
        `declare type U = ${type};`,
      );
    });
  });

  it("finds those parentheses with the line endings of Windows", function () {
    // The default line terminator is read when recast is loaded.
    const script = `
      Object.defineProperty(require("os"), "EOL", { value: "\\r\\n" });
      const recast = require(${JSON.stringify(require.resolve("../main"))});
      const { parse } = require(${JSON.stringify(require.resolve("babel-parser-8"))});
      const parser = {
        parse: (code) => parse(code, { plugins: ["typescript"], tokens: true }),
      };
      const results = ["\\n", "\\r\\n", "\\u2028", "// \\\\\\u2029"].map((space) => {
        const code = "type T = (" + space + "A) extends B ? C : D;";
        const ast = recast.parse(code, { parser });
        const type = ast.program.body[0].typeAnnotation.original;
        return type.loc.start.line + ":" + type.loc.start.column;
      });
      console.log(results.join());
    `;
    const output = execFileSync(process.execPath, ["-e", script]);
    assert.strictEqual(output.toString().trim(), "1:9,1:9,1:9,1:9");
  });

  describe("prints @babel/parser TypeScript test fixtures like Babel 7", function () {
    require("glob")
      .sync("data/babel-parser/test/fixtures/typescript/**/input.{js,ts}", {
        cwd: __dirname,
      })
      .forEach(function (file: string) {
        const source = fs.readFileSync(path.join(__dirname, file), "utf8");
        try {
          Object.values(versions).forEach((babel) =>
            getParser(babel).parse(source),
          );
        } catch {
          // Invalid syntax, or a fixture that needs other plugins.
          return;
        }

        it(file, function () {
          const [ast7, ast8] = Object.values(versions).map((babel) =>
            recast.parse(source, { parser: getParser(babel) }),
          );
          assert.strictEqual(recast.print(ast8).code, recast.print(ast7).code);
          assert.strictEqual(
            recast.prettyPrint(ast8).code,
            recast.prettyPrint(ast7).code,
          );
        });
      });
  });
});
