import * as types from "ast-types";
import type { FastPathInstance } from "./fast-path";

const n = types.namedTypes;

const BINARY_TIERS = [
  ["|>"],
  ["??"],
  ["||"],
  ["&&"],
  ["|"],
  ["^"],
  ["&"],
  ["==", "===", "!=", "!=="],
  ["<", ">", "<=", ">=", "in", "instanceof"],
  [">>", "<<", ">>>"],
  ["+", "-"],
  ["*", "/", "%"],
  ["**"],
];

export const PRECEDENCE: { [operator: string]: number } = Object.create(null);
BINARY_TIERS.forEach((tier, i) => {
  tier.forEach((op) => {
    PRECEDENCE[op] = i;
  });
});

// How tightly an expression binds, from loosest to tightest. Each level is a
// production of the ECMAScript expression grammar.
const SEQUENCE = 0;
const ASSIGNMENT = 1;
const CONDITIONAL = 2;
const BINARY = 3; // Plus PRECEDENCE[operator].
const UNARY = BINARY + BINARY_TIERS.length;
const UPDATE = UNARY + 1;
const BARE_NEW = UPDATE + 1; // `new K` without an argument list.
const OPTIONAL_CHAIN = BARE_NEW + 1;
const CALL = OPTIONAL_CHAIN + 1;
const MEMBER = CALL + 1;
const PRIMARY = MEMBER + 1;
const RELATIONAL = BINARY + PRECEDENCE["<"];

type Level = number | ((node: any) => number);

const memberLevel = (node: any) => (hasCallHead(node) ? CALL : MEMBER);

// Every Expression type must be listed here (test/precedence.ts checks this
// against the ast-types definitions). An unlisted type is parenthesized in
// any position that constrains its operand.
export const EXPRESSION_LEVELS: { [type: string]: Level } = {
  SequenceExpression: SEQUENCE,

  ArrowFunctionExpression: ASSIGNMENT,
  AssignmentExpression: ASSIGNMENT,
  YieldExpression: ASSIGNMENT,

  ConditionalExpression: CONDITIONAL,

  BinaryExpression: (node) => BINARY + PRECEDENCE[node.operator],
  LogicalExpression: (node) => BINARY + PRECEDENCE[node.operator],
  TSAsExpression: RELATIONAL,
  TSSatisfiesExpression: RELATIONAL,

  AwaitExpression: UNARY,
  TSTypeAssertion: UNARY,
  UnaryExpression: UNARY,

  UpdateExpression: UPDATE,

  ChainExpression: OPTIONAL_CHAIN,
  OptionalCallExpression: OPTIONAL_CHAIN,
  OptionalMemberExpression: OPTIONAL_CHAIN,

  CallExpression: CALL,
  ImportExpression: CALL,

  MemberExpression: memberLevel,
  NewExpression: MEMBER, // See needsParensAsBareNew.
  TaggedTemplateExpression: memberLevel,
  // `(a<T>).b` and `(a<T>)()` mean something else without parentheses.
  TSInstantiationExpression: BARE_NEW,
  // `a?.b!` is still part of the optional chain.
  TSNonNullExpression: (node) =>
    levelOf(node.expression) === OPTIONAL_CHAIN
      ? OPTIONAL_CHAIN
      : memberLevel(node),
};

const PRIMARY_TYPES = [
  "ArrayExpression",
  "BigIntLiteral",
  "BindExpression",
  "BooleanLiteral",
  "ClassExpression",
  "ComprehensionExpression",
  "DecimalLiteral",
  "DirectiveLiteral",
  "DoExpression",
  "FunctionExpression",
  "GeneratorExpression",
  "Identifier",
  "Import",
  "JSXElement",
  "JSXEmptyExpression",
  "JSXExpressionContainer",
  "JSXFragment",
  "JSXIdentifier",
  "JSXMemberExpression",
  "JSXText",
  "Literal",
  "MetaProperty",
  "ModuleExpression",
  "NullLiteral",
  "NumericLiteral",
  "ObjectExpression",
  "ParenthesizedExpression",
  "PrivateName",
  "RecordExpression",
  "RegExpLiteral",
  "StringLiteral",
  "Super",
  "TemplateLiteral",
  "ThisExpression",
  "TopicReference",
  "TSTypeCastExpression",
  "TSTypeParameter",
  "TupleExpression",
  "TypeCastExpression",
  "V8IntrinsicIdentifier",
];
PRIMARY_TYPES.forEach((type) => {
  EXPRESSION_LEVELS[type] = PRIMARY;
});

// Printing asks these questions about every node, and n.Expression.check(node)
// is slow, so remember the answers for each type of node.
interface Kind {
  isExpression: boolean;
  isStatement: boolean;
  isTSType: boolean;
}
const kinds = new Map<string, Kind>();

export function kindOf(node: any): Kind {
  let kind = kinds.get(node.type);
  if (!kind) {
    kind = {
      isExpression: n.Expression.check(node),
      isStatement: n.Statement.check(node),
      isTSType: n.TSType.check(node),
    };
    // A type that is still unknown could be defined later.
    if (n.Node.check(node)) kinds.set(node.type, kind);
  }
  return kind;
}

