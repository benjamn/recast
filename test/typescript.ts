import assert from "assert";
import * as types from "ast-types";
import fs from "fs";
import { EOL as eol } from "os";
import path from "path";
import * as recast from "../main";
import * as parser from "../parsers/typescript";

describe("TypeScript", function () {
  it("keeps the tabs in the parameter of a reprinted index signature", function () {
    const lines = [
      "interface A {",
      "\t[key: {",
      "\t\ta: string",
      "\t}]: number",
      "}",
    ];
    const ast = recast.parse(lines.join(eol), { parser });
    ast.program.body[0].body.body[0].readonly = true;

    lines[1] = "\treadonly [key: {";
    assert.strictEqual(recast.print(ast).code, lines.join(eol));
  });

  it("basic printing", function () {
    function check(lines: any) {
      const code = lines.join(eol);
      const ast = recast.parse(code, { parser });
      const output = recast.prettyPrint(ast, { tabWidth: 2 }).code;
      assert.strictEqual(code, output);
    }

    check([
      'let color: string = "blue";',
      "let isDone: boolean = false;",
      "let decimal: number = 6;",
      "let hex: number = 0xf00d;",
      "let binary: number = 0b1010;",
      "let octal: number = 0o744;",
      "let list: number[] = [1, 2, 3];",
      "let list2: Array<number> = list;",
      "let matrix: number[][];",
      "let x: [string, number];",
      "let f: <E>(e: E) => void;",
      'let sn: string | null = "isNull";',
    ]);

    check([
      "type A = number;",
      "type B = string;",
      "type C = never;",
      "type D = any;",
      "type E = [string, number];",
      "type F = void;",
      "type G = undefined;",
      "type H = bigint;",
      "type I = intrinsic;",
      "",
      "type J = {",
      "  a: string;",
      "  b?: number;",
      "};",
    ]);

    check(["type c = T & U & V;"]);

    check(["let list: Array<number> = [1, 2, 3];"]);

    check(["let n = a!.c();"]);
    check(["a!.c();"]);

    check(['type A = "cat" | "dog" | "bird";']);

    check([
      "type A<T, U> = {",
      '  u: "cat";',
      "  x: number;",
      "  y: T;",
      "  z: U;",
      "};",
    ]);

    check([
      "type F = <T, U>(",
      "  a: string,",
      "  b: {",
      "    y: T;",
      "    z: U;",
      "  }",
      ") => void;",
    ]);

    check([
      "type Readonly<T> = {",
      "  readonly [P in keyof T]: T[P];",
      "};",
      "",
      "type Pick<T, K extends keyof T> = {",
      "  [P in K]: T[P];",
      "};",
      "",
      "type Getters<T> = {",
      "  readonly [K in keyof T as `get${Capitalize<K>}`]?: () => T[K];",
      "};",
    ]);

    check([
      "let strLength1: string = (<string> someValue).length;",
      "let strLength2: string = <string> someValue;",
      "let square = <Square> {};",
      "let strLength3: number = (someValue as string).length;",
      "let strLength4: number = someValue as string;",
    ]);

    check([
      "(<string> someValue).length;",
      "<string> someValue;",
      "<Square> {};",
      "(someValue as string).length;",
      "someValue as string;",
    ]);

    // TSSatisfiesExpression
    check([
      // Adapted from https://dev.to/ayc0/typescript-49-satisfies-operator-1e4i
      "const myColor = {",
      '  value: "red"',
      "} satisfies Color;",
      "",
      "const myIncorrectColor = {",
      "  value: 100",
      "} satisfies Color;",
      "",
      "const invalidPalette = {",
      "  red: [255, 0, 0],",
      '  green: "#00ff00",',
      "  blue: [1, 2, 3]",
      "} satisfies Record<string, string | RGB> as const;",
    ]);

    check(["let counter = <Counter> function(start: number) {};"]);
    check(["<Counter> function(start: number) {};"]);

    check(["if ((<F> p).s) {", "  (<F> p).s();", "}"]);

    check([
      "function i(p): p is F {}",
      "function i(p): p is string | number {}",
    ]);

    check(["function f<T, U>(a: T, b: U): void {", "  let c: number;", "}"]);

    check([
      "function pluck<T, K extends keyof T>(o: T, names: K[]): T[K][] {",
      "  console.log(o);",
      "}",
    ]);

    check([
      "let myAdd: <T, U>(x: T, y?: number) => U = function(x: number, y?: number): number {};",
      "function bb(f: string, ...r: string[]): void {}",
      "function f(this: void) {}",
      "function l<T extends L>(arg: T): T {}",
      "function l<T extends A.B.C>(arg: T): T {}",
      "function l<T extends keyof U>(obj: T) {}",
      "",
      "function create<T>(",
      "  c: {",
      "    new<U>(a: U): T;",
      "  }",
      "): void {}",
    ]);

    check(["const a = b as U as V;"]);
    check(["b as U as V;"]);

    check(["const highlight = (n => false) as (a: number) => boolean;"]);
    check(["(n => false) as (a: number) => boolean;"]);

    check([
      "const highlight = (function(n) {",
      "  return false;",
      "}) as (a: number) => boolean;",
    ]);
    check([
      "(function(n) {",
      "  return false;",
      "}) as (a: number) => boolean;",
    ]);

    check([
      "enum Color {",
      "  Red,",
      "  Green,",
      "  Blue",
      "}",
      "",
      "enum Color {",
      "  Red = 1,",
      "  Green = 2,",
      "  Blue = 3",
      "}",
      "",
      "enum Color {",
      "  Red = 1,",
      "  Green",
      "}",
      "",
      "enum Color {",
      '  Red = "RED",',
      '  Green = "GREEN",',
      '  Blue = "BLUE"',
      "}",
      "",
      "enum Color {",
      "  Red = init(),",
      '  Green = "GREEN"',
      "}",
      "",
      "enum E {",
      "  A = 1,",
      "  B,",
      "  C",
      "}",
      "",
      "enum F {",
      "  A = 1 << 1,",
      "  B = C | D.G,",
      '  E = "1".length',
      "}",
      "",
      "const enum G {",
      "  A = 1",
      "}",
      "",
      "declare enum H {",
      "  A = 1",
      "}",
    ]);

    check([
      "class C<T> extends B {",
      "  f(a: T) {",
      "    c(a as D);",
      "  }",
      "}",
    ]);

    check([
      "interface LabelledContainer<T> {",
      "  label: string;",
      "  content: T;",
      "  option?: boolean;",
      "  readonly x: number;",
      "  [index: number]: string;",
      "  [propName: string]: any;",
      "  readonly [index: number]: string;",
      "  (source: string, subString: string): boolean;",
      "  (start: number): string;",
      "  reset(): void;",
      "  a(c: (this: void, e: E) => void): void;",
      "}",
    ]);

    check([
      "interface Square<T, U> extends Shape<T, U>, Visible<T, U> {",
      "  sideLength: number;",
      "}",
    ]);

    check([
      "interface LabelledContainer<T> {",
      "  get label(): string;",
      "  set label(a: string);",
      "}",
    ]);

    check([
      "class Button extends Control<T, U> implements SelectableControl<T, U>, ClickableControl<U> {",
      "  select() {}",
      "}",
    ]);

    check([
      "class Animal {",
      '  static className: string = "Animal";',
      "",
      "  constructor(theName: string) {",
      "    this.name = theName;",
      "  }",
      "",
      "  private name: string;",
      "  public fur: boolean;",
      "  protected sound: string;",
      "  private getName() {}",
      "  public talk() {}",
      "  protected getSound() {}",
      "  static createAnimal() {}",
      "}",
    ]);

    check([
      "class Dog extends Animal {",
      "  protected override getSound() {",
      '    return "bark";',
      "  }",
      "}",
    ]);

    check(["export interface S {", "  i(s: string): boolean;", "}"]);

    check([
      "namespace Validation {",
      "  export interface S {",
      "    i(j: string): boolean;",
      "  }",
      "}",
    ]);

    check(["export interface S {", "  i(j: string): boolean;", "}"]);

    check(["declare namespace D3 {", "  export const f: number;", "}"]);

    check(["declare function foo<K, V>(arg: T = getDefault()): R;"]);

    check([
      "class Animal {",
      "  public static async *[name]<T>(arg: U): V;",
      "}",
    ]);

    check(["function myFunction(", "  {", "    param1", "  }: Params", ") {}"]);

    check([
      'const unqualified: import("package") = 1;',
      'const qualified: import("package").ns = 2;',
      'const veryQualified: import("package").ns.foo.bar = 3;',
      'const qualifiedWithParams: import("package").ns.foo<T, U> = 4;',
      'const justParameterized: import("package")<T> = 5;',
    ]);

    check(["const a = function<T>(a: T): void {};"]);

    check(["new A<number>();"]);

    check(["createPlugin<number>();"]);

    check(["type Class<T> = new (...args: any) => T;"]);

    check(["type T1 = [...Array<any>];", "type T2 = [...any[]];"]);
    check([
      "const a = styled.h1<{",
      "  $upsideDown?: boolean;",
      "}>`",
      '  ${props => props.$upsideDown && "transform: rotate(180deg);"}',
      "  text-align: center;",
      "`;",
    ]);

    check([
      "type Color = [r: number, g: number, b: number, a?: number];",
      "type Red = Color.r;",
      "type Green = Color.g;",
      "type Blue = Color.b;",
      "type Alpha = Color.a;",
    ]);

    check([
      "type alias = boolean;",
      "const value = 0;",
      "export { type alias, value };",
    ]);
  });

  describe("modifiers of class members", function () {
    [
      "protected static override readonly size = 5;",
      "abstract override size: number;",
      "readonly #size?: number;",
      "static #size!: number;",
      "abstract override getSize(): number;",
      "static readonly [name: string]: number;",
      "private static accessor size = 5;",
      "protected override accessor size!: number;",
      "abstract accessor size: number;",
      "accessor #size: number = 0;",
    ].forEach((member) => {
      it(`prints ${member}`, function () {
        const code = ["abstract class A extends B {", `  ${member}`, "}"].join(
          eol,
        );
        const ast = recast.parse(code, { parser });
        assert.strictEqual(recast.prettyPrint(ast, { tabWidth: 2 }).code, code);
      });
    });
  });

  it("reprints a changed accessor field", function () {
    const code = [
      "class Counter {",
      "  @observable   accessor count: number = 0;",
      "  accessor    label = 'none';",
      "}",
    ].join(eol);
    const ast = recast.parse(code, { parser });
    ast.program.body[0].body.body[0].value = types.builders.numericLiteral(1);
    assert.strictEqual(
      recast.print(ast).code,
      [
        "class Counter {",
        "  @observable   accessor count: number = 1;",
        "  accessor    label = 'none';",
        "}",
      ].join(eol),
    );
  });

  it("keeps the semicolon after a changed index signature of a class", function () {
    const code = "class A { static [name: string]: number; size = 5; }";
    const ast = recast.parse(code, { parser });
    ast.program.body[0].body.body[0].static = false;
    assert.strictEqual(
      recast.print(ast).code,
      "class A { [name: string]: number; size = 5; }",
    );
  });

  it("prints a semicolon after declarations without a body", function () {
    [
      "function f(a: string): void;",
      "declare function f(): string;",
      "export function f(): string;",
      'declare module "x";',
      "export = f;",
    ].forEach((statement) => {
      const code = [statement, "(function() {})();"].join(eol);
      const ast = recast.parse(code, { parser });
      assert.strictEqual(recast.prettyPrint(ast).code, code);
    });
  });

  it("keeps the semicolon of a changed overload", function () {
    const ast = recast.parse(
      "declare module 'x' { function f(a: string): void; const c: 1; }",
      { parser },
    );
    ast.program.body[0].body.body[0].params.push(
      recast.types.builders.identifier("b"),
    );
    assert.strictEqual(
      recast.print(ast).code,
      "declare module 'x' { function f(a: string, b): void; const c: 1; }",
    );
  });

  it("InterfaceBody: duplicate semicolon", function () {
    const code = [
      "interface Hello {",
      "  'hello': any;",
      "  'hello': string;",
      "}",
    ].join(eol);

    const ast = recast.parse(code, { parser });

    ast.program.body[0].body.body.pop();

    assert.strictEqual(
      recast.print(ast).code,
      ["interface Hello {", "  'hello': any;", "}"].join(eol),
    );
  });

  it("InterfaceBody: duplicate semicolon: a lot of properties", function () {
    const code = [
      "interface LabelledContainer<T> {",
      "  label: string;",
      "  content: T;",
      "  option?: boolean;",
      "  readonly x: number;",
      "  [index: number]: string;",
      "  [propName: string]: any;",
      "  readonly [index: number]: string;",
      "  (source: string, subString: string): boolean;",
      "  (start: number): string;",
      "  reset(): void;",
      "  a(c: (this: void, e: E) => void): void;",
      "}",
    ].join(eol);

    const ast = recast.parse(code, { parser });

    ast.program.body[0].body.body.shift();

    assert.strictEqual(
      recast.print(ast).code,
      [
        "interface LabelledContainer<T> {",
        "  content: T;",
        "  option?: boolean;",
        "  readonly x: number;",
        "  [index: number]: string;",
        "  [propName: string]: any;",
        "  readonly [index: number]: string;",
        "  (source: string, subString: string): boolean;",
        "  (start: number): string;",
        "  reset(): void;",
        "  a(c: (this: void, e: E) => void): void;",
        "}",
      ].join(eol),
    );
  });

  it("keeps the braces of an import type without specifiers", function () {
    const ast = recast.parse(
      ['import type { A } from "a";', 'import { B } from "b";'].join(eol),
      { parser },
    );
    ast.program.body.forEach((node: any) => {
      node.specifiers = [];
    });
    assert.strictEqual(
      recast.print(ast).code,
      ['import type {} from "a";', 'import "b";'].join(eol),
    );
  });

  it("TSModuleBlock: removed child", function () {
    const code = [
      "namespace Numbers {",
      "  export const four = 4;",
      "  export const five = 5;",
      "}",
    ].join(eol);

    const ast = recast.parse(code, { parser });

    ast.program.body[0].body.body.shift();

    assert.strictEqual(
      recast.print(ast).code,
      ["namespace Numbers {", "  export const five = 5;", "}"].join(eol),
    );
  });

  it("TSModuleDeclaration: dotted names", function () {
    const b = types.builders;

    function check(code: string, edit: (node: any) => void, expected: string) {
      const ast = recast.parse(code, { parser });
      edit(ast.program.body[0]);
      assert.strictEqual(recast.print(ast).code, expected);
      assert.strictEqual(recast.prettyPrint(ast).code, expected);
    }

    check(
      "module A.B {}",
      (node) => {
        node.kind = "namespace";
      },
      "namespace A.B {}",
    );
    check(
      "namespace A.B.C {}",
      (node) => {
        node.declare = true;
      },
      "declare namespace A.B.C {}",
    );
    check(
      "namespace A.C {}",
      (node) => {
        node.body = b.tsModuleDeclaration(b.identifier("B"), node.body);
      },
      "namespace A.B.C {}",
    );
    check(
      "namespace A.B.C {}",
      ({ body: { body } }) => {
        body.body = b.tsModuleDeclaration(b.identifier("D"), body.body);
      },
      "namespace A.B.C.D {}",
    );
    check("namespace A.B.C {}", () => {}, "namespace A.B.C {}");
  });

  it("TSModuleDeclaration: printed on its own", function () {
    const b = types.builders;
    const inner = b.tsModuleDeclaration(b.identifier("B"), b.tsModuleBlock([]));
    const outer = b.tsModuleDeclaration(b.identifier("A"), inner);
    assert.strictEqual(recast.print(inner).code, "namespace B {}");
    assert.strictEqual(recast.print(outer).code, "namespace A.B {}");
  });

  it("TypeLiteral: unwanted comma", function () {
    const code = [
      "type A = {",
      "  x: boolean;",
      "  y: number;",
      "  z: string;",
      "}",
    ].join(eol);

    const ast = recast.parse(code, { parser });

    ast.program.body[0].typeAnnotation.members.pop();

    assert.strictEqual(
      recast.print(ast).code,
      ["type A = {", "  x: boolean;", "  y: number;", "}"].join(eol),
    );
  });

  describe("separators of interface and type literal members", function () {
    const b = recast.types.builders;

    function addMember(members: any[]) {
      members.push(
        b.tsPropertySignature(
          b.identifier("c"),
          b.tsTypeAnnotation(b.tsBooleanKeyword()),
        ),
      );
    }

    function makeOptional(members: any[]) {
      members[0].optional = true;
    }

    function check(
      edit: (members: any[]) => void,
      input: string[],
      expected: string[],
    ) {
      const ast = recast.parse(input.join(eol), { parser });
      const [node] = ast.program.body;
      edit(node.body ? node.body.body : node.typeAnnotation.members);

      const { code } = recast.print(ast);
      assert.strictEqual(code, expected.join(eol));
      recast.parse(code, { parser });
    }

    it("keeps commas when a member is added", function () {
      check(
        addMember,
        ["interface A {", "  a: string,", "  b(): void,", "}"],
        ["interface A {", "  a: string,", "  b(): void,", "  c: boolean,", "}"],
      );
      check(
        addMember,
        ["type A = { a: string, b: number };"],
        ["type A = {", "  a: string,", "  b: number,", "  c: boolean,", "};"],
      );
    });

    it("prints separators in front of trailing comments", function () {
      check(
        addMember,
        ["interface A {", "  a: string; // one", "  b: number // two", "}"],
        [
          "interface A {",
          "  a: string; // one",
          "  b: number; // two",
          "  c: boolean;",
          "}",
        ],
      );
    });

    it("doesn't move separators into comments", function () {
      check(
        addMember,
        ["interface A {", "  a: string // one", "  ;", "}"],
        ["interface A {", "  a: string // one", "  ;", "  c: boolean;", "}"],
      );
      check(
        addMember,
        ["type A = {", "  a: string // one", "  , b(): void", "};"],
        [
          "type A = {",
          "  a: string // one",
          "  ,",
          "  b(): void,",
          "  c: boolean,",
          "};",
        ],
      );
    });

    it("keeps the separator of a changed member", function () {
      check(
        makeOptional,
        ["type A = { a: string; b: number };"],
        ["type A = { a?: string; b: number };"],
      );
      check(
        makeOptional,
        ["type A = { a: string, b: number };"],
        ["type A = { a?: string, b: number };"],
      );
      check(
        makeOptional,
        ["interface A {", "  a: string; // one", "  b: number;", "}"],
        ["interface A {", "  a?: string; // one", "  b: number;", "}"],
      );
    });

    it("prints separators in front of trailing comments in prettyPrint", function () {
      const input = [
        "interface A {",
        "  a: string // one",
        "  b(): void",
        "}",
        "type B = {",
        "  a: string // one",
        "};",
      ];
      const ast = recast.parse(input.join(eol), { parser });

      assert.strictEqual(
        recast.prettyPrint(ast, { tabWidth: 2 }).code,
        [
          "interface A {",
          "  a: string; // one",
          "  b(): void;",
          "}",
          "",
          "type B = {",
          "  a: string; // one",
          "};",
        ].join(eol),
      );
    });

    it("prints one separator after an index signature from a class", function () {
      const signature = "  [key: string]: number";
      const wrap = (members: string[]) =>
        [
          "class A {",
          signature + ";",
          "}",
          "interface B {",
          ...members,
          "}",
          "type C = {",
          ...members,
          "};",
        ].join(eol);

      [
        [";", ";"],
        [",", ","],
        ["", ";"],
      ].forEach(([original, separator]) => {
        const ast = recast.parse(wrap(["  a: string" + original]), { parser });
        const [a, b, c] = ast.program.body;
        b.body.body.push(a.body.body[0]);
        c.typeAnnotation.members.push(a.body.body[0]);

        const { code } = recast.print(ast);
        assert.strictEqual(
          code,
          wrap(["  a: string" + separator, signature + separator]),
        );
        recast.parse(code, { parser });
      });
    });

    it("doesn't add a separator to a changed member without one", function () {
      check(
        makeOptional,
        ["interface A {", "  a: string // one", "  b: number", "}"],
        ["interface A {", "  a?: string // one", "  b: number", "}"],
      );
    });
  });

  it("TSMappedType: keeps the as clause when reprinting", function () {
    const code = 'type A<T> = { [K in keyof T as Exclude<K, "x">]: T[K] };';
    const ast = recast.parse(code, { parser });

    ast.program.body[0].typeAnnotation.optional = true;

    assert.strictEqual(
      recast.print(ast).code,
      [
        "type A<T> = {",
        '  [K in keyof T as Exclude<K, "x">]?: T[K];',
        "};",
      ].join(eol),
    );
  });

  it("parenthesizes types where TypeScript requires it", function () {
    [
      "(A | B)[]",
      "(A & B)[]",
      "(() => A)[]",
      "(new () => A)[]",
      "(keyof A)[]",
      "(A extends B ? C : D)[]",
      "A extends (infer B)[] ? B : C",
      "(A | B)[C]",
      "(keyof A)[B]",
      "[(A | B)?, (() => A)?]",
      "keyof (A | B)",
      "keyof (A & B)",
      "(A | B) & C",
      "(() => A) & B",
      "(() => A) | B",
      "A | (() => B)",
      "(A extends B ? C : D) | E",
      "(() => A) extends B ? C : D",
      "(A extends B ? C : D) extends E ? F : G",
      "A extends (B extends C ? D : E) ? F : G",
      "A extends () => (B extends C ? D : E) ? F : G",
      "A extends new (b: (B extends C ? D : E)) => F ? G : H",
      "A extends ({}: (B extends C ? D : E)) => F ? G : H",
      "A extends new ([b]: (B extends C ? D : E)) => F ? G : H",
      "A extends (...[b]: (B extends C ? D : E)) => F ? G : H",
      "A extends infer B extends (C extends D ? E : F) ? G : H",
      "A extends (infer B extends C) | D ? E : F",
      "A extends (infer B extends C) & D ? E : F",
      "A extends keyof (infer B extends C) | D ? E : F",
      // These mean the same without parentheses.
      "A & B | C[]",
      "keyof A | B",
      "A[B | C]",
      "() => A | B",
      "[a: A[], b?: () => A]",
      "A extends () => B ? () => C : D extends E ? F : G",
      "A extends infer B | C ? D : E",
      "A extends [infer B extends C, D extends E ? F : G] ? H : I",
    ].forEach((type) => {
      const code = `type T = ${type};`;
      const ast = recast.parse(code, { parser });
      // Babel wraps parenthesized types in a node of their own. Types that a
      // codemod builds or moves don't have one.
      types.visit(ast, {
        visitTSParenthesizedType(path) {
          path.replace(path.node.typeAnnotation);
          this.traverse(path);
        },
      });
      assert.strictEqual(recast.print(ast).code, code);
      assert.strictEqual(recast.prettyPrint(ast).code, code);
    });
  });

  it("parenthesizes a type that is moved to where it needs it", function () {
    const b = types.builders;
    const ast = recast.parse(
      ["let a: Array<() => void>;", "let b: () => void;"].join(eol),
      { parser },
    );
    const [first, second] = ast.program.body.map(
      (statement: any) => statement.declarations[0].id.typeAnnotation,
    );
    first.typeAnnotation = b.tsArrayType(
      first.typeAnnotation.typeParameters.params[0],
    );
    second.typeAnnotation = b.tsUnionType([
      second.typeAnnotation,
      b.tsNullKeyword(),
    ]);
    assert.strictEqual(
      recast.print(ast).code,
      ["let a: (() => void)[];", "let b: (() => void) | null;"].join(eol),
    );
  });

  describe("definite assignment assertions of variables", function () {
    const b = recast.types.builders;

    it("prints them", function () {
      const code = "export let a!: string, b: number, c!: T<U>;";
      const ast = recast.parse(code, { parser });
      assert.strictEqual(recast.prettyPrint(ast).code, code);
    });

    function check(
      input: string,
      edit: (declarator: any, declaration: any) => void,
      expected: string,
    ) {
      const ast = recast.parse(input, { parser });
      const [declaration] = ast.program.body;
      edit(declaration.declarations[0], declaration);

      const { code } = recast.print(ast);
      assert.strictEqual(code, expected);
      recast.parse(code, { parser });
    }

    it("keeps them when the variable is renamed", function () {
      check(
        "let a!: number, b  = 1;",
        (declarator) => {
          declarator.id.name = "c";
        },
        "let c!: number, b  = 1;",
      );
    });

    it("adds and removes them", function () {
      check(
        "let a: number;",
        (declarator) => {
          declarator.definite = true;
        },
        "let a!: number;",
      );
      check(
        "let a! /* why? */: number;",
        (declarator) => {
          declarator.definite = false;
        },
        "let a/* why? */: number;",
      );
    });

    it("doesn't mistake a comment for one", function () {
      check(
        "let a/*!*/: number;",
        (declarator) => {
          declarator.definite = true;
        },
        "let a!/*!*/: number;",
      );
      check("let   a /*!*/  : number;", () => {}, "let   a /*!*/  : number;");
    });

    it("doesn't copy them into a new declarator", function () {
      check(
        "let a!: number;",
        (declarator, declaration) => {
          declaration.declarations = [
            b.variableDeclarator(declarator.id, b.numericLiteral(1)),
          ];
        },
        "let a: number = 1;",
      );
    });
  });

  it("TSInstantiationExpression: round trip", function () {
    const code = [
      "const makeHammerBox = makeBox<Hammer>;",
      "const ErrorMap = Map<string, Error>;",
    ].join(eol);

    const ast = recast.parse(code, { parser });

    assert.strictEqual(recast.prettyPrint(ast).code, code);
  });

  it("parenthesizes operands of as, satisfies, ! and <T> assertions", function () {
    const b = types.builders;
    const id = (name: string) => b.identifier(name);
    const type = () => b.tsTypeReference(id("T"));
    const print = (node: any) => recast.prettyPrint(node).code;
    const [x, y] = [id("x"), id("y")];

    const or = () => b.logicalExpression("||", x, y);
    const eq = () => b.binaryExpression("==", x, y);
    const add = () => b.binaryExpression("+", x, y);
    const cond = () => b.conditionalExpression(x, y, x);
    const assign = () => b.assignmentExpression("=", x, y);
    const neg = () => b.unaryExpression("-", x);

    assert.strictEqual(print(b.tsAsExpression(or(), type())), "(x || y) as T");
    assert.strictEqual(print(b.tsAsExpression(eq(), type())), "(x == y) as T");
    assert.strictEqual(
      print(b.tsAsExpression(cond(), type())),
      "(x ? y : x) as T",
    );
    assert.strictEqual(
      print(b.tsAsExpression(assign(), type())),
      "(x = y) as T",
    );
    assert.strictEqual(
      print(b.tsSatisfiesExpression(or(), type())),
      "(x || y) satisfies T",
    );
    // Operators that bind tighter than `as` stay unparenthesized.
    assert.strictEqual(print(b.tsAsExpression(add(), type())), "x + y as T");
    assert.strictEqual(print(b.tsAsExpression(neg(), type())), "-x as T");

    assert.strictEqual(print(b.tsNonNullExpression(or())), "(x || y)!");
    assert.strictEqual(print(b.tsNonNullExpression(add())), "(x + y)!");
    assert.strictEqual(print(b.tsNonNullExpression(neg())), "(-x)!");
    assert.strictEqual(
      print(b.tsNonNullExpression(b.updateExpression("++", x, false))),
      "(x++)!",
    );
    assert.strictEqual(
      print(b.tsNonNullExpression(b.tsAsExpression(x, type()))),
      "(x as T)!",
    );

    assert.strictEqual(print(b.tsTypeAssertion(type(), add())), "<T> (x + y)");
    assert.strictEqual(print(b.tsTypeAssertion(type(), neg())), "<T> -x");

    // The printed code must parse back to the same tree shape.
    const roundTrip = (node: any) => {
      const code = print(node);
      const ast = recast.parse(code, { parser });
      assert.strictEqual(ast.program.body[0].expression.type, node.type, code);
    };

    [
      b.tsAsExpression(or(), type()),
      b.tsAsExpression(eq(), type()),
      b.tsAsExpression(cond(), type()),
      b.tsAsExpression(assign(), type()),
      b.tsSatisfiesExpression(or(), type()),
      b.tsNonNullExpression(or()),
      b.tsNonNullExpression(neg()),
      b.tsNonNullExpression(b.updateExpression("++", x, false)),
      b.tsNonNullExpression(b.tsAsExpression(x, type())),
      b.tsTypeAssertion(type(), add()),
      b.tsTypeAssertion(type(), assign()),
    ].forEach((node) => roundTrip(b.expressionStatement(node).expression));
  });

  it("parenthesizes objects, functions and classes at the start of a statement", function () {
    const b = types.builders;
    const type = () => b.tsTypeReference(b.identifier("T"));
    const obj = () => b.objectExpression([]);
    const fn = () => b.functionExpression(null, [], b.blockStatement([]));
    const cls = () => b.classExpression(null, b.classBody([]));
    const arrow = (body: any) => b.arrowFunctionExpression([], body);

    [
      [b.tsSatisfiesExpression(obj(), type()), "({}) satisfies T"],
      [b.tsAsExpression(fn(), type()), "(function() {}) as T"],
      [b.tsSatisfiesExpression(cls(), type()), "(class {}) satisfies T"],
      [
        b.memberExpression(b.tsNonNullExpression(obj()), b.identifier("a")),
        "({})!.a",
      ],
      [arrow(b.tsSatisfiesExpression(obj(), type())), "() => ({}) satisfies T"],
      [
        arrow(b.tsSatisfiesExpression(b.tsAsExpression(obj(), type()), type())),
        "() => ({}) as T satisfies T",
      ],
      [arrow(b.tsNonNullExpression(obj())), "() => ({})!"],
      // The parentheses around the body or the operand already come first.
      [b.tsNonNullExpression(b.tsAsExpression(obj(), type())), "({} as T)!"],
      [arrow(b.tsAsExpression(obj(), type())), "() => ({} as T)"],
      // A function can start the body of an arrow function.
      [
        arrow(b.tsSatisfiesExpression(fn(), type())),
        "() => function() {} satisfies T",
      ],
    ].forEach(function ([expression, expected]: any) {
      const ast = b.program([b.expressionStatement(expression)]);
      const { code } = recast.prettyPrint(ast);
      assert.strictEqual(code, expected + ";");
      assert.strictEqual(
        recast.parse(code, { parser }).program.body[0].expression.type,
        expression.type,
      );
    });
  });

  it("doesn't add parentheses to unchanged statements that have them", function () {
    [
      "({ a:   1 } satisfies T);",
      "({ a:   1 }) satisfies T;",
      "({ a:   1 }!).a;",
      "({ a:   1 })!.a;",
      "(function () { a  +  b } as T)();",
      "() => ({ a:   1 }) satisfies T;",
      "() => ({ a:   1 } satisfies T);",
    ].forEach(function (code) {
      const ast = recast.parse(code + eol + "foo;", { parser });
      ast.program.body[1].expression = types.builders.identifier("bar");
      assert.strictEqual(recast.print(ast).code, code + eol + "bar;");
    });
  });

  it("keeps the decorators of parameters with a type and a default", function () {
    const parse = () =>
      recast.parse("class A { list(@Query('page') page: number = 1) {} }", {
        parser,
      });
    const getMethod = (ast: any) => ast.program.body[0].body.body[0];

    const added = parse();
    getMethod(added).params.push(types.builders.identifier("limit"));
    assert.strictEqual(
      recast.print(added).code,
      "class A { list(@Query('page') page: number = 1, limit) {} }",
    );

    const removed = parse();
    getMethod(removed).params[0].left.decorators = null;
    assert.strictEqual(
      recast.print(removed).code,
      "class A { list(page: number = 1) {} }",
    );

    const replaced = parse();
    getMethod(replaced).params[0] = types.builders.identifier("page");
    assert.strictEqual(
      recast.print(replaced).code,
      "class A { list(page) {} }",
    );
  });

  it("reprints a replaced operand of an as expression with parentheses", function () {
    const ast = recast.parse("const v = foo as unknown;", { parser });
    const asExpr = ast.program.body[0].declarations[0].init;
    asExpr.expression = types.builders.logicalExpression(
      "||",
      types.builders.identifier("foo"),
      types.builders.identifier("bar"),
    );
    assert.strictEqual(
      recast.print(ast).code,
      "const v = (foo || bar) as unknown;",
    );
  });

  it("keeps the parentheses of an object returned with as", function () {
    [
      "() => ({ a:   1 }) as T;",
      "() => ({ a:   1 }) as const;",
      "() => ({ a:   1 } as T);",
      "async (b) => ({ a:   b }) as T;",
    ].forEach(function (code) {
      const ast = recast.parse(code + eol + "foo;", { parser });
      ast.program.body[1].expression = types.builders.identifier("bar");
      assert.strictEqual(recast.print(ast).code, code + eol + "bar;");
    });

    const ast = recast.parse("() => ({ a: 1 }) as T;", { parser });
    ast.program.body[0].expression.body.expression =
      types.builders.objectExpression([]);
    assert.strictEqual(recast.print(ast).code, "() => ({} as T);");
  });

  it("parenthesizes as, satisfies and <T> assertions used as operands", function () {
    const b = types.builders;
    const id = (name: string) => b.identifier(name);
    const type = () => b.tsTypeReference(id("T"));
    const [x, y] = [id("x"), id("y")];
    const asExpr = () => b.tsAsExpression(x, type());
    const satisfies = () => b.tsSatisfiesExpression(x, type());
    const assertion = () => b.tsTypeAssertion(type(), x);

    const check = (node: any, expected: string) => {
      const code = recast.prettyPrint(node).code;
      assert.strictEqual(code, expected);
      const ast = recast.parse(code, { parser });
      assert.strictEqual(ast.program.body[0].expression.type, node.type, code);
    };

    check(b.memberExpression(asExpr(), y), "(x as T).y");
    check(b.memberExpression(satisfies(), y), "(x satisfies T).y");
    check(b.memberExpression(assertion(), y), "(<T> x).y");
    check(b.callExpression(asExpr(), []), "(x as T)()");
    check(b.newExpression(asExpr(), []), "new (x as T)()");
    check(
      b.taggedTemplateExpression(
        asExpr(),
        b.templateLiteral(
          [b.templateElement({ raw: "", cooked: "" }, true)],
          [],
        ),
      ),
      "(x as T)``",
    );
    const typeArgs = b.tsTypeParameterInstantiation([type()]);
    check(b.tsInstantiationExpression(asExpr(), typeArgs), "(x as T)<T>");
    check(
      b.tsInstantiationExpression(satisfies(), typeArgs),
      "(x satisfies T)<T>",
    );
    check(b.tsInstantiationExpression(assertion(), typeArgs), "(<T> x)<T>");
    check(b.unaryExpression("-", asExpr()), "-(x as T)");
    check(b.awaitExpression(asExpr()), "await (x as T)");
    check(b.updateExpression("++", asExpr(), false), "(x as T)++");
    check(b.updateExpression("++", assertion(), false), "(<T> x)++");
    check(b.assignmentExpression("=", asExpr(), y), "(x as T) = y");
    check(b.binaryExpression("+", y, asExpr()), "y + (x as T)");
    check(b.binaryExpression("<", y, asExpr()), "y < (x as T)");
    check(b.binaryExpression("<", asExpr(), y), "(x as T) < y");
    check(b.binaryExpression("|", asExpr(), y), "(x as T) | y");
    check(b.binaryExpression("&", satisfies(), y), "(x satisfies T) & y");
    check(b.binaryExpression("**", assertion(), y), "(<T> x) ** y");

    check(b.binaryExpression("*", asExpr(), y), "x as T * y");
    check(
      b.binaryExpression("+", y, b.binaryExpression("*", asExpr(), y)),
      "y + (x as T) * y",
    );
    check(b.binaryExpression("==", asExpr(), y), "x as T == y");
    check(b.logicalExpression("||", y, asExpr()), "y || x as T");
    check(b.binaryExpression("==", y, asExpr()), "y == x as T");
    check(b.unaryExpression("-", assertion()), "-<T> x");
  });

  it("reprints a member object replaced by an as expression with parentheses", function () {
    const ast = recast.parse("foo.bar;", { parser });
    const member = ast.program.body[0].expression;
    member.object = types.builders.tsAsExpression(
      member.object,
      types.builders.tsAnyKeyword(),
    );
    assert.strictEqual(recast.print(ast).code, "(foo as any).bar;");
  });

  it("type parameters: leading line comment on first parameter", function () {
    [
      {
        input: "const foo: Array<\n  // A comment here\n  number> = [];",
        output: "const foo: Array<\n    // A comment here\n    number\n> = [];",
      },
      {
        input: "function f<\n  // A comment here\n  T>() {}",
        output: "function f<\n    // A comment here\n    T\n>() {}",
      },
    ].forEach(({ input, output }) => {
      const code = recast.prettyPrint(recast.parse(input, { parser })).code;
      assert.strictEqual(code, output);
      recast.parse(code, { parser });
    });
  });

  it("keeps line comments out of the head of a declaration", function () {
    [
      'type A = // one\n"a" | "b";',
      'export type A = // one\n// two\n"a";',
      "declare type A<T> /* one */ = // two\nT;",
      "interface A // one\n{\n  a: 1;\n}",
      "interface A<T> extends B<T> // one\n{}",
      "namespace A // one\n{}",
    ].forEach(function (code) {
      const ast = recast.parse(code, { parser });
      const output = recast.prettyPrint(ast, { tabWidth: 2 }).code;
      assert.strictEqual(output, code);
    });
  });

  it("keeps code after line comments that follow type parameters", function () {
    [
      ["class A<T> // one\n  extends B {}", "class A<T> // one\n extends B {}"],
      ["class A<T> // one\n{}", "class A<T> // one\n {}"],
      ["function f<T>( // one\n  a: T) {}", "function f<T> // one\n(a: T) {}"],
      ["x = <T>( // one\n  a: T) => a;", "x = <T> // one\n(a: T) => a;"],
      [
        "interface A { f<T>( // one\n  a: T): void }",
        "interface A {\n  f<T> // one\n  (a: T): void;\n}",
      ],
      [
        "class A { f<T>( // one\n  a: T) {} }",
        "class A {\n  f<T> // one\n  (a: T) {}\n}",
      ],
      [
        "type F = <T>( // one\n  a: T) => T;",
        "type F = <T> // one\n(a: T) => T;",
      ],
      [
        "class A<T> /* one */ extends B {}",
        "class A<T> /* one */ extends B {}",
      ],
    ].forEach(function ([code, expected]) {
      const ast = recast.parse(code, { parser });
      const output = recast.prettyPrint(ast, { tabWidth: 2 }).code;
      assert.strictEqual(output, expected.split("\n").join(eol));
      recast.parse(output, { parser });
    });
  });

  it("keeps a line comment after the type parameters of a changed class", function () {
    const ast = recast.parse("class A<T> // one\n  extends B {\n  a = 1;\n}", {
      parser,
    });
    ast.program.body[0].superClass = null;
    assert.strictEqual(
      recast.print(ast).code,
      ["class A<T> // one", " {", "  a = 1;", "}"].join(eol),
    );
  });

  it("keeps // comments out of the modifiers of a class member", function () {
    const ast = recast.parse(
      [
        "abstract class A {",
        "  private a = // b",
        "    c;",
        "  protected abstract d( // e",
        "    f: string,",
        "  ): void;",
        "}",
      ].join(eol),
      { parser },
    );
    ast.program.body[0].body.body.forEach(function (member: any) {
      member.accessibility = "public";
    });
    assert.strictEqual(
      recast.print(ast).code,
      [
        "abstract class A {",
        "  public a = // b",
        "  c;",
        "  public abstract d(",
        "    // e",
        "    f: string",
        "  ): void;",
        "}",
      ].join(eol),
    );
  });

  it("keeps added modifiers next to the name of a member", function () {
    const ast = recast.parse(
      [
        "class Users {",
        "  @Input()",
        "  /** The label. */",
        "  label: string;",
        "",
        "  @Output()",
        "  // on save",
        "  saved = 1;",
        "",
        "  @Get()",
        "  // all users",
        "  findAll() {}",
        "}",
      ].join(eol),
      { parser },
    );
    const members = ast.program.body[0].body.body;
    members[0].accessibility = "private";
    members[1].readonly = true;
    members[2].async = true;

    const expected = [
      "class Users {",
      "  @Input()",
      "  /** The label. */",
      "  private label: string;",
      "",
      "  @Output()",
      "  // on save",
      "  readonly saved = 1;",
      "",
      "  @Get()",
      "  // all users",
      "  async findAll() {}",
      "}",
    ];
    assert.strictEqual(recast.print(ast).code, expected.join(eol));
    assert.strictEqual(
      recast.prettyPrint(ast, { tabWidth: 2 }).code,
      expected.join(eol),
    );
  });

  it("keeps the modifiers of parameters and signatures next to their names", function () {
    const b = types.builders;
    const ast = recast.parse(
      [
        "class A {",
        "  constructor(",
        "    // b",
        "    b: B",
        "  ) {}",
        "}",
        "interface C {",
        "  // d",
        "  d: D",
        "}",
      ].join(eol),
      { parser },
    );
    const [method] = ast.program.body[0].body.body;
    method.params[0] = b.tsParameterProperty(method.params[0]);
    method.params[0].readonly = true;
    ast.program.body[1].body.body[0].readonly = true;
    assert.strictEqual(
      recast.print(ast).code,
      [
        "class A {",
        "  constructor(",
        "    // b",
        "    readonly b: B",
        "  ) {}",
        "}",
        "interface C {",
        "  // d",
        "  readonly d: D",
        "}",
      ].join(eol),
    );
  });

  it("adds no modifier to a comment that is indented with tabs", function () {
    for (const tabWidth of [2, 4, 8]) {
      const ast = recast.parse(
        ["class A {", "@b()", "/* c", "\t*/ d() {}", "}"].join(eol),
        { parser, tabWidth },
      );
      ast.program.body[0].body.body[0].async = true;
      assert.strictEqual(
        recast.print(ast, { tabWidth }).code,
        ["class A {", "@b()", "/* c", "\t*/ async d() {}", "}"].join(eol),
      );
    }
  });

  it("puts a new comment on a member's name before its modifiers", function () {
    const b = types.builders;

    function check(
      source: string[],
      comment: any,
      expected: string[],
      getName = (member: any) => member.key,
    ) {
      const ast = recast.parse(source.join(eol), { parser });
      getName(ast.program.body[0].body.body[0]).comments = [comment];
      assert.strictEqual(recast.print(ast).code, expected.join(eol));
    }

    check(
      ["class A {", "  private async b() {}", "}"],
      b.commentLine(" c", true, false),
      ["class A {", "  // c", "  private async b() {}", "}"],
    );
    // There is no line break after the modifier in these.
    check(
      ["class A {", "  async b( c ) {}", "}"],
      b.commentBlock(" d ", false, true),
      ["class A {", "  async b/* d */( c ) {}", "}"],
    );
    check(
      ["class A {", "  @a() b( c ) {}", "}"],
      b.commentLine(" d", true, false),
      ["class A {", "  @a() // d", "  b( c ) {}", "}"],
    );

    for (const getName of [
      (method: any) => method.params[0].parameter,
      (method: any) => method.params[0].parameter.left,
    ]) {
      check(
        [
          "class A {",
          "  constructor(",
          "    private readonly b = 1,",
          "  ) {}",
          "}",
        ],
        b.commentLine(" c", true, false),
        [
          "class A {",
          "  constructor(",
          "    // c",
          "    private readonly b = 1,",
          "  ) {}",
          "}",
        ],
        getName,
      );
    }
    check(
      ["class A {", "  constructor( readonly  b = 1 ) {}", "}"],
      b.commentBlock(" c ", false, true),
      ["class A {", "  constructor( readonly  b = 1/* c */ ) {}", "}"],
      (method) => method.params[0].parameter,
    );
  });

  it("keeps comments next to the decorators of a parameter", function () {
    const ast = recast.parse(
      [
        "class A {",
        "  constructor(",
        "    @Inject(B) // b",
        "    private readonly b: B,",
        "    @Inject(/* c */ C) private readonly c: C,",
        "    @Inject(/* d */ D) d: D,",
        "  ) {}",
        "}",
      ].join(eol),
      { parser },
    );
    const [b, c, d] = ast.program.body[0].body.body[0].params;
    b.accessibility = c.accessibility = "public";
    d.optional = true;
    assert.strictEqual(
      recast.print(ast).code,
      [
        "class A {",
        "  constructor(",
        "    // b",
        "    @Inject(B)",
        "    public readonly b: B,",
        "    @Inject(/* c */ C)",
        "    public readonly c: C,",
        "    @Inject(/* d */ D)",
        "    d?: D,",
        "  ) {}",
        "}",
      ].join(eol),
    );
  });

  it("keeps a line comment before the type of a changed alias", function () {
    const ast = recast.parse('type A = // one\n  | "a"\n  | "b";', { parser });
    ast.program.body[0].declare = true;
    assert.strictEqual(
      recast.print(ast).code,
      'declare type A = // one\n| "a"\n| "b";',
    );
  });
});

