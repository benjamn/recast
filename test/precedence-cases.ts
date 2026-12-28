import * as babelParser from "@babel/parser";
import * as acorn from "acorn";

// Every kind of expression, and every position an expression can occupy.
// Each combination is printed and reparsed, and must keep its AST.
export const EXPRESSIONS: { [name: string]: string } = {
  identifier: "k",
  number: "1",
  bigint: "1n",
  regexp: "/r/",
  template: "`t`",
  this: "this",
  array: "[k]",
  object: "{k:1}",
  function: "function(){}",
  class: "class{}",
  arrow: "()=>k",
  asyncArrow: "async()=>k",
  call: "k()",
  member: "k.m",
  memberOfCall: "k().m",
  optionalMember: "k?.m",
  optionalCall: "k?.()",
  new: "new K()",
  bareNew: "new K",
  tagged: "k`t`",
  import: 'import("k")',
  newTarget: "new.target",
  minus: "-k",
  plus: "+k",
  not: "!k",
  typeof: "typeof k",
  prefixUpdate: "++k",
  postfixUpdate: "k++",
  await: "await k",
  yield: "yield k",
  yieldStar: "yield* k",
  multiply: "k*l",
  exponent: "k**l",
  add: "k+l",
  shift: "k<<l",
  less: "k<l",
  in: "k in l",
  equal: "k==l",
  bitAnd: "k&l",
  bitOr: "k|l",
  and: "k&&l",
  or: "k||l",
  coalesce: "k??l",
  conditional: "k?l:m",
  assign: "k=l",
  assignPattern: "{k}=l",
  sequence: "k,l",
  callOnObject: "{k:1}.m()",
  memberOfFunction: "function(){}.m",
  memberOfClass: "class{}.m",
};

export const TS_EXPRESSIONS: { [name: string]: string } = {
  as: "k as T",
  satisfies: "k satisfies T",
  nonNull: "k!",
  optionalNonNull: "k?.m!",
  assertion: "<T>k",
  instantiation: "k<T>",
  instantiationOfCall: "k()<T>",
};

export const POSITIONS = [
  "HOLE;",
  "return HOLE;",
  "throw HOLE;",
  "if(HOLE);",
  "while(HOLE);",
  "switch(HOLE){}",
  "switch(q){case HOLE:}",
  "let v=HOLE;",
  "g(HOLE,z);",
  "g(HOLE);",
  "g(...HOLE);",
  "x=[HOLE,z];",
  "x={p:HOLE};",
  "x={...HOLE};",
  "x={[HOLE]:1};",
  "x=HOLE.p;",
  "x=HOLE[p];",
  "x=o[HOLE];",
  "x=HOLE?.p;",
  "x=HOLE();",
  "x=HOLE?.();",
  "x=new HOLE();",
  "x=new C(HOLE);",
  "x=HOLE`q`;",
  "x=`${HOLE}`;",
  "x=-HOLE;",
  "x=!HOLE;",
  "x=typeof HOLE;",
  "x=await HOLE;",
  "x=yield HOLE;",
  "x=HOLE*b;",
  "x=b*HOLE;",
  "x=HOLE**b;",
  "x=b**HOLE;",
  "x=HOLE+b;",
  "x=b+HOLE;",
  "x=b-HOLE;",
  "x=HOLE<<b;",
  "x=HOLE<b;",
  "x=b<HOLE;",
  "x=HOLE in b;",
  "x=HOLE instanceof b;",
  "x=b==HOLE;",
  "x=HOLE|b;",
  "x=b==HOLE|c;",
  "x=HOLE&&b;",
  "x=b&&HOLE;",
  "x=HOLE||b;",
  "x=b||HOLE;",
  "x=HOLE??b;",
  "x=b??HOLE;",
  "x=HOLE?b:c;",
  "x=b?HOLE:c;",
  "x=b?c:HOLE;",
  "x=()=>HOLE;",
  "x=(HOLE,z);",
  "HOLE=b;",
  "HOLE++;",
  "HOLE.p;",
  "HOLE();",
  "HOLE+b;",
  "HOLE?b:c;",
  "HOLE,z;",
  "HOLE`q`;",
  "class C extends HOLE{}",
  "class C{p=HOLE}",
  "function g(p=HOLE){}",
  "for(HOLE;;);",
  "for(let v=HOLE;;);",
  "for(let v=()=>HOLE;;);",
  "for(q of HOLE);",
  "for(q in HOLE);",
  "for(HOLE of q);",
  "for(HOLE in q);",
];