function levelOf(node: any): number {
  const level = EXPRESSION_LEVELS[node.type];
  if (typeof level === "function") return level(node);
  if (typeof level === "number") return level;
  // Fail closed: extra parentheses are harmless, missing ones are not.
  return SEQUENCE;
}

// The loosest level the grammar accepts for the child called `name`, or null
// if that position does not restrict its child.
function requiredLevel(parent: any, name: any): number | null {
  switch (parent.type) {
    case "ConditionalExpression":
      return name === "test" ? CONDITIONAL + 1 : ASSIGNMENT;

    case "BinaryExpression":
    case "LogicalExpression": {
      const level = BINARY + PRECEDENCE[parent.operator];
      // `**` is right-associative, and its left operand cannot be unary.
      if (parent.operator === "**") return name === "left" ? UPDATE : level;
      return name === "left" ? level : level + 1;
    }

    case "TSAsExpression":
    case "TSSatisfiesExpression":
      return name === "expression" ? RELATIONAL : null;

    case "AwaitExpression":
    case "UnaryExpression":
      return name === "argument" ? UNARY : null;

    case "TSTypeAssertion":
      return name === "expression" ? UNARY : null;

    case "UpdateExpression":
      return CALL;

    case "AssignmentExpression":
      return name === "left" ? CALL : ASSIGNMENT;

    case "MemberExpression":
      return name === "object" ? CALL : null;

    case "CallExpression":
      return name === "callee" ? CALL : ASSIGNMENT;

    case "OptionalMemberExpression":
      return name === "object" ? OPTIONAL_CHAIN : null;

    case "OptionalCallExpression":
      return name === "callee" ? OPTIONAL_CHAIN : ASSIGNMENT;

    case "TSNonNullExpression":
      return name === "expression" ? OPTIONAL_CHAIN : null;

    case "TSInstantiationExpression":
      return name === "expression" ? OPTIONAL_CHAIN : null;

    case "TaggedTemplateExpression":
      return name === "tag" ? CALL : null;

    case "NewExpression":
      return name === "callee" ? MEMBER : ASSIGNMENT;

    case "ClassDeclaration":
    case "ClassExpression":
      return name === "superClass" ? BARE_NEW : null;
  }
  return null;
}

// The same idea for TypeScript types, loosest first. Types that are not listed
// are never ambiguous.
const TYPE_LEVELS: { [type: string]: number } = {
  TSConditionalType: 0,
  TSConstructorType: 1,
  TSFunctionType: 1,
  TSUnionType: 2,
  TSIntersectionType: 3,
  TSInferType: 4,
  TSTypeOperator: 4,
};
const POSTFIX_TYPE = 5;

function typeLevel(node: any): number {
  // `infer U extends K` would absorb a following `|` or `&`.
  if (node.type === "TSInferType" && node.typeParameter.constraint) {
    return TYPE_LEVELS.TSUnionType;
  }
  // `-1[]` is not a type.
  if (
    node.type === "TSLiteralType" &&
    node.literal.type === "UnaryExpression"
  ) {
    return TYPE_LEVELS.TSTypeOperator;
  }
  return TYPE_LEVELS[node.type] ?? POSTFIX_TYPE;
}

function requiredTypeLevel(parent: any, name: any): number {
  switch (parent.type) {
    case "TSArrayType":
    case "TSOptionalType":
      return POSTFIX_TYPE;
    case "TSIndexedAccessType":
      return name === "objectType" ? POSTFIX_TYPE : 0;
    case "TSTypeOperator":
      return TYPE_LEVELS.TSTypeOperator;
    case "TSIntersectionType":
      return TYPE_LEVELS.TSIntersectionType + 1;
    case "TSUnionType":
      return TYPE_LEVELS.TSUnionType + 1;
    case "TSConditionalType":
      return name === "checkType" ? TYPE_LEVELS.TSUnionType : 0;
  }
  return 0;
}

// TypeScript doesn't parse a conditional type directly after the `extends` of
// another one or of `infer A extends B`, nor in a function type there.
function isAfterExtends(path: FastPathInstance) {
  let type = path.getNode();
  for (let i = 0; ; ++i) {
    const parent = path.getParentNode(i);
    switch (parent?.type) {
      case "TSConditionalType":
        return parent.extendsType === type;
      case "TSInferType":
        return true;
      case "TSFunctionType":
      case "TSConstructorType":
      case "TSTypeAnnotation":
      case "TSTypePredicate":
      case "TSTypeParameterDeclaration":
      case "TSTypeParameter":
      case "Identifier":
      case "ObjectPattern":
      case "ArrayPattern":
      case "RestElement":
        type = parent;
        break;
      default:
        return false;
    }
  }
}

