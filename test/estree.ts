import assert from "assert";
import * as types from "ast-types";
import * as recast from "../main";

const { builders: b, namedTypes: n } = types;

const parsers = {
  acorn: {
    parse: (source: string) =>
      require("../parsers/acorn").parse(source, { ecmaVersion: 2022 }),
  },
  "typescript-eslint": require("@typescript-eslint/parser"),
};

const options = { tabWidth: 2, lineTerminator: "\n" };

const classSyntax = [
  "a;",
  "a = 1;",
  "static a = 1;",
  "static;",
  '"a" = 1;',
  "[a] = 1;",
  "#a = 1;",
  "static #a;",
  "a = () => this.#b;\n  #b;",
  "a = (b, c);",
  "#a() {}",
  "get #a() {}",
  "static async *#a() {}",
  "#a;\n\n  b(c) {\n    return #a in c && !(#a in this.#a);\n  }",
];

const typeScriptClassSyntax = [
  "a: B;",
  "a?: B = 1;",
  "a!: B;",
  "declare a: B;",
  "private static override readonly a: B = 1;",
  "accessor a;",
  "protected static accessor #a: B = 1;",
  "@a\n  b = 1;",
  "@a()\n  accessor b;",
  "a(): void;\n  a(b?: C) {}",
  "constructor();\n  constructor(a?: B) {}",
  "private static a?<B>(c: B, ...d: C[]): c is D;",
  "abstract a: B;",
  "protected abstract override readonly a: B;",
  "abstract accessor a: B;",
  "abstract a(b: C): D;",
  "abstract get a(): B;",
  "abstract set a(b: C);",
];

describe("ESTree class members", function () {
  Object.entries(parsers).forEach(function ([name, parser]) {
    [
      ...classSyntax,
      ...(name === "acorn" ? [] : typeScriptClassSyntax),
    ].forEach(function (member) {
      const keyword = member.includes("abstract ") ? "abstract class" : "class";
      const code = `${keyword} A {\n  ${member}\n}`;

      it(`prints ${member} parsed by ${name}`, function () {
        const ast = recast.parse(code, { parser });
        assert.strictEqual(recast.prettyPrint(ast, options).code, code);
      });

      it(`reprints changed names in ${member} parsed by ${name}`, function () {
        const rename = (ast: any) => {
          types.visit(ast, {
            visitNode(path) {
              const { node } = path;
              if (
                (n.Identifier.check(node) || n.PrivateIdentifier.check(node)) &&
                typeof node.name === "string" &&
                node.name !== "constructor"
              ) {
                node.name += "_";
              }
              this.traverse(path);
            },
          });
          return ast;
        };
        assert.strictEqual(
          recast.print(rename(recast.parse(code, { parser })), options).code,
          recast.prettyPrint(rename(parser.parse(code)), options).code,
        );
      });
    });
  });

  it("keeps the rest of the class when one member changes", function () {
    const code = [
      "class A {",
      "    a   =   1",
      "    // b",
      "    #b   =   2 // c",
      "    m( ) : void",
      "    m( x? ) { return   this.#b }",
      "}",
    ].join("\n");
    const ast = recast.parse(code, { parser: parsers["typescript-eslint"] });
    const [a, , overload] = ast.program.body[0].body.body;
    a.value = b.literal(3);
    overload.value.params.push(b.identifier("y"));
    assert.strictEqual(
      recast.print(ast, options).code,
      code
        .replace("a   =   1", "a   =   3")
        .replace("m( ) : void", "m(y): void;"),
    );
  });

  it("keeps the comments in methods without a body", function () {
    const code = "class A {\n  a(/* b */): void;\n  a /* c */(b: C): void;\n}";
    const parser = {
      parse(source: string) {
        const ast = parsers["typescript-eslint"].parse(source, {
          comment: true,
          loc: true,
          range: true,
          tokens: true,
        });
        // Other parsers leave out empty lists of decorators.
        ast.body[0].body.body.forEach((method: any) => {
          delete method.decorators;
        });
        return ast;
      },
    };
    const ast = recast.parse(code, { parser });
    assert.strictEqual(recast.prettyPrint(ast, options).code, code);
  });

  it("prints nodes made by builders", function () {
    const check = (node: any, code: string) =>
      assert.strictEqual(recast.prettyPrint(node, options).code, code);
    const a = b.identifier("a");
    const type = b.tsTypeAnnotation(b.tsStringKeyword());
    const value = b.tsEmptyBodyFunctionExpression([b.identifier("b")], type);

    check(b.propertyDefinition(a, b.literal(1), false, true), "static a = 1;");
    check(b.propertyDefinition(b.privateIdentifier("a"), null), "#a;");
    check(b.accessorProperty(a, null), "accessor a;");
    check(b.tsAbstractPropertyDefinition(a, type), "abstract a: string;");
    check(
      b.tsAbstractAccessorProperty(a, type),
      "abstract accessor a: string;",
    );
    check(
      b.tsAbstractMethodDefinition("method", a, value),
      "abstract a(b): string;",
    );
    check(b.methodDefinition("method", a, value), "a(b): string;");
  });
});

// typescript-eslint also has the nodes below in deprecated properties, as
// copies that are not enumerable.
describe("Comments in nodes that typescript-eslint has twice", function () {
  const parser = parsers["typescript-eslint"];

  it("are kept in enums", function () {
    const code = "enum A {\n  // b\n  B = 1,\n  /* c */ C = 2\n}";
    const ast = recast.parse(code, { parser });
    assert.strictEqual(recast.prettyPrint(ast, options).code, code);

    const { members } = ast.program.body[0].body;
    members.push(b.tsEnumMember(b.identifier("D")));
    assert.strictEqual(
      recast.print(ast, options).code,
      code.replace("\n}", ",\n  D\n}"),
    );
  });

  it("are kept in mapped types", function () {
    const code = "type A = {\n  [/* b */ B in /* c */ C]: D;\n};";
    const ast = recast.parse(code, { parser });
    assert.strictEqual(recast.prettyPrint(ast, options).code, code);

    ast.program.body[0].typeAnnotation.readonly = true;
    assert.strictEqual(
      recast.print(ast, options).code,
      code.replace("[", "readonly ["),
    );
  });

  it("are kept in import types", function () {
    const code = 'type A = import(/* b */ "b").B<C>;';
    const ast = recast.parse(code, { parser });
    assert.strictEqual(recast.prettyPrint(ast, options).code, code);
  });
});