export const TS_POSITIONS = [
  "x=HOLE as U;",
  "x=HOLE satisfies U;",
  "x=HOLE!;",
  "x=<U>HOLE;",
  "HOLE as U;",
  "@(HOLE) class D{}",
];

const IGNORED_KEYS = [
  "comments",
  "end",
  "errors",
  "extra",
  "innerComments",
  "leadingComments",
  "loc",
  "original",
  "range",
  "raw",
  "start",
  "tokens",
  "trailingComments",
];

// Two pieces of code have the same meaning if this gives the same string.
export function serialize(ast: any): string {
  return JSON.stringify(ast.program || ast, (key, value) => {
    if (
      IGNORED_KEYS.includes(key) ||
      value === null ||
      value === false ||
      // Fields that ast-types fills in with their defaults.
      (Array.isArray(value) && value.length === 0)
    ) {
      return undefined;
    }
    if (typeof value === "bigint" || value instanceof RegExp) {
      return String(value);
    }
    if (value?.superClass?.type === "TSInstantiationExpression") {
      // Babel reads `extends (a<T>)` like `extends a<T>`.
      const { expression, typeParameters } = value.superClass;
      value = {
        ...value,
        superClass: expression,
        superTypeParameters: typeParameters,
      };
    }
    if (typeof value === "object" && !Array.isArray(value)) {
      // The order of the fields depends on where a node came from.
      return Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((name) => [name, value[name]]),
      );
    }
    return value;
  });
}

// Babel records `extra.parenthesized`, which would mask missing parentheses.
export function forgetParens(node: any) {
  if (!node || typeof node !== "object") return node;
  if (!Array.isArray(node) && node.extra) delete node.extra.parenthesized;
  Object.keys(node).forEach((key) => {
    if (key !== "loc" && key !== "tokens") forgetParens(node[key]);
  });
  return node;
}

export const parsers: {
  [name: string]: { ts: boolean; parse(s: string): any };
} = {
  babel: {
    ts: true,
    parse: (source) =>
      forgetParens(
        babelParser.parse(source, {
          sourceType: "module",
          tokens: true,
          plugins: ["typescript", "decorators", "decoratorAutoAccessors"],
        }),
      ),
  },
  acorn: {
    ts: false,
    parse(source) {
      const tokens: any[] = [];
      const ast: any = acorn.parse(source, {
        ecmaVersion: 2022,
        sourceType: "module",
        locations: true,
        onToken: (token: any) => {
          token.value = source.slice(token.start, token.end);
          tokens.push(token);
        },
      });
      ast.tokens = tokens;
      return ast;
    },
  },
};

export const wrap = (body: string) => `async function* f(){ ${body} }`;

export const TYPES = [
  "K",
  "K | L",
  "K & L",
  "() => K",
  "new () => K",
  "K extends L ? M : N",
  "keyof K",
  "typeof k",
  "K[]",
  'K["a"]',
  "[K]",
  "{ a: K }",
  "readonly K[]",
  "unique symbol",
  "-1",
];
export const TYPE_POSITIONS = [
  "HOLE[]",
  'HOLE["p"]',
  "X[HOLE]",
  "keyof HOLE",
  "HOLE | X",
  "X | HOLE",
  "HOLE & X",
  "X & HOLE",
  "HOLE extends X ? Y : Z",
  "X extends HOLE ? Y : Z",
  "X extends Y ? HOLE : Z",
  "X extends Y ? Z : HOLE",
  "[HOLE?]",
  "[...HOLE]",
  "G<HOLE>",
  "() => HOLE",
  "(a: HOLE) => X",
];