// Does the operand bind too loosely for its immediate position?
function bindsTooLoosely(node: any, parent: any, name: any): boolean {
  // The minimal pipeline proposal rejects `a |> await b`.
  if (
    node.type === "AwaitExpression" &&
    parent.operator === "|>" &&
    name === "right"
  ) {
    return true;
  }

  // `??` cannot be mixed with `||` or `&&` without parentheses.
  if (
    parent.type === "LogicalExpression" &&
    node.type === "LogicalExpression" &&
    (parent.operator === "??") !== (node.operator === "??")
  ) {
    return true;
  }

  // `a<T>?.()` is the same as `(a<T>)?.()`.
  if (
    node.type === "TSInstantiationExpression" &&
    name === "callee" &&
    parent.optional === true
  ) {
    return false;
  }

  // Only what comes before `x as T` decides this. See isReadTooSoon.
  if (isTypeBeforeTighterOperator(node, parent, name)) return false;

  const required = requiredLevel(parent, name);
  if (required === null || !kindOf(node).isExpression) return false;
  // A member chain is at CALL or MEMBER. Finding out which means walking to
  // its head, which would make printing `a.b.c.d` quadratic.
  if (required <= CALL && EXPRESSION_LEVELS[node.type] === memberLevel) {
    return false;
  }
  return levelOf(node) < required;
}

function hasCallHead(node: any): boolean {
  for (;;) {
    switch (node && node.type) {
      case "CallExpression":
      case "ImportExpression":
        return true;
      case "MemberExpression":
        node = node.object;
        break;
      case "TaggedTemplateExpression":
        node = node.tag;
        break;
      case "TSNonNullExpression":
      case "TSInstantiationExpression":
        node = node.expression;
        break;
      default:
        return false;
    }
  }
}

// `new K` and `new K()` have the same AST, but if the original source text is
// reused, `new K` binds more loosely: `(new K).p` is not `new K.p`.
function reusesBareNew(node: any): boolean {
  const loc = node.original && node.original.loc;
  const calleeLoc = node.original && node.original.callee.loc;
  if (!loc || !loc.tokens || !calleeLoc || node.arguments.length > 0) {
    return false;
  }
  const rest = loc.tokens
    .slice(calleeLoc.end.token, loc.end.token)
    .filter((token: any) => !/^Comment/.test(token.type))
    .map((token: any) => token.value);
  // The `(` rules out `new (K)`, the final `)` rules out `new K<(a) => b>`.
  return !(rest.includes("(") && rest[rest.length - 1] === ")");
}

// The child that supplies the first token of each kind of expression.
const LEFTMOST_CHILD: { [type: string]: string } = {
  AssignmentExpression: "left",
  BinaryExpression: "left",
  CallExpression: "callee",
  ChainExpression: "expression",
  ConditionalExpression: "test",
  LogicalExpression: "left",
  MemberExpression: "object",
  OptionalCallExpression: "callee",
  OptionalMemberExpression: "object",
  TaggedTemplateExpression: "tag",
  TSAsExpression: "expression",
  TSInstantiationExpression: "expression",
  TSNonNullExpression: "expression",
  TSSatisfiesExpression: "expression",
};

// The child that supplies the last token of each kind of expression.
const RIGHTMOST_CHILD: { [type: string]: string } = {
  ArrowFunctionExpression: "body",
  AssignmentExpression: "right",
  AwaitExpression: "argument",
  BinaryExpression: "right",
  ConditionalExpression: "alternate",
  LogicalExpression: "right",
  TSTypeAssertion: "expression",
  UnaryExpression: "argument",
  YieldExpression: "argument",
};

// Calls visit(parent, name, child) for each ancestor of the node at the tip
// of path, innermost first, until visit returns a boolean.
function walkUp(
  path: FastPathInstance,
  visit: (
    parent: any,
    name: any,
    child: any,
    index: any,
  ) => boolean | undefined,
): boolean {
  const s = path.stack;
  let child = s[s.length - 1];
  for (let i = s.length - 3; i >= 0; i -= 2) {
    const parent = s[i];
    if (Array.isArray(parent) || !n.Node.check(parent)) continue;
    // s[i + 1] is the property of parent that leads to child. If it holds an
    // array, s[i + 3] is the index of child within it.
    const result = visit(parent, s[i + 1], child, s[i + 3]);
    if (typeof result === "boolean") return result;
    child = parent;
  }
  return false;
}

// Returned by walkUp callbacks that have not reached a decision.
const KEEP_GOING = undefined;

function isLeftmost(parent: any, name: any, index: any) {
  return (
    LEFTMOST_CHILD[parent.type] === name ||
    (parent.type === "SequenceExpression" && index === 0) ||
    (parent.type === "UpdateExpression" && !parent.prefix)
  );
}

// `for (let of` is reserved, as is `let` followed by `[` or a type operator at
// the start of a statement or `for` loop.
function isReadAsLetDeclaration(
  path: FastPathInstance,
  parentNode: any,
): boolean {
  const isAmbiguous =
    (parentNode.type === "MemberExpression" &&
      parentNode.computed === true &&
      path.getName() === "object") ||
    parentNode.type === "TSAsExpression" ||
    parentNode.type === "TSSatisfiesExpression";
  return walkUp(path, (parent, name, child, index) => {
    switch (parent.type) {
      case "ExpressionStatement":
        return isAmbiguous;
      case "ForStatement":
        return isAmbiguous && name === "init";
      case "ForInStatement":
        return isAmbiguous && name === "left";
      case "ForOfStatement":
        // Nothing that starts with `let` is allowed here.
        return name === "left";
    }
    // In `(let as T).p`, the statement starts with a parenthesis.
    if (isParenthesizedLocally(child, parent, name)) return false;
    return isLeftmost(parent, name, index) ? KEEP_GOING : false;
  });
}