testReprinting(
  "data/babel-parser/test/fixtures/typescript/**/input.js",
  "Reprinting @babel/parser TypeScript test fixtures",
);

testReprinting(
  "data/graphql-tools-src/**/*.ts",
  "Reprinting GraphQL-Tools TypeScript files",
);

function testReprinting(pattern: any, description: any) {
  describe(description, function () {
    require("glob")
      .sync(pattern, {
        cwd: __dirname,
      })
      .filter(
        (file: string) =>
          !(
            // Skip the following files, because they have problems that are not due
            // to any problems in Recast. TODO Revisit this list periodically.
            file.indexOf("/tsx/") >= 0 ||
            file.endsWith("stitching/errors.ts") ||
            file.endsWith("decorators/type-arguments-invalid/input.js") ||
            // Invalid syntax whose errors are listed in output.json, not options.json:
            file.endsWith(
              "arrow-function/invalid-call-expression-param-sloppy/input.js",
            ) ||
            // Throws an error with a slightly different message than expected:
            file.endsWith("types/tuple-rest-invalid/input.js") || // @babel/parser can't handle naked arrow function expression statements:
            file.endsWith("/optional-parameter/input.js")
          ),
      )
      .forEach((file: string) =>
        it(file, function () {
          const absPath = path.join(__dirname, file);
          const source = fs.readFileSync(absPath, "utf8");
          const ast = tryToParseFile(source, absPath);

          if (ast === null) {
            return;
          }

          this.timeout(20000);

          assert.strictEqual(recast.print(ast).code, source);
          const reprintedCode = recast.prettyPrint(ast).code;
          const reparsedAST = recast.parse(reprintedCode, { parser });
          types.astNodesAreEquivalent(ast, reparsedAST);
        }),
      );
  });
}

function tryToParseFile(source: any, absPath: any) {
  try {
    return recast.parse(source, { parser });
  } catch (e1: any) {
    let options;
    try {
      options = JSON.parse(
        fs
          .readFileSync(path.join(path.dirname(absPath), "options.json"))
          .toString(),
      );
    } catch (e2: any) {
      if (e2.code !== "ENOENT") {
        console.error(e2);
      }
      throw e1;
    }

    if (options.throws === e1.message) {
      return null;
    }

    throw e1;
  }
}