// Like typescript-estree, drop TSParenthesizedType nodes.
export function unwrapTypes(node: any): any {
  if (!node || typeof node !== "object") return node;
  if (node.type === "TSParenthesizedType") {
    return unwrapTypes(node.typeAnnotation);
  }
  Object.keys(node).forEach((key) => {
    if (key !== "loc" && key !== "tokens") node[key] = unwrapTypes(node[key]);
  });
  return node;
}

export const FLOW_TYPES = [
  "K",
  "?K",
  "??K",
  "K | L",
  "K & L",
  "?K | L",
  "() => K",
  "K => L",
  "(K) => L | M",
  "(a: K) => L",
  "(...K) => L",
  "() => ?K",
  "() => () => K",
  "<U>(U) => K",
  "K[]",
  "?K[]",
  'K["a"]',
  'K?.["a"]',
  "typeof k",
  "typeof (K[])",
  "this",
  "[K]",
  "[?K]",
  "{ a: K }",
  "{ a: K => L }",
  "G<K => L>",
];
export const FLOW_TYPES_NESTED_DEEPER = [
  "K",
  "?K",
  "K | L",
  "K => L",
  'K?.["a"]',
  "[?K]",
  "<U>(U) => K",
];
export const FLOW_TYPE_POSITIONS = [
  "HOLE",
  "?HOLE",
  "HOLE[]",
  "HOLE | X",
  "X | HOLE",
  "HOLE & X",
  "X & HOLE",
  'HOLE["p"]',
  "X[HOLE]",
  'HOLE?.["p"]',
  "X?.[HOLE]",
  "G<HOLE>",
  "G<X, HOLE>",
  "[HOLE]",
  "[X, HOLE]",
  "{ a: HOLE }",
  "{ [HOLE]: X }",
  "{ [k: HOLE]: X }",
  "{ ...HOLE }",
  "{ m(): HOLE }",
  "{ m(HOLE): X }",
  "{ m(X, HOLE): X }",
  "{ (HOLE): X }",
  "() => HOLE",
  "(a: HOLE) => X",
  "HOLE => X",
  "(X, HOLE) => Y",
  "(...HOLE) => X",
  "<T: HOLE>() => X",
  "<T>(HOLE) => X",
  "typeof HOLE",
];
export const FLOW_DECLARATIONS = [
  "type A = HOLE;",
  "opaque type A: HOLE = X;",
  "let v: HOLE;",
  "function f(a: HOLE): X {}",
  "function f(): HOLE {}",
  "class C { p: HOLE }",
  "class C extends B<HOLE> {}",
  "class C implements I<HOLE> {}",
  "interface I extends J<HOLE> { p: HOLE }",
  "declare function f(): HOLE;",
  "declare function f(HOLE): X;",
  "declare function f(X, HOLE): X;",
  "declare class C extends B<HOLE> { m(HOLE): X }",
  "declare export default HOLE;",
  "declare module.exports: HOLE;",
  "(k: HOLE).p;",
  "f<HOLE>();",
  "new C<HOLE>();",
  "f?.<HOLE>();",
  "x = (a): HOLE => b;",
  "x = async (a): HOLE => b;",
  "x = (a: HOLE) => b;",
  "x = <T: HOLE>(a: T): HOLE => b;",
  "x = c ? (a): HOLE => b : d;",
  "x = (a = (b): HOLE => c): X => d;",
];

// `(K | L) | M` and `K | L | M` are the same type.
export function flattenTypes(node: any): any {
  if (!node || typeof node !== "object") return node;
  Object.keys(node).forEach((key) => {
    if (key !== "loc" && key !== "tokens") node[key] = flattenTypes(node[key]);
  });
  if (
    node.type === "UnionTypeAnnotation" ||
    node.type === "IntersectionTypeAnnotation" ||
    node.type === "TSUnionType" ||
    node.type === "TSIntersectionType"
  ) {
    node.types = node.types.flatMap((type: any) =>
      type.type === node.type ? type.types : [type],
    );
  }
  return node;
}