// `x as T * y` means `(x as T) * y`, even though `*` binds more tightly.
function isTypeBeforeTighterOperator(node: any, parent: any, name: any) {
  return (
    (node.type === "TSAsExpression" || node.type === "TSSatisfiesExpression") &&
    parent.type === "BinaryExpression" &&
    name === "left" &&
    PRECEDENCE[parent.operator] > PRECEDENCE["<"]
  );
}

// But in `a + x as T * y`, `a + x` comes first, so `(x as T)` needs them.
function isReadTooSoon(path: FastPathInstance): boolean {
  return walkUp(path, (parent, name, child, index) => {
    if (isParenthesizedLocally(child, parent, name)) return false;
    if (isLeftmost(parent, name, index)) return KEEP_GOING;
    const required = requiredLevel(parent, name);
    return required !== null && required > RELATIONAL;
  });
}

// `new K` in reused source binds more loosely than the `new K()` we print.
function needsParensAsBareNew(node: any, parent: any, name: any) {
  const required = requiredLevel(parent, name);
  return required !== null && required > BARE_NEW && reusesBareNew(node);
}

// Does child get parentheses just from being where it is in parent?
function isParenthesizedLocally(child: any, parent: any, name: any) {
  return (
    bindsTooLoosely(child, parent, name) ||
    isParenthesizedByConvention(child, parent, name)
  );
}

// `in` is not allowed in the head of a `for` loop, except within brackets.
function isInsideForInit(path: FastPathInstance): boolean {
  const node = path.getValue();
  return walkUp(path, (parent, name, child) => {
    if (isParenthesizedLocally(child, parent, name)) return false;
    if (
      child !== node &&
      // An outer `in` gets the parentheses instead.
      (child.operator === "in" || child.extra?.parenthesized)
    ) {
      return false;
    }
    switch (parent.type) {
      case "ForStatement":
        return name === "init";
      case "ForInStatement":
        // Sloppy mode allows `for (var x = (a in b) in c)`.
        return name === "left";
      case "VariableDeclaration":
      case "VariableDeclarator":
        return KEEP_GOING;
      case "ArrowFunctionExpression":
        if (name !== "body") return false;
        return KEEP_GOING;
      case "MemberExpression":
      case "OptionalMemberExpression":
        if (name === "property") return false;
        return KEEP_GOING;
      case "CallExpression":
      case "NewExpression":
      case "OptionalCallExpression":
        if (name === "arguments") return false;
        return KEEP_GOING;
      case "ConditionalExpression":
        return name === "consequent" ? false : KEEP_GOING;
      case "ArrayExpression":
      case "ObjectExpression":
      case "TemplateLiteral":
      case "ParenthesizedExpression":
        return false;
    }
    return n.Expression.check(parent) && !n.Function.check(parent)
      ? KEEP_GOING
      : false;
  });
}

// Does this `in` expression need parentheses only if it is in the head of a
// `for` loop and nothing around it has parentheses?
export function isRestrictedOnlyByForInit(path: FastPathInstance): boolean {
  const node = path.getValue();
  const parent = path.getParentNode();
  return (
    node.type === "BinaryExpression" &&
    node.operator === "in" &&
    // The root of a printed tree has no parent.
    !!parent &&
    !isParenthesizedLocally(node, parent, arrayField(path, path.getName()))
  );
}

// Is the first operator after this expression one of these? It can belong to
// an outer expression, as in `a == (x as T) | b`.
function isFollowedByOperator(
  path: FastPathInstance,
  operators: string[],
): boolean {
  return walkUp(path, (parent, name, child) => {
    if (isParenthesizedLocally(child, parent, name)) return false;
    if (parent.type === "BinaryExpression" && name === "left") {
      return operators.includes(parent.operator);
    }
    return RIGHTMOST_CHILD[parent.type] === name ? KEEP_GOING : false;
  });
}

// The type in `x as T` absorbs a following `|` or `&`. If it ends with a name,
// `<` begins type arguments, and Babel takes `<=` for that as well.
const OPERATORS_IN_TYPES = ["|", "&"];
const OPERATORS_AFTER_TYPE_NAMES = ["|", "&", "<", "<<", "<="];
// The `>` of `x<T>` doesn't end type arguments before these.
const OPERATORS_NOT_AFTER_TYPE_ARGUMENTS = [
  "<",
  ">",
  "+",
  "-",
  ">=",
  ">>",
  ">>>",
  "%",
];

/** Whether the code of an expression ends with that of an `a<T>`. */
export function endsWithInstantiation(node: any): boolean {
  while (node && node.type !== "TSInstantiationExpression") {
    node = node[RIGHTMOST_CHILD[node.type]];
  }
  return !!node;
}

function endsWithTypeName(type: any): boolean {
  switch (type.type) {
    case "TSTypeAnnotation":
    case "TSTypeOperator":
      return endsWithTypeName(type.typeAnnotation);
    case "TSFunctionType":
    case "TSConstructorType": {
      const returnType = type.returnType || type.typeAnnotation;
      return !!returnType && endsWithTypeName(returnType);
    }
    case "TSConditionalType":
      return endsWithTypeName(type.falseType);
    case "TSUnionType":
    case "TSIntersectionType":
      return endsWithTypeName(type.types[type.types.length - 1]);
    case "TSArrayType":
    case "TSIndexedAccessType":
    case "TSLiteralType":
    case "TSMappedType":
    case "TSParenthesizedType":
    case "TSTupleType":
    case "TSTypeLiteral":
      return false;
  }
  // Keywords such as `boolean` don't take type arguments.
  return !/^TS\w+Keyword$/.test(type.type);
}

