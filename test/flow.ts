import assert from "assert";
import { parse } from "../lib/parser";
import { Printer } from "../lib/printer";
import * as types from "ast-types";
import { EOL as eol } from "os";

describe("type syntax", function () {
  const printer = new Printer({
    tabWidth: 2,
    quote: "single",
    flowObjectCommas: false,
  });
  const esprimaParserParseOptions = {
    parser: require("esprima-fb"),
  };
  const flowParserParseOptions = {
    parser: require("flow-parser"),
  };

  const flowParserWithEnums = {
    parse: (source: string) =>
      require("flow-parser").parse(source, { enums: true, tokens: true }),
  };

  function check(source: string, parseOptions?: any) {
    parseOptions = parseOptions || esprimaParserParseOptions;
    const ast1 = parse(source, parseOptions);
    const code = printer.printGenerically(ast1).code;
    const ast2 = parse(code, parseOptions);
    types.astNodesAreEquivalent.assert(ast1, ast2);
    assert.strictEqual(source, code);
  }

  function reprintImport(
    specifiers: string,
    edit: (specifiers: any[]) => void,
    parseOptions: any = flowParserParseOptions,
  ) {
    const ast = parse(
      "import { " + specifiers + " } from 'types';",
      parseOptions,
    );
    edit(ast.program.body[0].specifiers);
    return printer.print(ast).code;
  }

  function addBar(specifiers: any[]) {
    specifiers.push(
      types.builders.importSpecifier(types.builders.identifier("bar")),
    );
  }

  function addValueImport(specifier: string) {
    return reprintImport(specifier, addBar);
  }

  // Reparse printed code and describe each specifier as "kind name".
  function describeSpecifiers(code: string) {
    return parse(code, flowParserParseOptions).program.body[0].specifiers.map(
      function (specifier: any) {
        return (specifier.importKind || "value") + " " + specifier.local.name;
      },
    );
  }

  [
    "type Foo",
    "typeof Foo",
    "Foo",
    "type",
    "type as foo",
    "type A, typeof B",
  ].forEach(function (specifier) {
    it(`preserves ${specifier} when adding a value import`, () => {
      assert.strictEqual(
        addValueImport(specifier),
        "import { " + specifier + ", bar } from 'types';",
      );
    });
  });

  [
    ["trailing /* keep */", "type Foo /* keep */"],
    ["trailing // keep", "type Foo // keep\n"],
    ["/* keep */ after the keyword", "type /* keep */ Foo"],
    ["// keep after the keyword", "type // keep\n Foo"],
  ].forEach(function ([name, specifier]) {
    it(`preserves ${name} on type imports`, () => {
      const code = addValueImport(specifier);
      assert.ok(code.includes("keep"), code);
      assert.deepStrictEqual(describeSpecifiers(code), [
        "type Foo",
        "value bar",
      ]);
    });
  });

  it("preserves type imports with tab indentation", function () {
    assert.deepStrictEqual(describeSpecifiers(addValueImport("type\n\tFoo")), [
      "type Foo",
      "value bar",
    ]);
  });

  it("keeps import kinds with their specifiers when reordering", function () {
    const code = reprintImport("type Foo, bar", function (specifiers) {
      specifiers.reverse();
    });
    assert.strictEqual(code, "import { bar, type Foo } from 'types';");
  });

  it("drops the import kind when changed to a value import", function () {
    const code = reprintImport("type Foo, bar", function (specifiers) {
      specifiers[0].importKind = "value";
    });
    assert.strictEqual(code, "import { Foo, bar } from 'types';");
  });

  it("keeps the import kind when removing an earlier specifier", function () {
    const code = reprintImport("type Foo, type Bar", function (specifiers) {
      specifiers.shift();
    });
    assert.strictEqual(code, "import { type Bar } from 'types';");
  });

  [
    ["TypeScript", "../parsers/typescript"],
    ["Babel Flow", "../parsers/flow"],
  ].forEach(function ([name, parserPath]) {
    it(`preserves valid ${name} import specifier locations`, function () {
      const parseOptions = { parser: require(parserPath) };
      const ast = parse("import { type Foo } from 'types';", parseOptions);
      assert.strictEqual(ast.program.body[0].specifiers[0].loc.start.column, 9);
      assert.strictEqual(
        reprintImport("type Foo", addBar, parseOptions),
        "import { type Foo, bar } from 'types';",
      );
    });
  });

  it("should parse and print type annotations correctly", function () {
    // Import type annotations
    check("import type foo from 'foo';");
    check("import typeof foo from 'foo';");
    check("import type {} from 'foo';");
    check("import typeof {} from 'foo';");
    check("import { type foo } from 'foo';", flowParserParseOptions);

    // Export type annotations
    check("export type { foo };");

    // Scalar type annotations
    check("var a: number;");
    check("var a: number = 5;");

    check("var a: any;");
    check("var a: boolean;");
    check("var a: string;");
    check("var a: 'foo';");
    check("var a: void;");

    // Nullable
    check("var a: ?number;");

    // Unions & Intersections
    check("var a: number | string | boolean = 26;");
    check("var a: number & string & boolean = 26;");

    // Types
    check("var a: A = 5;");
    // TODO!?
    check("var a: typeof A;");

    // Type aliases
    check("type A = B;");
    check("type A = B.C;");
    check("type A = { optionalNumber?: number };");
    check(
      "type A = {" +
        eol +
        "  ...B;" +
        eol +
        "  optionalNumber?: number;" +
        eol +
        "};",
      flowParserParseOptions,
    );
    check("type A = {| optionalNumber?: number |};", flowParserParseOptions);
    check(
      "type A = {|" +
        eol +
        "  ...B;" +
        eol +
        "  optionalNumber?: number;" +
        eol +
        "|};",
      flowParserParseOptions,
    );

    // Opaque types
    check("opaque type A = B;", flowParserParseOptions);
    check("opaque type A = B.C;", flowParserParseOptions);
    check(
      "opaque type A = { optionalNumber?: number };",
      flowParserParseOptions,
    );
    check("opaque type A: X = B;", flowParserParseOptions);
    check("opaque type A: X.Y = B.C;", flowParserParseOptions);
    check(
      "opaque type A: { stringProperty: string } = {" +
        eol +
        "  stringProperty: string;" +
        eol +
        "  optionalNumber?: number;" +
        eol +
        "};",
      flowParserParseOptions,
    );
    check("opaque type A<T>: X<T> = B<T>;", flowParserParseOptions);
    check("opaque type A<T>: X.Y<T> = B.C<T>;", flowParserParseOptions);
    check(
      "opaque type A<T>: { optional?: T } = {" +
        eol +
        "  stringProperty: string;" +
        eol +
        "  optional?: T;" +
        eol +
        "};",
      flowParserParseOptions,
    );

    // Generic
    check("var a: Array<Foo>;");
    check("var a: number[];");
    check("var a: <T>() => T;");

    // Return types
    check("function a(): number {}");
    check("var a: () => X = fn;");

    // Object
    check(
      "var a: {" + eol + "  b: number;" + eol + "  x: { y: A };" + eol + "};",
    );
    check("var b: { [key: string]: number };");
    check("var c: { (): number };");
    check(
      "var d: {" +
        eol +
        "  [key: string]: A;" +
        eol +
        "  [key: number]: B;" +
        eol +
        "  (): C;" +
        eol +
        "  a: D;" +
        eol +
        "};",
    );

    // Casts
    check("(1 + 1: number);");

    // Declare
    check("declare var A: string;");

    check("declare module.exports: number;", flowParserParseOptions);
    check("declare function foo(c: C): void;");
    check("declare function foo(c: C, b: B): void;");
    check("declare function foo(c: (e: Event) => void, b: B): void;");
    check("declare function foo(c: C, d?: Array<D>): void;");
    check("declare class C { x: string }");
    check("declare class A<X> extends B<X[]> { x: X }");
    check(
      "declare class A extends B implements I<string>, J {}",
      flowParserParseOptions,
    );

    check(
      "declare module M {" +
        eol +
        "  declare function foo(c: C): void;" +
        eol +
        "}",
    );

    check("declare opaque type A;", flowParserParseOptions);
    check("declare opaque type A: X;", flowParserParseOptions);
    check("declare opaque type A: X.Y;", flowParserParseOptions);
    check(
      "declare opaque type A: { stringProperty: string };",
      flowParserParseOptions,
    );
    check("declare opaque type A<T>: X<T>;", flowParserParseOptions);
    check("declare opaque type A<T>: X.Y<T>;", flowParserParseOptions);
    check("declare opaque type A<T>: { property: T };", flowParserParseOptions);

    // Classes
    check("class A {" + eol + "  a: number;" + eol + "}");
    const babel = { parser: require("../parsers/babel") };
    check("class A {" + eol + "  +a: number;" + eol + "}", babel);
    check("class A {" + eol + "  +#a: number;" + eol + "}", babel);
    check(
      "class A {" + eol + "  declare static -#a: number;" + eol + "}",
      babel,
    );
    check("class A {" + eol + "  foo(a: number): string {}" + eol + "}");
    check("class A {" + eol + "  static foo(a: number): string {}" + eol + "}");

    // Type parameters
    check("class A<T> {}");
    check("class A<X, Y> {}");
    check("class A<X> extends B<Y> {}");
    check("function a<T>(y: Y<T>): T {}");
    check("class A {" + eol + "  foo<T>(a: number): string {}" + eol + "}");

    // Interfaces
    check("interface A<X> extends B<A>, C { a: number }");
    check("class A extends B implements C<T>, Y {}");

    // Bounded polymorphism
    check("class A<T: number> {}");

    // Inexact object types
    check("type InexactFoo = { foo: number; ... };", flowParserParseOptions);
    check(
      [
        "type MultiLineInexact = {",
        "  reallyLongPropertyNameOyezOyezOyezFiddlyFeeDiDumDeDoo: VeryLongTypeName<With, Generic, Type, Parameters>;",
        "  somewhatShorterButStillNotVeryShortPropertyName: string;",
        "  ...",
        "};",
      ].join(eol),
      flowParserParseOptions,
    );

    // typeArguments
    check("new A<string>();", flowParserParseOptions);
    check("createPlugin<number>();", flowParserParseOptions);

    check("function myFunction([param1]: Params) {}", flowParserParseOptions);
  });

  it("keeps the parentheses of parameters without a name", () => {
    check("declare function f(string): boolean;", flowParserParseOptions);
    check("declare export function f(string): void;", flowParserParseOptions);
    check("type F = { (string): void };", flowParserParseOptions);
    check("type F = (string, ...rest: B) => void;", flowParserParseOptions);
    check("type F = (string, ...B) => void;", flowParserParseOptions);
    check("type F = (A | B) => C;", flowParserParseOptions);
    check("type F = (A & B) => C;", flowParserParseOptions);
    check("type F = (?A) => B;", flowParserParseOptions);
    check("type F = (A => B) => C;", flowParserParseOptions);
    // These don't need any.
    check("type F = string => void;", flowParserParseOptions);
    check("type F = Array<string> => void;", flowParserParseOptions);
    check("type F = string[] => B;", flowParserParseOptions);
  });

  it("reuses parameters without a name when a function type changes", () => {
    [
      ["type F = A   => B;", "type F = A => C;"],
      ["type F = (A   , ...rest: D) => B;", "type F = (A, ...rest: D) => C;"],
      ["type F = (A, D  ,) => B;", "type F = (A, D) => C;"],
      ["type F = (D   => A) => B;", "type F = (D   => A) => C;"],
      ["type F = (A   | D) => B;", "type F = (A   | D) => C;"],
    ].forEach(([source, expected]) => {
      ["../parsers/flow", "flow-parser"].forEach((parser) => {
        const ast = parse(source, { parser: require(parser) });
        const { right } = ast.program.body[0];
        ast.program.body[0].right = types.builders.functionTypeAnnotation(
          right.params,
          types.builders.genericTypeAnnotation(
            types.builders.identifier("C"),
            null,
          ),
          right.rest,
          null,
        );
        assert.strictEqual(new Printer().print(ast).code, expected);
      });
    });
  });

  it("parenthesizes a parameter that is printed with a trailing comma", () => {
    const code = ["type F = (", "  string,", ") => void;"].join(eol);
    assert.strictEqual(
      new Printer({
        tabWidth: 2,
        wrapColumn: 1,
        trailingComma: true,
      }).printGenerically(parse(code, flowParserParseOptions)).code,
      code,
    );
  });

  it("adds parentheses to a parameter that is changed to a union", () => {
    const ast = parse("type F = A => B;", flowParserParseOptions);
    const [param] = ast.program.body[0].right.params;
    param.typeAnnotation = types.builders.unionTypeAnnotation([
      param.typeAnnotation,
      types.builders.stringTypeAnnotation(),
    ]);
    assert.strictEqual(
      new Printer().print(ast).code,
      "type F = (A | string) => B;",
    );
  });

  [
    "function f(): () => void {}",
    "function f(): () => () => void {}",
    "function f(): (cb: () => void) => () => void {}",
    "function f(): (() => void) => () => void {}",
    "function f(m: (cb: () => void) => () => void): void {}",
    "declare function f(): () => void;",
    "declare function f(): (cb: () => void) => () => void;",
    "declare function f(): (() => void) => () => void;",
    "declare function f(m: (cb: () => void) => () => void): void;",
    "declare function f((() => void) => () => void): void;",
    "declare export default (x: A) => B;",
    "type T = A => B => C;",
    "type T = Array<() => void>;",
    "type T = { [k: string]: () => void };",
    "type T = { m(): void };",
    "type T = { m: () => void };",
    "type T = { get a(): A };",
    "type T = { set a(b: A): void };",
    "class A<T: number> {}",
    "class A<T: () => void> {}",
    "declare class C { constructor(): void }",
    "declare class C { f(): D }",
    "declare class C { [number]: string }",
    "declare class C { [key: number]: string }",
    "declare class C { static make(): C }",
    "declare class C { static make: () => C }",
    "declare class C { static instance: C }",
    "declare class C { static (a: A): C }",
    "declare class C { static <T>(a: T): C }",
    "declare class C { proto p: A }",
    "declare class C { proto +p: A }",
    "declare class C { [[slot]]: any }",
    "declare class C { [[slot]]?: any }",
    "declare class C { [[slot]](arg: any): any }",
    "declare class C { static [[slot]]: () => any }",
    "declare class C { static [[slot]](arg: any): any }",
  ].forEach((source) => {
    it(`prints ${source}`, () => {
      check(source, flowParserParseOptions);
    });
  });

  Object.entries({
    babel: require("../parsers/babel"),
    "flow-parser": require("flow-parser"),
  }).forEach(([name, parser]) => {
    [
      "static (a: A): C",
      "static <T>(a: T): C",
      "proto p: A",
      "proto +p: A",
    ].forEach((member) => {
      it(`[${name}] reprints ${member} in a declared class`, () => {
        const source = `declare class C { ${member} }`;
        const ast = parse(source, { parser });
        assert.strictEqual(printer.printGenerically(ast).code, source);

        // A member without its original is printed again in the old class.
        const { callProperties, properties } = ast.program.body[0].body;
        const members = callProperties.length ? callProperties : properties;
        members[0] = { ...members[0], original: null, loc: null };
        assert.strictEqual(new Printer().print(ast).code, source);
      });
    });
  });

  describe("type parameter bounds after `extends`", () => {
    const { genericTypeAnnotation, identifier, typeAnnotation } =
      types.builders;

    Object.entries({
      babel: require("../parsers/babel"),
      "flow-parser": require("flow-parser"),
    }).forEach(([name, parser]) => {
      function edit(source: string, change: (params: any[]) => void) {
        const ast = parse(source, { parser });
        change(ast.program.body[0].typeParameters.params);
        const { code } = new Printer().print(ast);
        parse(code, { parser }); // It must be valid, too.
        return code;
      }

      [
        "class A<T extends B, U: C> {}",
        "class A<T: B, U extends C> {}",
        "class A<+T extends B=C> {}",
        "class A<T extends () => void> {}",
        "class A<T extends /* b */ B> {}",
        "type A = <T extends B>(a: T) => T;",
        "declare function f<T extends B>(a: T): T;",
      ].forEach((source) => {
        it(`[${name}] prints ${source}`, () => {
          const ast = parse(source, { parser });
          assert.strictEqual(printer.printGenerically(ast).code, source);
        });
      });

      it(`[${name}] keeps them when the type parameter is renamed`, () => {
        [
          ["class A<T extends B, U> {}", "class A<New extends B, U> {}"],
          ["class A<+T extends B> {}", "class A<+New extends B> {}"],
          ["class A<T: B, U> {}", "class A<New: B, U> {}"],
        ].forEach(([source, expected]) => {
          const code = edit(source, ([param]) => (param.name = "New"));
          assert.strictEqual(code, expected);
        });
      });

      it(`[${name}] keeps \`extends\` when the bound is replaced`, () => {
        const type = genericTypeAnnotation(identifier("New"), null);
        const replaceBound = (param: any) => {
          const isWrapped = param.bound.type === "TypeAnnotation";
          param.bound = isWrapped ? typeAnnotation(type) : type;
        };
        [
          ["class A<T extends B, U> {}", "class A<T extends New, U> {}"],
          ["class A<T: B, U> {}", "class A<T: New, U> {}"],
        ].forEach(([source, expected]) => {
          const code = edit(source, ([param]) => replaceBound(param));
          assert.strictEqual(code, expected);

          const renamed = edit(source, ([param]) => {
            replaceBound(param);
            param.name = "V";
          });
          assert.strictEqual(renamed, expected.replace("<T", "<V"));
        });
      });
    });

    it("keeps the syntax of a bound moved to another type parameter", () => {
      const parser = require("../parsers/babel");
      [
        [
          "class A<T: B, U extends C> {}",
          "class A<New extends C, U extends C> {}",
        ],
        ["class A<T extends B, U: C> {}", "class A<New: C, U: C> {}"],
      ].forEach(([source, expected]) => {
        const ast = parse(source, { parser });
        const [first, second] = ast.program.body[0].typeParameters.params;
        first.name = "New";
        first.bound = second.bound;
        assert.strictEqual(new Printer().print(ast).code, expected);
      });
    });

    it("prints `extends` for a flagged parameter whose bound had a colon", () => {
      const parser = require("../parsers/babel");
      const ast = parse("class A<T: B, U> {}", { parser });
      const { params } = ast.program.body[0].typeParameters;
      params[0].name = "New";
      params[0].usesExtendsBound = true;
      params[1] = { ...params[0], name: "V", original: null };
      assert.strictEqual(
        new Printer().print(ast).code,
        "class A<New extends B, V extends B> {}",
      );
    });

    it("keeps the comments of a flagged bound that had a colon", () => {
      const parser = require("../parsers/babel");
      const ast = parse("class A<T /* keep */: B> {}", { parser });
      const [param] = ast.program.body[0].typeParameters.params;
      param.name = "New";
      param.usesExtendsBound = true;
      assert.strictEqual(
        new Printer().print(ast).code,
        "class A<New /* keep */extends B> {}",
      );
    });

    it("keeps `extends` when the new bound has a `loc` from another tool", () => {
      const parser = require("../parsers/babel");
      const ast = parse("class A<T extends B, U> {}", { parser });
      const [param] = ast.program.body[0].typeParameters.params;
      param.bound = typeAnnotation(
        genericTypeAnnotation(identifier("New"), null),
      );
      param.bound.loc = {
        start: { line: 1, column: 0 },
        end: { line: 1, column: 5 },
      } as any;
      assert.strictEqual(
        new Printer().print(ast).code,
        "class A<T extends New, U> {}",
      );
    });
  });

  it("can pretty-print [Optional]IndexedAccessType AST nodes", () => {
    check("type A = Obj?.['a'];", flowParserParseOptions);
    check("type B = Array<string>?.[number];", flowParserParseOptions);
    check("type C = Obj?.['bar']['baz'];", flowParserParseOptions);
    check("type D = (Obj?.['bar'])['baz'];", flowParserParseOptions);
    check("type E = Obj?.['bar'][];", flowParserParseOptions);
    check("type F = Obj?.['bar'][boolean][];", flowParserParseOptions);
    check("type G = Obj['bar']?.[boolean][];", flowParserParseOptions);
    check("type H = (Obj?.['bar'])[string][];", flowParserParseOptions);
    check("type I = Obj?.['bar']?.[string][];", flowParserParseOptions);

    function checkEquiv(a: string, b: string) {
      const aAst = parse(a, flowParserParseOptions);
      const bAst = parse(b, flowParserParseOptions);
      types.astNodesAreEquivalent.assert(aAst, bAst);
    }

    // Since FastPath#needsParens does not currently add any parentheses to
    // these expressions, make sure they do not matter for parsing the AST.

    checkEquiv(
      "type F = (Obj?.['bar'])?.[string][];",
      "type F = Obj?.['bar']?.[string][];",
    );

    checkEquiv(
      "type F = (Obj['bar'])?.[string][];",
      "type F = Obj['bar']?.[string][];",
    );
  });

  describe("parentheses", () => {
    function checkUnchanged(type: string) {
      const ast = parse(`type T =   ${type};${eol}a;`, flowParserParseOptions);
      ast.program.body[1].expression = types.builders.identifier("b");
      assert.strictEqual(
        new Printer().print(ast).code,
        `type T =   ${type};${eol}b;`,
      );
    }

    [
      // `&` binds tighter than `|`.
      "number & (empty | mixed)",
      "number | empty & mixed",
      // `[]` binds tighter than `&`, `|` and `?`.
      "(number | string)[]",
      "number | string[]",
      "(number & mixed)[]",
      "number & mixed[]",
      "(?number)[]",
      "?number[]",
      // `?` binds tighter than `&` and `|`.
      "?(A & B)",
      "?(A | B)",
      // So do indexed accesses, on their left.
      "(O & P)['x']",
      "(O | P)['x']",
      "(O & P)?.['x']",
      "(O | P)?.['x']",
      "(?O)['x']",
      "?O['x']",
      "(?O)?.['x']",
      "?O?.['x']",
      // They have brackets on their right.
      "A[B & C]",
      "A[B | C]",
      "A[?B]",
      "A[B[]]",
      "A[B?.[C]]",
      "A?.[B | C]",
      "A?.[?B]",
      "A?.[B?.[C]]",
      "A[() => void]",
      "A?.[() => void]",
      // Parentheses end an optional indexed access.
      "(O?.['x']['y'])['z']",
      "O?.['x']['y']['z']",
      // Everything after the arrow belongs to the return type.
      "(() => number) & O",
      "(() => number) | void",
      "() => number | void",
      "(() => void)['x']",
      "() => void['x']",
      "(() => void)?.['x']",
      "(() => void)[]",
      "() => void[]",
      "?(() => void) | A",
      "?(() => void) & A",
      "?(() => void)[]",
      "?(() => void)['x']",
      "A & (() => void) | B",
      "???(() => void) | B",
      "A & ?(() => void) | B",
      "(A | () => void) & B",
      "(?() => void)[]",
      // Nothing follows these function types.
      "?() => void",
      "A | () => void",
      "A & () => void",
      "A & ?() => void",
    ].forEach((type) => {
      it(`prints ${type}`, () => {
        check(`type T = ${type};`, flowParserParseOptions);
      });

      it(`doesn't change ${type} when something else does`, () => {
        checkUnchanged(type);
      });
    });

    [
      "(?() => void) | A",
      "(?() => void) & A",
      "(A | () => void) | B",
      "(A & ?() => void) | B",
    ].forEach((type) => {
      it(`keeps the parentheses of ${type}`, () => {
        checkUnchanged(type);
      });
    });

    it("counts every position of a function type that's used twice", () => {
      const b = types.builders;
      const fn = b.functionTypeAnnotation(
        [],
        b.voidTypeAnnotation(),
        null,
        null,
      );
      [fn, b.nullableTypeAnnotation(fn)].forEach((type) => {
        const alias = b.typeAlias(
          b.identifier("T"),
          null,
          b.unionTypeAnnotation([type, type]),
        );
        const q = type === fn ? "" : "?";
        assert.strictEqual(
          new Printer().print(alias).code,
          `type T = ${q}(() => void) | ${q}() => void;`,
        );
      });
    });

    it("prints a nullable function type with an unnamed parameter", () => {
      [flowParserParseOptions, { parser: require("../parsers/flow") }].forEach(
        (options) => check("type T = ?(A) => B;", options),
      );
    });

    it("prints a function type returned by an arrow function", () => {
      check("var f = (a): (() => void) => a;", flowParserParseOptions);
      check("var f = (a): ?(() => void) => a;", flowParserParseOptions);
      check("var f = (a): A | (() => void) => a;", flowParserParseOptions);
    });

    it("prints one pair of parentheses around a type cast", () => {
      const b = types.builders;
      [flowParserParseOptions, { parser: require("../parsers/flow") }].forEach(
        (options) => {
          check("foo((a: A), ((b: B): C));", options);

          // Adding an argument reprints the others.
          const call = parse("foo(( a: A ), ((b: B): C));", options);
          call.program.body[0].expression.arguments.push(b.identifier("d"));
          assert.strictEqual(
            new Printer().print(call).code,
            "foo(( a: A ), ((b: B): C), d);",
          );

          const ast = parse(
            ["const x = (a: A);", "const y = (b: B);"].join(eol),
            options,
          );
          const [x, y] = ast.program.body.map(
            (node: any) => node.declarations[0],
          );
          x.init = b.memberExpression(x.init, b.identifier("p"));
          y.init = b.typeCastExpression(
            b.identifier("c"),
            b.typeAnnotation(b.genericTypeAnnotation(b.identifier("C"), null)),
          );
          assert.strictEqual(
            new Printer().print(ast).code,
            ["const x = (a: A).p;", "const y = (c: C);"].join(eol),
          );
        },
      );
    });
  });

  describe("a function type that moves", () => {
    const print = (source: string, edit: (body: any[]) => void) => {
      const ast = parse(source, flowParserParseOptions);
      edit(ast.program.body);
      return new Printer().print(ast).code;
    };

    it("changes between a property and a method", () => {
      const toggle = ([alias]: any[]) => {
        const [property] = alias.right.properties;
        property.method = !property.method;
      };
      const property = "type T = { f: (a: A) => void };";
      const method = "type T = { f(a: A): void };";
      assert.strictEqual(print(property, toggle), method);
      assert.strictEqual(print(method, toggle), property);
    });

    it("changes between a type alias and a declared function", () => {
      assert.strictEqual(
        print(
          ["type T = (a: A) => (B);", "declare function f(c: C): D;"].join(eol),
          ([alias, { id }]) => {
            const type = alias.right;
            alias.right = id.typeAnnotation.typeAnnotation;
            id.typeAnnotation.typeAnnotation = type;
          },
        ),
        ["type T = (c: C) => D;", "declare function f(a: A): B;"].join(eol),
      );
    });

    it("gets parentheses around its parameter after `?`", () => {
      [
        ["A  =>  B", "?(A) => B"],
        ["(A)  =>  B", "?(A)  =>  B"],
        ["?A  =>  B", "?(?A) => B"],
        ["(A | B)[]  =>  C", "?((A | B)[]) => C"],
      ].forEach(([type, expected]) => {
        assert.strictEqual(
          print(`type T = ${type};`, ([alias]) => {
            alias.right = types.builders.nullableTypeAnnotation(alias.right);
          }),
          `type T = ${expected};`,
        );
      });
    });

    it("keeps its source if it still has an arrow", () => {
      assert.strictEqual(
        print("type T = (a:A)=>B; type U = C;", ([t, u]) => {
          u.right = t.right;
        }),
        "type T = (a:A)=>B; type U = (a:A)=>B;",
      );
    });
  });

  it("prints enums", () => {
    const enums = [
      "enum E {\n  A,\n  B,\n}",
      "enum E {\n  A = 1,\n  B = 2,\n}",
      "enum E {\n  A = true,\n  B = false,\n}",
      "enum E of string {\n  A = 'a',\n  ...\n}",
      "enum E of boolean {\n  A = true,\n}",
      "enum E of number {\n  A = 1,\n}",
      "enum E of symbol {\n  A,\n}",
      "enum E {}",
      "enum E {\n  ...\n}",
      "enum E {\n  // comment\n  A,\n}",
      "enum E {\n  // comment\n}",
      "enum E {\n  /* a */\n  // b\n}",
      "enum E of string {\n  // comment\n}",
      "enum E {\n  // comment\n  ...\n}",
      "export enum E {\n  A,\n}",
      "export default enum E {\n  A,\n}",
    ].map((source) => source.split("\n").join(eol));
    enums.forEach((source) => {
      check(source, { parser: require("../parsers/flow") });
      // ast-types can't compare the enums of flow-parser.
      const ast = parse(source, { parser: flowParserWithEnums });
      assert.strictEqual(printer.printGenerically(ast).code, source);
    });
  });

  it("reprints a changed enum", () => {
    const lines = ["enum E {", "  A = 1, // first", "  B   = 2,", "}"];
    const ast = parse(lines.join(eol), { parser: require("../parsers/flow") });
    ast.program.body[0].body.members[0].id.name = "C";
    lines[1] = "  C = 1, // first";
    assert.strictEqual(new Printer().print(ast).code, lines.join(eol));
  });

  it("keeps the comments of an inserted enum member", () => {
    [require("../parsers/flow"), flowParserWithEnums].forEach((parser) => {
      const [target, source] = [
        ["enum E {", "  A,", "}"],
        ["enum F {", "  // comment", "  B,", "}"],
      ].map((lines) => parse(lines.join(eol), { parser }));
      target.program.body[0].body.members.push(
        source.program.body[0].body.members[0],
      );
      assert.strictEqual(
        new Printer().print(target).code,
        ["enum E {", "  A,", "  // comment", "  B,", "}"].join(eol),
      );
    });
  });

  it("prints BigInt literal types", () => {
    check("type A = 1n | -2n;", { parser: flowParserWithEnums });
    check("type A = 1n;", { parser: require("../parsers/flow") });
  });

  it("prints predicates", () => {
    const babelFlow = { parser: require("../parsers/flow") };
    [flowParserParseOptions, babelFlow].forEach((options) => {
      check("declare function f(x: A): boolean %checks(x);", options);
      check(
        "declare export function f(x: A): boolean %checks(!x && g(x));",
        options,
      );
      check(
        `function f(x): boolean %checks {${eol}  return !!x;${eol}}`,
        options,
      );
      check("const f = (x): boolean %checks => !!x;", options);
    });
    [flowParserParseOptions, babelFlow].forEach((options) => {
      check(`function f(x): %checks {${eol}  return !!x;${eol}}`, options);
      check("const f = (x): %checks => !!x;", options);
    });
  });

  it("reprints functions with predicates", () => {
    [flowParserParseOptions, { parser: require("../parsers/flow") }].forEach(
      (options) => {
        const checkChange = (
          source: string,
          change: (declaration: any) => void,
          expected: string,
        ) => {
          const ast = parse(source, options);
          change(ast.program.body[0]);
          assert.strictEqual(new Printer().print(ast).code, expected);
        };
        const parsePredicate = (source: string) =>
          (parse(source, options).program.body[0] as any).predicate;
        const remove = (fun: any) => {
          fun.predicate = null;
        };

        checkChange(
          "function f(x):  boolean  %checks { return !!x; }",
          (fun) => {
            fun.body.body[0].argument.argument.argument.name = "y";
            fun.id.name = "g";
            fun.params = [];
          },
          "function g():  boolean %checks { return !!y; }",
        );
        checkChange(
          "function f(x): boolean %checks { return !!x; }",
          remove,
          "function f(x): boolean { return !!x; }",
        );
        checkChange(
          "function f(x): boolean { return !!x; }",
          (fun) => {
            fun.predicate = parsePredicate(
              "function g(x): boolean %checks { return !!x; }",
            );
          },
          "function f(x): boolean %checks { return !!x; }",
        );

        const addParameter = (fun: any) => {
          fun.params.push({ type: "Identifier", name: "y" });
        };
        checkChange(
          "function f(x): %checks { return !!x; }",
          addParameter,
          "function f(x, y): %checks { return !!x; }",
        );
        checkChange(
          "function f(x)  : /* c: */ %checks { return !!x; }",
          addParameter,
          "function f(x, y): /* c: */ %checks { return !!x; }",
        );
        checkChange(
          "(x): %checks => !!x;",
          (statement) => addParameter(statement.expression),
          "(x, y): %checks => !!x;",
        );

        checkChange(
          "function f(x): ( A ) %checks { return !!x; }",
          remove,
          "function f(x): ( A ) { return !!x; }",
        );
        // Took hours when a match could span several comments.
        const comments = " /* c */".repeat(40);
        checkChange(
          `function f(x): boolean${comments} %checks { return !!x; }`,
          (fun) => {
            fun.id.name = "g";
          },
          `function g(x): boolean${comments} %checks { return !!x; }`,
        );
        const comment = parse(
          `function f(x): boolean // c${eol}  %checks { return !!x; }`,
          options,
        );
        remove(comment.program.body[0]);
        const { code } = new Printer().print(comment);
        assert.strictEqual(
          (parse(code, options).program.body[0] as any).predicate,
          null,
        );

        const declared = "declare function f(x:  A): boolean %checks(x);";
        checkChange(
          declared,
          (fun) => {
            fun.id.name = "g";
          },
          "declare function g(x:  A): boolean %checks(x);",
        );
        checkChange(declared, remove, "declare function f(x:  A): boolean;");
        checkChange(
          declared,
          (fun) => {
            fun.predicate = parsePredicate(
              "declare function g(y: A): boolean %checks(!y);",
            );
          },
          "declare function f(x:  A): boolean %checks(!y);",
        );
        checkChange(
          "declare function f(x:  A): boolean;",
          (fun) => {
            fun.predicate = parsePredicate(declared);
          },
          "declare function f(x:  A): boolean %checks(x);",
        );
      },
    );
  });

  it("prints the `this` parameter of function types", () => {
    check("type F = (this: T) => void;", flowParserParseOptions);
    check(
      "type F = (this: T, a: A, ...rest: B) => void;",
      flowParserParseOptions,
    );
    check("type F = (this: T, A) => void;", flowParserParseOptions);
    check("declare function f(this: T, a: A): void;", flowParserParseOptions);
    check("type F = ?(this: T) => void;", flowParserParseOptions);
    check("type F = (/* c */ this: T, a: A) => void;", flowParserParseOptions);
    check("type F = (/* c */ this: T) => void;", flowParserParseOptions);
    check("type F = (this: /* c */ T) => void;", flowParserParseOptions);
  });

  it("reprints a replaced `this` parameter", () => {
    [flowParserParseOptions, { parser: require("../parsers/flow") }].forEach(
      (options) => {
        const ast = parse(
          "type F = (this:   T, a: A)  =>  B; type G = (this: U) => C;",
          options,
        );
        const [f, g] = ast.program.body;
        f.right.this = g.right.this;
        assert.strictEqual(
          new Printer().print(ast).code,
          "type F = (this: U, a: A)  =>  B; type G = (this: U) => C;",
        );
      },
    );
  });

  it("prints parameters that become the `this` parameter or stop being it", () => {
    [flowParserParseOptions, { parser: require("../parsers/flow") }].forEach(
      (options) => {
        const checkMove = (
          source: string,
          move: (fun: any) => void,
          expected: string,
        ) => {
          const ast = parse(`type F = ${source};`, options);
          move(ast.program.body[0].right);
          assert.strictEqual(
            new Printer().print(ast).code,
            `type F = ${expected};`,
          );
        };
        const toThis = (fun: any) => {
          fun.this = fun.params.shift();
        };
        const fromThis = (fun: any) => {
          fun.params.unshift(fun.this);
          fun.this = null;
        };
        const swap = (fun: any) => {
          [fun.this, fun.params[0]] = [fun.params[0], fun.this];
        };

        checkMove("(T, a: A) => U", toThis, "(this: T, a: A) => U");
        checkMove("(t: T, a: A) => U", toThis, "(this: T, a: A) => U");
        checkMove("((T), a: A) => U", toThis, "(this: T, a: A) => U");
        checkMove("(this: T, a: A) => U", fromThis, "(T, a: A) => U");
        checkMove("(this: T, a: A) => U", swap, "(this: A, T) => U");
        checkMove("(this: T, A) => U", swap, "(this: A, T) => U");
      },
    );
  });

  it("prints the mixins of declared classes", () => {
    check(
      "declare class A extends B mixins C, D<T> {}",
      flowParserParseOptions,
    );
  });

  it("keeps comments in the empty parentheses of a function type", () => {
    const ast = parse("type F = (/* c */) => void;", flowParserParseOptions);
    ast.program.body[0].right.params.push(
      types.builders.functionTypeParam(
        null,
        types.builders.numberTypeAnnotation(),
        false,
      ),
    );
    assert.strictEqual(
      new Printer().print(ast).code,
      "type F = (/* c */ number) => void;",
    );
  });

  [
    "declare export * from 'a';",
    "declare export { a } from 'a';",
    "declare export opaque type A;",
    "declare export opaque type A: string;",
    "declare export var a: string;",
    "declare export const a: string;",
    "declare export class A { m(): void }",
    "declare export interface A { m(): void }",
    "export interface A { m(): void }",
    "declare opaque type A;",
    "declare type A = string;",
    "declare var a: string;",
    "declare var a: string, b: number;",
    "declare let a: string;",
    "declare const a: string;",
    "type A = string;",
  ].forEach((source) => {
    it(`prints ${source}`, () => {
      const ast = parse(source, flowParserParseOptions);
      assert.strictEqual(printer.printGenerically(ast).code, source);
    });
  });

  // Babel fails on a `;` between the declarations of a module.
  it("prints an exported class and interface of a declared module", () => {
    const source = [
      "declare module 'm' {",
      "  declare export class A {}",
      "  declare export interface B {}",
      "}",
    ].join(eol);
    check(source, { parser: require("../parsers/flow") });
  });

  describe("type arguments in fields used by newer parsers", () => {
    const { typeParameterInstantiation, stringTypeAnnotation } = types.builders;

    // Moves `Foo<T>` arguments to the fields that newer parsers put them in.
    function renameTypeArguments(node: any) {
      if (!node || typeof node !== "object") return;
      for (const [from, to] of [
        ["typeParameters", "typeArguments"],
        ["superTypeParameters", "superTypeArguments"],
      ]) {
        if (node[from]?.type === "TypeParameterInstantiation") {
          node[to] = node[from];
          delete node[from];
        }
      }
      for (const key of Object.keys(node)) {
        if (key !== "loc" && key !== "original") renameTypeArguments(node[key]);
      }
    }

    [
      "type A = X<T>;",
      "type A = X.Y<T<U>>;",
      "opaque type A<T>: X<T> = B<T>;",
      "interface A extends B<T> {}",
      "declare class A extends B<T> {}",
      "class A extends B<T> implements C<T> {}",
    ].forEach((source) => {
      it(`prints ${source}`, () => {
        const ast = parse(source, flowParserParseOptions);
        renameTypeArguments(ast.program);
        assert.strictEqual(printer.printGenerically(ast).code, source);
      });
    });

    it("prints type arguments of typeof types", () => {
      const ast = parse("type A = typeof x;", flowParserParseOptions);
      ast.program.body[0].right.typeArguments = typeParameterInstantiation([
        stringTypeAnnotation(),
      ]);
      assert.strictEqual(
        printer.printGenerically(ast).code,
        "type A = typeof x<string>;",
      );
    });

    it("prints type arguments of JSX elements", () => {
      const ast = parse("<Foo a />;", flowParserParseOptions);
      ast.program.body[0].expression.openingElement.typeArguments =
        typeParameterInstantiation([stringTypeAnnotation()]);
      assert.strictEqual(
        printer.printGenerically(ast).code,
        "<Foo<string> a />;",
      );
    });
  });
});