function containsCall(node: any): boolean {
  if (Array.isArray(node)) return node.some(containsCall);
  if (n.CallExpression.check(node)) return true;
  return (
    n.Node.check(node) &&
    types.someField(node, (_name: string, child: any) => containsCall(child))
  );
}

// Parentheses that are not strictly required, but have always been printed.
function isParenthesizedByConvention(node: any, parent: any, name: any) {
  // The call could be anywhere, as in `new (a[b()])()`.
  if (parent.type === "NewExpression" && name === "callee") {
    return node.type !== "ParenthesizedExpression" && containsCall(node);
  }

  switch (node.type) {
    case "SequenceExpression":
      return !(
        parent.type === "ReturnStatement" ||
        parent.type === "ForStatement" ||
        (parent.type === "ExpressionStatement" && name === "expression")
      );

    case "AssignmentExpression":
      return node.left.type === "ObjectPattern" || isSpread(parent);

    case "BinaryExpression":
    case "ConditionalExpression":
    case "LogicalExpression":
    case "YieldExpression":
      return isSpread(parent);
  }
  return false;
}

function isSpread(parent: any) {
  return parent.type === "SpreadElement" || parent.type === "SpreadProperty";
}

// `<<` is an operator in `class A extends B<<T>() => T> {}`, but not in calls or
// type references.
function startsAfterAngleBracket(node: any, path: FastPathInstance) {
  if (node.type !== "TSFunctionType" || !node.typeParameters) return false;
  const parent = path.getParentNode();
  if (parent.type === "TSTypeAssertion") return true;
  if (parent.type !== "TSTypeParameterInstantiation" || path.getName() !== 0) {
    return false;
  }
  switch (path.getParentNode(1)?.type) {
    case "CallExpression":
    case "NewExpression":
    case "OptionalCallExpression":
    case "TaggedTemplateExpression":
    case "TSImportType":
    case "TSInstantiationExpression":
    case "TSTypeReference":
      return false;
  }
  return true;
}

// `@a.b`, `@a.b()`, `@(a)` and `@(a)()` are decorators, but `@(a).b` is not.
function isDecoratorSyntax(node: any): boolean {
  if (node.type === "CallExpression") node = node.callee;
  if (node.type === "ParenthesizedExpression") return true;
  while (node.type === "MemberExpression" && !node.computed) {
    node = node.object;
  }
  return node.type === "Identifier";
}

function flowTypeNeedsParens(path: FastPathInstance, parent: any) {
  const isIndexed =
    (parent.type === "IndexedAccessType" ||
      parent.type === "OptionalIndexedAccessType") &&
    path.getName() === "objectType";

  switch (path.getValue().type) {
    case "ArrayTypeAnnotation": {
      // `O?.['x'][]['y']` is one optional chain, unlike `(O?.['x'][])['y']`.
      let { elementType } = path.getValue();
      while (elementType.type === "ArrayTypeAnnotation") {
        ({ elementType } = elementType);
      }
      return (
        isIndexed &&
        parent.type === "IndexedAccessType" &&
        elementType.type === "OptionalIndexedAccessType"
      );
    }
    case "OptionalIndexedAccessType":
      // `(O?.['x'])['y']` is distinct from `O?.['x']['y']`.
      return isIndexed && parent.type === "IndexedAccessType";
    case "NullableTypeAnnotation":
      return (
        isIndexed ||
        parent.type === "ArrayTypeAnnotation" ||
        (parent.type === "NullableTypeAnnotation" &&
          startsWhereTokensDiffer(getParentPath(path)!))
      );
    case "IntersectionTypeAnnotation":
      return (
        isIndexed ||
        parent.type === "ArrayTypeAnnotation" ||
        parent.type === "NullableTypeAnnotation"
      );
    case "UnionTypeAnnotation":
      return (
        isIndexed ||
        parent.type === "ArrayTypeAnnotation" ||
        parent.type === "NullableTypeAnnotation" ||
        parent.type === "IntersectionTypeAnnotation"
      );
    default:
      return false;
  }
}

/** Returns the path of the closest node above the end of `path`, if any. */
function getParentPath(path: FastPathInstance) {
  const parentPath = path.copy();
  const { stack } = parentPath;
  do {
    if (stack.length <= 2) return null;
    stack.length -= 2;
  } while (!n.Node.check(parentPath.getValue()));
  return parentPath;
}

/**
 * Whether a member of a Flow object type or declared class is printed like
 * `f(): T` and not like `f: () => T`.
 */
export function isObjectTypeMethod(node: any) {
  return (
    (node?.type === "ObjectTypeProperty" ||
      node?.type === "ObjectTypeInternalSlot") &&
    (node.method || node.kind === "get" || node.kind === "set")
  );
}

/** Whether a Flow function type is printed like `() => T` and not like `(): T`. */
export function isArrowFunctionType(path: FastPathInstance) {
  const parent = path.getParentNode();
  return !(
    n.ObjectTypeCallProperty.check(parent) ||
    isObjectTypeMethod(parent) ||
    n.DeclareFunction.check(path.getParentNode(2))
  );
}

// In the return type of an arrow function, Babel only takes `(A) => B` for a
// function type if it is within parentheses, brackets or type arguments, as
// in `(a): { p: (A => B) } => a`. Otherwise `(A)` is a type of its own, and
// the arrow that follows belongs to the arrow function. If `oldPath` is
// given, types around it that have parentheses in the source keep them.
function isBareInArrowReturnType(
  path: FastPathInstance,
  oldPath: FastPathInstance | null,
) {
  const node = path.getValue();
  if (
    findingStartOfFlowType ||
    node.typeParameters ||
    !node.params.length ||
    node.params[0].name ||
    !isInArrowReturnType(path) ||
    oldPath?.hasParens() ||
    !isArrowFunctionType(path)
  ) {
    return false;
  }

  // Parentheses around a type in between begin anew as well.
  for (;;) {
    path = getParentPath(path)!;
    if (path.getValue().type === "TypeAnnotation") return true;
    oldPath = oldPath && getParentPath(oldPath);
    if (oldPath?.hasParens() || path.needsParens()) return false;
  }
}

// Whether a type is in the return type of an arrow function, with no
// brackets or type arguments around it there.
function isInArrowReturnType(path: FastPathInstance) {
  const { stack } = path;
  for (let i = stack.length - 3; i >= 0; i -= 2) {
    const parent = stack[i];
    if (Array.isArray(parent)) continue;
    switch (parent.type) {
      case "TupleTypeAnnotation":
      case "TypeParameterInstantiation":
        return false;
      case "TypeAnnotation":
        return (
          stack[i - 1] === "returnType" &&
          stack[i - 2]?.type === "ArrowFunctionExpression"
        );
    }
    if (kindOf(parent).isStatement) return false;
  }
  return false;
}

let findingStartOfFlowType = false;

// What the code of a Flow type begins with, apart from parentheses of its
// own: "(?" for `(?A)[]`, "[?" for `[?A]`, "<" for `<T>() => A`, and so on.
// Only the characters that are asked about below are told apart.
function startOfFlowType(path: FastPathInstance): string {
  const node = path.getValue();
  switch (node.type) {
    case "NullableTypeAnnotation":
      return "?" + startOfChild(path, "typeAnnotation")[0];
    case "TupleTypeAnnotation":
      return (
        "[" + (node.types?.length ? startOfChild(path, "types", 0)[0] : "]")
      );
    case "ArrayTypeAnnotation":
      return startOfChild(path, "elementType");
    case "IndexedAccessType":
    case "OptionalIndexedAccessType":
      return startOfChild(path, "objectType");
    case "IntersectionTypeAnnotation":
    case "UnionTypeAnnotation":
      return startOfChild(path, "types", 0);
    case "FunctionTypeAnnotation": {
      if (node.typeParameters) return "<";
      const [param] = node.params;
      if (!param) return node.rest ? "(." : "()";
      if (param.name) return "(a";
      const start = startOfChild(path, "params", 0, "typeAnnotation");
      return node.params.length === 1 &&
        !node.rest &&
        isArrowFunctionType(path) &&
        path.getParentNode()?.type !== "NullableTypeAnnotation" &&
        param.typeAnnotation.type !== "FunctionTypeAnnotation" &&
        param.typeAnnotation.type !== "IntersectionTypeAnnotation" &&
        param.typeAnnotation.type !== "NullableTypeAnnotation" &&
        param.typeAnnotation.type !== "UnionTypeAnnotation"
        ? start // Printed as `A => B`.
        : "(" + start[0];
    }
    default:
      return "a";
  }
}

function startOfChild(path: FastPathInstance, ...names: any[]): string {
  return path.call(
    (childPath: FastPathInstance) => {
      // Whether a function type is bare in a return type can depend on the
      // parentheses that are being decided here, so leave that out.
      const outermost = !findingStartOfFlowType;
      findingStartOfFlowType = true;
      try {
        return childPath.needsParens()
          ? "(" + startOfFlowType(childPath)[0]
          : startOfFlowType(childPath);
      } finally {
        if (outermost) findingStartOfFlowType = false;
      }
    },
    ...names,
  );
}

// A function type with an arrow can begin with any type in parentheses.
function isFirstParamOfArrow(paramPath: FastPathInstance) {
  const functionPath = getParentPath(paramPath);
  return (
    !!functionPath &&
    functionPath.getValue().params[0] === paramPath.getValue() &&
    isArrowFunctionType(functionPath)
  );
}

// Whether a type begins a parameter without a name or a default export. The
// tokenizer is not expecting a type there, so it takes `??` for an operator.
function startsWhereTokensDiffer(path: FastPathInstance) {
  for (;;) {
    const parentPath = getParentPath(path);
    if (!parentPath) return false;
    const parent = parentPath.getValue();
    switch (parent.type) {
      case "IntersectionTypeAnnotation":
      case "UnionTypeAnnotation":
        if (path.getName() !== 0) return false;
        break;
      case "FunctionTypeParam":
        return !parent.name && !isFirstParamOfArrow(parentPath);
      case "DeclareExportDeclaration":
        return true;
      default:
        return false;
    }
    path = parentPath;
  }
}

// Positions where the first characters of a Flow type would be taken for
// something else.
function startOfFlowTypeNeedsParens(
  path: FastPathInstance,
  parent: any,
  name: any,
) {
  switch (parent.type) {
    case "ObjectTypeIndexer":
      // `{ [[A]]: B }` has an internal slot.
      return name === "key" && !parent.id && startOfFlowType(path)[0] === "[";

    case "TypeParameterInstantiation": {
      // `f?.<<T>() => A>()` has a shift operator, as `implements A<<T>...`
      // and `interface A extends B<<T>...` have for Babel, which also takes
      // `new A<<T>() => B>()` for `(new A<...>)()`.
      const owner = path.getParentNode(1);
      return (
        name === 0 &&
        (owner?.type === "ClassImplements" ||
          owner?.type === "InterfaceExtends" ||
          owner?.type === "NewExpression" ||
          owner?.type === "OptionalCallExpression" ||
          // ESTree has a ChainExpression around this.
          (owner?.type === "CallExpression" && owner.optional === true)) &&
        startOfFlowType(path)[0] === "<"
      );
    }

    case "DeclareExportDeclaration":
      // Babel takes `<` for the start of a JSX element here.
      return name === "declaration" && startOfFlowType(path)[0] === "<";

    case "FunctionTypeParam": {
      if (name !== "typeAnnotation" || parent.name) return false;
      const start = startOfFlowType(path);
      // `(?A)[]` and `[?A]` look like a parameter with a name: `(a?: A)`.
      return isFirstParamOfArrow(getParentPath(path)!)
        ? false
        : start === "(?" ||
            start === "[?" ||
            (start[0] === "<" &&
              getParentPath(path)!.getParentNode(3)?.type ===
                "DeclareFunction");
    }

    default:
      return false;
  }
}

// `(A, (?B)) => C` has a parameter with a name that is missing, so a nullable
// type that is a parameter itself needs a second pair of parentheses.
export function needsTwoPairsOfParens(path: FastPathInstance) {
  const parent = path.getParentNode();
  return (
    parent?.type === "FunctionTypeParam" &&
    !parent.name &&
    path.getName() === "typeAnnotation" &&
    startOfFlowType(path)[0] === "?" &&
    !isFirstParamOfArrow(getParentPath(path)!)
  );
}

// Not every parser needs the parentheses that the start of a Flow type calls
// for: Flow's own takes `implements A<<T>() => B>`. This returns true if the
// type was parsed without them in the same kind of place, so that its source
// can be kept.
export function wasParsedWithoutParensAtStart(
  path: FastPathInstance,
  oldPath: FastPathInstance,
) {
  const reason = reasonForParensAtStart(path);
  return reason !== null && reason === reasonForParensAtStart(oldPath);
}

function reasonForParensAtStart(path: FastPathInstance): string | null {
  const node = path.getValue();
  const parent = path.getParentNode();
  if (!parent) return null;
  if (node.type === "AssignmentExpression") {
    return parent.type === "TypeCastExpression" ? parent.type : null;
  }
  if (startOfFlowTypeNeedsParens(path, parent, path.getName())) {
    return parent.type + startOfFlowType(path);
  }
  return node.type === "NullableTypeAnnotation" &&
    parent.type === "NullableTypeAnnotation" &&
    startsWhereTokensDiffer(getParentPath(path)!)
    ? "??"
    : null;
}

// The return type of a function type extends as far as possible, so it needs
// parentheses if something follows that would become part of it. That can come
// from further up, as in `?(() => void) | A`. If `oldPath` is given, types
// around it that have parentheses in the source keep them.
export function functionTypeNeedsParens(
  path: FastPathInstance,
  oldPath: FastPathInstance | null = null,
) {
  const parent = path.getParentNode();
  if (
    (parent && startOfFlowTypeNeedsParens(path, parent, path.getName())) ||
    (isBareInArrowReturnType(path, oldPath) &&
      // Flow's own parser takes most of these as they are.
      !(
        oldPath?.getValue().type === "FunctionTypeAnnotation" &&
        isBareInArrowReturnType(oldPath, oldPath)
      ))
  ) {
    return true;
  }
  for (;;) {
    const parentPath = getParentPath(path);
    if (
      !parentPath ||
      oldPath?.hasParens() ||
      flowTypeNeedsParens(path, parentPath.getValue())
    ) {
      return false;
    }

    const name = path.getName();
    const parent = parentPath.getValue();
    switch (parent.type) {
      case "ArrayTypeAnnotation":
        return true;
      case "IndexedAccessType":
      case "OptionalIndexedAccessType":
        return name === "objectType";
      case "IntersectionTypeAnnotation":
      case "UnionTypeAnnotation":
        if (name !== parent.types.length - 1) return true;
        break;
      case "NullableTypeAnnotation":
        break;
      case "TypeAnnotation":
        // In `(a): (() => void) => b`, the arrow of the function follows.
        return (
          parentPath.getName() === "returnType" &&
          parentPath.getParentNode()?.type === "ArrowFunctionExpression"
        );
      default:
        return false;
    }
    path = parentPath;
    oldPath = oldPath && getParentPath(oldPath);
  }
}

// Returns true if printing node without parentheses in this position would
// produce a syntax error or a different AST.
export function grammarRequiresParens(
  path: FastPathInstance,
  parent: any,
  assumeExpressionContext?: boolean,
  mayReuseSource = true,
): boolean {
  const node = path.getValue();
  const name = path.getName();
  if (!parent) return false;

  // Identifiers never bind too loosely, but can be mistaken for keywords.
  if (node.type === "Identifier") {
    // `for (async of` is reserved.
    if (node.name === "async") {
      return (
        parent.type === "ForOfStatement" && name === "left" && !parent.await
      );
    }
    return node.name === "let" && isReadAsLetDeclaration(path, parent);
  }

  // Flow types. TypeScript has TSParenthesizedType nodes instead.
  if (startOfFlowTypeNeedsParens(path, parent, name)) return true;
  switch (node.type) {
    case "FunctionTypeAnnotation":
      return functionTypeNeedsParens(path);
    case "ArrayTypeAnnotation":
    case "IntersectionTypeAnnotation":
    case "NullableTypeAnnotation":
    case "OptionalIndexedAccessType":
    case "UnionTypeAnnotation":
      return flowTypeNeedsParens(path, parent);
  }

  if (kindOf(node).isTSType) {
    return (
      typeLevel(node) < requiredTypeLevel(parent, arrayField(path, name)) ||
      (node.type === "TSConditionalType" && isAfterExtends(path)) ||
      startsAfterAngleBracket(node, path)
    );
  }

  if (!kindOf(node).isExpression) return false;

  if (parent.type === "Decorator") return !isDecoratorSyntax(node);

  if (isParenthesizedLocally(node, parent, arrayField(path, name))) {
    return true;
  }

  // `<a /> < b` and `c + <a /> < b` have two JSX elements side by side.
  if (
    parent.type === "BinaryExpression" &&
    parent.operator === "<" &&
    name === "left" &&
    endsWithJSX(node)
  ) {
    return true;
  }

  switch (node.type) {
    case "TSAsExpression":
      if (
        parent.type === "ArrowFunctionExpression" &&
        name === "body" &&
        node.expression.type === "ObjectExpression" &&
        // In `() => ({}) as T`, the object has parentheses of its own.
        !node.expression.extra?.parenthesized
      ) {
        return true;
      }
    // Fall through to TSSatisfiesExpression...
    case "TSSatisfiesExpression":
      return (
        isFollowedByOperator(
          path,
          endsWithTypeName(node.typeAnnotation)
            ? OPERATORS_AFTER_TYPE_NAMES
            : OPERATORS_IN_TYPES,
        ) ||
        (isTypeBeforeTighterOperator(node, parent, name) && isReadTooSoon(path))
      );

    case "TSInstantiationExpression":
      return isFollowedByOperator(path, OPERATORS_NOT_AFTER_TYPE_ARGUMENTS);

    case "NewExpression":
      return (
        mayReuseSource &&
        needsParensAsBareNew(node, parent, arrayField(path, name))
      );

    // `1.p` is a syntax error.
    case "Literal":
    case "NumericLiteral":
      return (
        parent.type === "MemberExpression" &&
        name === "object" &&
        (node.type === "NumericLiteral" || typeof node.value === "number")
      );

    case "BinaryExpression":
      return node.operator === "in" && isInsideForInit(path);

    // Babel doesn't take `(a = b: T)`, unlike Flow's own parser.
    case "AssignmentExpression":
      return parent.type === "TypeCastExpression" && name === "expression";

    // These begin a declaration, block or loop at the start of a statement.
    case "ClassExpression":
    case "DoExpression":
    case "FunctionExpression":
    case "ObjectExpression":
      return !assumeExpressionContext && path.firstInStatement();
  }

  return false;
}

function endsWithJSX(node: any): boolean {
  while (node.type !== "JSXElement" && node.type !== "JSXFragment") {
    const name = RIGHTMOST_CHILD[node.type];
    const child = name && node[name];
    // `c + (() => <a />)` ends with a parenthesis instead.
    if (!child || isParenthesizedLocally(child, node, name)) return false;
    node = child;
  }
  return true;
}

// path.getName() is the index for a node in an array; use the array's name.
function arrayField(path: FastPathInstance, name: any) {
  return typeof name === "number" ? path.stack[path.stack.length - 4] : name;
}

// Returns true if parentheses directly around this child belong to the syntax
// of its parent (`f(x)`, `if (x)`) rather than grouping the child.
export function parentOwnsParens(parent: any, name: any): boolean {
  switch (parent && parent.type) {
    case "CallExpression":
    case "NewExpression":
    case "OptionalCallExpression":
      return name !== "callee";
    case "DoWhileStatement":
    case "IfStatement":
    case "WhileStatement":
      return name === "test";
    case "SwitchStatement":
      return name === "discriminant";
    case "WithStatement":
      return name === "object";
    case "CatchClause":
      return name === "param";
    case "ImportExpression":
      return true;
  }
  return name === "params";
}
