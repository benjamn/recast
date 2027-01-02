import * as types from "ast-types";
import type { FastPathInstance } from "./fast-path";
import {
  canOmitFunctionTypeParens,
  indexOfTokenAfter,
  indexOfTokenBefore,
  isCastWithoutParens,
  isCommentToken,
} from "./util";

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

const PRECEDENCE: { [operator: string]: number } = Object.create(null);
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

// An operator that is not in PRECEDENCE counts as the loosest binary one here.
// Next to any other operator it gets parentheses: see bindsTooLoosely.
const binaryLevel = (node: any) =>
  node.operator in PRECEDENCE ? BINARY + PRECEDENCE[node.operator] : BINARY;

// Babel remembers parentheses that aren't needed, and they are printed as well.
const keepsParens = (node: any): boolean => !!node.extra?.parenthesized;

const memberLevel = (node: any) => (hasCallHead(node) ? CALL : MEMBER);

// `a?.b!` is still part of the optional chain, however many `!` follow, unless
// there are parentheses in between, as in `(a?.b)!`.
function endsOptionalChain(node: any): boolean {
  do {
    node = node.expression;
    if (keepsParens(node)) return false;
  } while (node.type === "TSNonNullExpression");
  return EXPRESSION_LEVELS[node.type] === OPTIONAL_CHAIN;
}

// Builders accept negative values, which are printed with a minus sign.
const literalLevel = (node: any) => (isNegativeLiteral(node) ? UNARY : PRIMARY);

const nonNullLevel = (node: any) =>
  endsOptionalChain(node) ? OPTIONAL_CHAIN : memberLevel(node);

// Every Expression type must be listed here (test/precedence.ts checks this
// against the ast-types definitions). An unlisted type is parenthesized in
// any position that constrains its operand.
export const EXPRESSION_LEVELS: { [type: string]: Level } = {
  SequenceExpression: SEQUENCE,

  ArrowFunctionExpression: ASSIGNMENT,
  AssignmentExpression: ASSIGNMENT,
  YieldExpression: ASSIGNMENT,

  ConditionalExpression: CONDITIONAL,

  BinaryExpression: binaryLevel,
  LogicalExpression: binaryLevel,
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
  NewExpression: MEMBER, // Printed with `()`; see lacksArguments.
  TaggedTemplateExpression: memberLevel,
  // `a::b.c` means something else than `(a::b).c`, and `a<T>.b` is an error. See
  // isCompleteOperand for where they need no parentheses.
  BindExpression: BARE_NEW,
  TSInstantiationExpression: BARE_NEW,
  TSNonNullExpression: nonNullLevel,

  BigIntLiteral: literalLevel,
  DecimalLiteral: literalLevel,
  Literal: literalLevel,
  NumericLiteral: literalLevel,
};

const PRIMARY_TYPES = [
  "ArrayExpression",
  "BooleanLiteral",
  "ClassExpression",
  "ComprehensionExpression",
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
  "MetaProperty",
  "NullLiteral",
  "ObjectExpression",
  "ParenthesizedExpression",
  "PrivateIdentifier",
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

// What a node is to an expression that begins with it, for firstInStatement.
// These follow ast-types, where a type also stands for its subtypes.
const enum Role {
  None,
  Block,
  ExpressionStatement,
  ExportDefault,
  Assignment,
  Arrow,
  Sequence,
  Call,
  TaggedTemplate,
  Member,
  Chain,
  Conditional,
  Binary,
}

interface Traits {
  role: Role;
  isFunction: boolean;
}
const traits = new Map<string, Traits>();

function traitsOf(node: any): Traits {
  let result = traits.get(node.type);
  if (!result) {
    result = {
      role: n.BlockStatement.check(node)
        ? Role.Block
        : n.ExpressionStatement.check(node)
          ? Role.ExpressionStatement
          : n.ExportDefaultDeclaration.check(node)
            ? Role.ExportDefault
            : n.AssignmentExpression.check(node)
              ? Role.Assignment
              : n.ArrowFunctionExpression.check(node)
                ? Role.Arrow
                : n.SequenceExpression.check(node)
                  ? Role.Sequence
                  : n.CallExpression.check(node)
                    ? Role.Call
                    : n.TaggedTemplateExpression.check(node)
                      ? Role.TaggedTemplate
                      : n.MemberExpression.check(node)
                        ? Role.Member
                        : n.ChainExpression.check(node)
                          ? Role.Chain
                          : n.ConditionalExpression.check(node)
                            ? Role.Conditional
                            : n.BinaryExpression.check(node) ||
                                n.LogicalExpression.check(node)
                              ? Role.Binary
                              : Role.None,
      isFunction: n.Function.check(node),
    };
    // A type that is still unknown could be defined later.
    if (n.Node.check(node)) traits.set(node.type, result);
  }
  return result;
}

function levelOf(node: any): number {
  const level = EXPRESSION_LEVELS[node.type];
  if (typeof level === "function") return level(node);
  if (typeof level === "number") return level;
  // Fail closed: extra parentheses are harmless, missing ones are not.
  return SEQUENCE;
}

function isNegativeLiteral({ type, value }: any): boolean {
  switch (type) {
    case "Literal":
    case "NumericLiteral":
      return typeof value !== "string" && value < 0;
    case "BigIntLiteral":
    case "DecimalLiteral":
      return String(value).startsWith("-");
    default:
      return false;
  }
}

// The loosest level the grammar accepts for the child called `name`, or null
// if that position does not restrict its child.
function requiredLevel(parent: any, name: any): number | null {
  switch (parent.type) {
    case "ConditionalExpression":
      return name === "test" ? CONDITIONAL + 1 : ASSIGNMENT;

    case "BinaryExpression":
    case "LogicalExpression": {
      // An operator that is not in PRECEDENCE could bind as tightly as any
      // binary operator, so only what binds tighter than those goes without.
      if (!(parent.operator in PRECEDENCE)) return UNARY;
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

    case "BindExpression":
      return name === "object" ? OPTIONAL_CHAIN : MEMBER;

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
  TSUnionType: 3,
  TSIntersectionType: 4,
  TSInferType: 5,
  TSTypeOperator: 5,
};
// `infer U extends K` would absorb a following `|` or `&`.
const CONSTRAINED_INFER_TYPE = 2;
const POSTFIX_TYPE = 6;

function typeLevel(node: any): number {
  if (node.type === "TSInferType" && node.typeParameter.constraint) {
    return CONSTRAINED_INFER_TYPE;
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
    case "TSUnionType":
      // `(A | B) | C` means the same as `A | B | C`.
      return TYPE_LEVELS[parent.type];
    case "TSConditionalType":
      return name === "checkType" ? CONSTRAINED_INFER_TYPE : 0;
  }
  return 0;
}

// Does the operand bind too loosely for its immediate position?
function bindsTooLoosely(node: any, parent: any, name: any): boolean {
  // The minimal pipeline proposal rejects `a |> await b`. A bare F# `await`
  // has no argument and takes no parentheses: Babel 8 rejects `a |> (await)`.
  if (
    node.type === "AwaitExpression" &&
    node.argument &&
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

  // Nor is there any telling how an operator that is not in PRECEDENCE mixes
  // with another one.
  if (
    (parent.type === "BinaryExpression" ||
      parent.type === "LogicalExpression") &&
    (node.type === "BinaryExpression" || node.type === "LogicalExpression") &&
    !(node.operator in PRECEDENCE)
  ) {
    return true;
  }

  if (isCompleteOperand(node, parent, name)) return false;

  // Only what comes before `x as T` decides this. See isReadTooSoon.
  if (isTypeBeforeTighterOperator(node, parent, name)) return false;

  const required = requiredLevel(parent, name);
  if (required === null || !kindOf(node).isExpression) return false;
  const level = EXPRESSION_LEVELS[node.type];
  // A member chain is at CALL or MEMBER, and finding out which means walking
  // to its head. Asking that of every link would make `a.b.c.d` quadratic.
  if (level === memberLevel && required <= CALL) return false;
  if (level === nonNullLevel) {
    if (required <= OPTIONAL_CHAIN) return false;
    if (required <= CALL) return endsOptionalChain(node);
  }
  return levelOf(node) < required;
}

function hasTypeArguments(node: any): boolean {
  return !!(node.typeParameters || node.typeArguments);
}

// Some operands bind loosely, but what follows them here can't be part of them.
function isCompleteOperand(node: any, parent: any, name: any): boolean {
  switch (node.type) {
    case "TSInstantiationExpression":
      // `a<T>?.()` is the same as `(a<T>)?.()`, but `a<T>?.<U>()` is invalid.
      return (
        name === "callee" &&
        ((parent.type === "BindExpression" &&
          levelOf(node.expression) >= MEMBER) ||
          (parent.optional === true && !hasTypeArguments(parent)))
      );
    case "BindExpression":
      // `a::b()` is a call of `a::b`, and `a::b::c` binds it. In TypeScript,
      // `a::b<T>()` means `a::(b<T>)()`.
      return (
        (parent.type === "CallExpression" &&
          name === "callee" &&
          !parent.optional &&
          !hasTypeArguments(parent)) ||
        // `a::b?.<T>()` is a call as well, though `a::b?.()` is an error.
        (/^(Optional)?CallExpression$/.test(parent.type) &&
          name === "callee" &&
          parent.optional === true &&
          hasTypeArguments(parent) &&
          !endsWithInstantiation(node)) ||
        (parent.type === "BindExpression" && name === "object") ||
        // As in `new ::a.b()`.
        (!node.object &&
          name === "callee" &&
          (parent.type === "BindExpression" ||
            (parent.type === "NewExpression" && !hasTypeArguments(parent))))
      );
    default:
      return false;
  }
}

function hasCallHead(node: any): boolean {
  while (node) {
    switch (node.type) {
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
        node = node.expression;
        break;
      default:
        return false;
    }
    if (node && keepsParens(node)) return false;
  }
  return false;
}

// The child that supplies the first token of each kind of expression.
const LEFTMOST_CHILD: { [type: string]: string } = {
  AssignmentExpression: "left",
  BinaryExpression: "left",
  BindExpression: "object",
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
  BindExpression: "callee",
  ConditionalExpression: "alternate",
  LogicalExpression: "right",
  TSTypeAssertion: "expression",
  UnaryExpression: "argument",
  YieldExpression: "argument",
};

function isLeftmost(parent: any, name: any, index: any) {
  return (
    LEFTMOST_CHILD[parent.type] === name ||
    (parent.type === "SequenceExpression" && index === 0) ||
    (parent.type === "UpdateExpression" && !parent.prefix)
  );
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

// Does child get parentheses just from being where it is in parent?
function isParenthesizedLocally(
  child: any,
  parent: any,
  name: any,
  seen?: Map<any, boolean>,
) {
  return (
    bindsTooLoosely(child, parent, name) ||
    isParenthesizedByConvention(child, parent, name, seen)
  );
}

// Where the code of a node is, if it is the first thing there.
const enum Start {
  None,
  ExpressionStatement,
  ForInit,
  ForInLeft,
  ForOfLeft,
  Superclass,
  Consequent,
  PipelineBody,
}

// What firstInStatement answers for a node whose code begins with this one.
const enum First {
  No,
  Yes,
  // Only an object: a leading brace starts a block in the body of an arrow
  // function, but function and class expressions can begin one.
  ArrowBody,
  // A function or class at the start of a default export would be a
  // declaration, unless it is the export itself.
  ExportDefault,
}

/**
 * What the code around a node means for its parentheses. A FastPath keeps one
 * of these for each node on its stack, so that no rule has to climb the path
 * to find out where a node is. Everything below `calls` is worked out when it
 * is first asked for, through the function named beside it, from the node and
 * the frame of its parent node alone, and is then kept: asking about every
 * node of a tree takes time in proportion to its size, however deep it is.
 */
export interface Frame {
  node: any;
  /** The frame of the closest node above, or null at the root of the path. */
  parent: Frame | null;
  /** The index of the node in the stack of the path. */
  depth: number;
  /** What path.getName() returns for the node. */
  name: any;
  /** The property of the parent node that holds the node or its array. */
  field: any;
  /** The first property on the way from the parent node. */
  hop: any;
  hopIndex: any;
  /** The node or array that the node is in. */
  container: any;
  /** Shared by the frames under the callee of a `new`; see containsCall. */
  calls: Map<any, boolean> | null;

  /** Set by the patcher if it keeps the parentheses around this node. */
  isGrouped: boolean;

  /** Set by the patcher for `B` in `((a): B)` if it keeps these parentheses. */
  isAfterParens: boolean;

  /** getLocal: parentheses just from being where it is in its parent? */
  local: boolean | undefined;
  /** getNextOperator: the operator or bracket directly after the node. */
  nextOperator: string | null | undefined;
  /** isReadTooSoon: does something before it bind more tightly than `as`? */
  readTooSoon: boolean | undefined;
  /** isParentInForInit: the parent is in the head of a `for`, unbracketed. */
  forInit: boolean | undefined;
  /** getStart */
  start: Start | undefined;
  /** getFirst, which also sets firstTop. */
  first: First | undefined;
  /** With First.ExportDefault, the expression that is exported. */
  firstTop: any;
  /** isAfterExtends: is this TypeScript type directly after `extends`? */
  afterExtends: boolean | undefined;
  /** isInArrowReturn. Flow: in an arrow's return type, or like it (":"). */
  inArrowReturn: boolean | ":" | undefined;
  /** isBare. Flow: no type from here to that return type has parentheses. */
  bare: boolean | undefined;
  /**
   * isFollowed. Flow: a function's return type here would absorb more. "=>" if
   * all that follows is the arrow of an arrow function with this return type.
   */
  followed: boolean | "=>" | undefined;
  /** startsWhereTokensDiffer. Flow: begins an unnamed parameter or export. */
  tokensDiffer: boolean | undefined;
  /** needsParensAt, for its default arguments. */
  parens: boolean | undefined;
  /** startOfFlowType */
  flowStart: string | undefined;

  /** isInUnchangedPlace, in ./patcher. */
  inPlace: boolean | undefined;
  /** isInsideParens, in ./patcher. */
  insideParens: boolean | undefined;
  /** isUnchanged, in ./patcher: true if it or a node above is known to be. */
  unchanged: boolean | undefined;
}

function rootFrame(node: any, depth: number): Frame {
  return {
    node,
    parent: null,
    depth,
    name: null,
    field: null,
    hop: undefined,
    hopIndex: undefined,
    container: undefined,
    calls: null,
    isGrouped: false,
    isAfterParens: false,
    local: false,
    nextOperator: null,
    readTooSoon: false,
    forInit: false,
    start: Start.None,
    // An expression that is printed by itself begins what is printed.
    first: First.Yes,
    firstTop: undefined,
    afterExtends: false,
    inArrowReturn: false,
    bare: false,
    followed: false,
    tokensDiffer: false,
    parens: undefined,
    flowStart: undefined,
    inPlace: false,
    insideParens: false,
    unchanged: false,
  };
}

function childFrame(stack: any[], depth: number, up: Frame): Frame {
  const name = stack[depth - 1];
  const hop = stack[up.depth + 1];
  let { calls } = up;
  if (calls === null && hop === "callee" && up.node.type === "NewExpression") {
    calls = new Map();
  }
  return {
    node: stack[depth],
    parent: up,
    depth,
    name,
    field: typeof name === "number" ? stack[depth - 3] : name,
    hop,
    hopIndex: depth === up.depth + 4 ? stack[up.depth + 3] : undefined,
    container: stack[depth - 2],
    calls,
    isGrouped: false,
    isAfterParens: false,
    local: undefined,
    nextOperator: undefined,
    readTooSoon: undefined,
    forInit: undefined,
    start: undefined,
    first: undefined,
    firstTop: undefined,
    afterExtends: undefined,
    inArrowReturn: undefined,
    bare: undefined,
    followed: undefined,
    tokensDiffer: undefined,
    parens: undefined,
    flowStart: undefined,
    inPlace: undefined,
    insideParens: undefined,
    unchanged: undefined,
  };
}

/**
 * Returns the frame of the closest node at or above the end of the stack,
 * given that of the closest node at or above some value further up, after
 * making the frames of the nodes in between.
 */
export function frameOf(stack: any[], frame: Frame | null): Frame | null {
  // The first value on the stack may be the name of the second.
  const root = 1 - (stack.length % 2);
  for (let i = frame ? frame.depth + 2 : root; i < stack.length; i += 2) {
    const value = stack[i];
    if (isNode(value)) {
      frame = frame ? childFrame(stack, i, frame) : rootFrame(value, i);
    }
  }
  return frame;
}

type Inherited =
  | "nextOperator"
  | "readTooSoon"
  | "forInit"
  | "start"
  | "afterExtends"
  | "inArrowReturn"
  | "followed"
  | "tokensDiffer"
  | "inPlace"
  | "insideParens"
  | "unchanged";

/**
 * Returns a property of a frame that is derived from the same property of the
 * frame above, working it out first if need be. That starts from the closest
 * frame above that has it and works down, filling in every frame on the way,
 * so that deep nesting costs no recursion and no frame is done twice.
 */
export function inherit<K extends Inherited>(
  frame: Frame,
  key: K,
  derive: (frame: Frame, up: Frame) => Exclude<Frame[K], undefined>,
): Exclude<Frame[K], undefined> {
  if (frame[key] === undefined) {
    const up = frame.parent!;
    if (up[key] !== undefined) {
      frame[key] = derive(frame, up);
    } else {
      const pending = [frame];
      let known = up;
      while (known[key] === undefined) {
        pending.push(known);
        known = known.parent!;
      }
      for (let i = pending.length - 1; i >= 0; --i) {
        pending[i][key] = derive(pending[i], pending[i].parent!);
      }
    }
  }
  return frame[key] as Exclude<Frame[K], undefined>;
}

// Does the node get parentheses just from being where it is in its parent?
function getLocal(frame: Frame): boolean {
  if (frame.local === undefined) {
    frame.local = isParenthesizedLocally(
      frame.node,
      frame.parent!.node,
      frame.hop,
      frame.calls || undefined,
    );
  }
  return frame.local;
}

// Does the node get parentheses that separate it from what is around it?
function isSeparate(frame: Frame): boolean {
  return keepsParens(frame.node) || getLocal(frame);
}

// The binary operator that comes directly after the code of the node, as `|`
// does after `x as T` in `a == (x as T) | b`, or else the `(` of a call or the
// `{` of a class.
function getNextOperator(frame: Frame): string | null {
  return inherit(frame, "nextOperator", deriveNextOperator);
}

function deriveNextOperator(frame: Frame, up: Frame): string | null {
  const parent = up.node;
  let operator: string | null = null;
  if (parent.type === "BinaryExpression" && frame.hop === "left") {
    operator = parent.operator ?? null;
  } else if (
    frame.hop === "callee" &&
    /^(Optional)?CallExpression$/.test(parent.type)
  ) {
    operator = "(";
  } else if (frame.hop === "superClass") {
    // The `<T>` of `extends A<T>` can be taken like the arguments of a call.
    operator =
      parent.superTypeParameters || parent.superTypeArguments ? "(" : "{";
  } else if (RIGHTMOST_CHILD[parent.type] === frame.hop) {
    operator = up.nextOperator!;
  }
  return operator !== null && !isSeparate(frame) ? operator : null;
}

// Does something before the node bind more tightly than `as`?
function isReadTooSoon(frame: Frame): boolean {
  return inherit(frame, "readTooSoon", deriveReadTooSoon);
}

function deriveReadTooSoon(frame: Frame, up: Frame): boolean {
  const parent = up.node;
  if (isLeftmost(parent, frame.hop, frame.hopIndex)) {
    return up.readTooSoon! && !isSeparate(frame);
  }
  const required = requiredLevel(parent, frame.hop);
  return required !== null && required > RELATIONAL && !isSeparate(frame);
}

// Where the code of the node is, if it is the first thing there.
function getStart(frame: Frame): Start {
  return inherit(frame, "start", deriveStart);
}

function deriveStart(frame: Frame, up: Frame): Start {
  const parent = up.node;
  const { hop } = frame;
  switch (parent.type) {
    case "ExpressionStatement":
      return Start.ExpressionStatement;
    case "ForStatement":
      return hop === "init" ? Start.ForInit : Start.None;
    case "ForInStatement":
      return hop === "left" ? Start.ForInLeft : Start.None;
    case "ForOfStatement":
      return hop === "left" ? Start.ForOfLeft : Start.None;
    case "ClassDeclaration":
    case "ClassExpression":
      return hop === "superClass" && !isSeparate(frame)
        ? Start.Superclass
        : Start.None;
    case "NewExpression":
      return hop === "callee" &&
        up.start === Start.Superclass &&
        !isSeparate(frame)
        ? Start.Superclass
        : Start.None;
    default:
      if (parent.type === "ConditionalExpression" && hop === "consequent") {
        return isSeparate(frame) ? Start.None : Start.Consequent;
      }
      if (
        parent.type === "BinaryExpression" &&
        parent.operator === "|>" &&
        hop === "right"
      ) {
        // The body of a Hack pipeline can be any expression.
        return isSeparate(frame) || usesTopic(frame.node)
          ? Start.None
          : Start.PipelineBody;
      }
      // In `(let as T).p`, the statement starts with a parenthesis.
      return up.start !== Start.None &&
        isLeftmost(parent, hop, frame.hopIndex) &&
        !isSeparate(frame)
        ? up.start!
        : Start.None;
  }
}

// `in` is not allowed in the head of a `for` loop, except within brackets, though
// TypeScript doesn't take it in all of those. Is the parent of the node in such
// a head, or part of an expression that is?
function isParentInForInit(frame: Frame): boolean {
  return inherit(frame, "forInit", deriveForInit);
}

function deriveForInit(frame: Frame, up: Frame): boolean {
  const parent = up.node;
  const name = frame.hop;
  switch (parent.type) {
    case "ForStatement":
      return name === "init";
    case "ForInStatement":
      // Sloppy mode allows `for (var x = (a in b) in c)`.
      return name === "left";
    case "VariableDeclaration":
    case "VariableDeclarator":
      break;
    case "ArrowFunctionExpression":
      if (name !== "body") return false;
      break;
    case "MemberExpression":
    case "OptionalMemberExpression":
      if (name === "property") return false;
      break;
    case "CallExpression":
    case "NewExpression":
    case "OptionalCallExpression":
      if (name === "arguments") return false;
      break;
    case "ConditionalExpression":
      if (name === "consequent") return false;
      break;
    case "ArrayExpression":
    case "ImportExpression":
    case "JSXExpressionContainer":
    case "ParenthesizedExpression":
    case "TemplateLiteral":
    case "TupleExpression":
    case "TypeCastExpression":
      return false;
    default:
      if (!kindOf(parent).isExpression || traitsOf(parent).isFunction) {
        return false;
      }
  }
  return (
    up.forInit! &&
    // An outer `in` gets the parentheses instead.
    parent.operator !== "in" &&
    !up.isGrouped &&
    !isSeparate(up)
  );
}

function isAfterExtends(frame: Frame): boolean {
  return inherit(frame, "afterExtends", deriveAfterExtends);
}

// Flow: in the return type of an arrow function, or in a type that would be taken
// for one (":"), but not within a tuple or type arguments there.
function isInArrowReturn(frame: Frame): boolean | ":" {
  return inherit(frame, "inArrowReturn", deriveInArrowReturn);
}

// Is this annotation the return type of an arrow function? In a type cast like
// `((a: A): B)` it would be taken for one (":") if there was an arrow after it,
// so there a bare function type matters only outside brackets.
function isArrowReturn({ name, parent, isAfterParens }: Frame): boolean | ":" {
  switch (parent?.node.type) {
    case "ArrowFunctionExpression":
      return name === "returnType";
    case "TypeCastExpression":
      if (isAfterParens) return ":";
      switch (parent.node.expression.type) {
        case "AssignmentExpression":
        case "ParenthesizedExpression":
        case "SequenceExpression":
        case "TypeCastExpression":
          return ":";
      }
  }
  return false;
}

function deriveInArrowReturn(frame: Frame, up: Frame): boolean | ":" {
  const parent = up.node;
  if (up.isGrouped) return false;
  switch (parent.type) {
    case "TupleTypeAnnotation":
    case "TypeParameterInstantiation":
      return false;
    case "TypeAnnotation":
      // The bound in `<T: A>() => B` is not in brackets for Babel.
      return up.name === "bound"
        ? up.inArrowReturn === true
        : isArrowReturn(up);
  }
  if (up.inArrowReturn !== ":") {
    return up.inArrowReturn! && !kindOf(parent).isStatement;
  }
  switch (parent.type) {
    case "ArrayTypeAnnotation":
    case "IntersectionTypeAnnotation":
    case "NullableTypeAnnotation":
    case "TypeofTypeAnnotation":
    case "UnionTypeAnnotation":
      return ":";
    case "FunctionTypeAnnotation":
      return frame.name === "returnType" && ":";
    case "IndexedAccessType":
    case "OptionalIndexedAccessType":
      return frame.name === "objectType" && ":";
    default:
      return false;
  }
}

/**
 * Would parentheses around the node make a difference to what is within it? If
 * so, the patcher finds out whether the source has them: see isGrouped.
 */
export function dependsOnGrouping(frame: Frame): boolean {
  return isParentInForInit(frame) || !!isInArrowReturn(frame);
}

// Flow: does the node begin a parameter without a name, or a default export?
function startsWhereTokensDiffer(frame: Frame): boolean {
  return inherit(frame, "tokensDiffer", deriveTokensDiffer);
}

function deriveTokensDiffer(frame: Frame, up: Frame): boolean {
  const parent = up.node;
  switch (parent.type) {
    case "IntersectionTypeAnnotation":
    case "UnionTypeAnnotation":
      return frame.name === 0 && up.tokensDiffer!;
    case "FunctionTypeParam":
      return !parent.name && !isFirstParamOfArrow(up);
    case "DeclareExportDeclaration":
      return true;
    default:
      return false;
  }
}

// The return type of a function type extends as far as possible, so it needs
// parentheses if something follows that would become part of it. That can come
// from further up, as in `?(() => void) | A`. This is about a type that such a
// return type would end.
function isFollowed(frame: Frame): boolean | "=>" {
  return inherit(frame, "followed", deriveFollowed);
}

function deriveFollowed(frame: Frame, up: Frame): boolean | "=>" {
  switch (frame.node.type) {
    case "FunctionTypeAnnotation":
    case "IntersectionTypeAnnotation":
    case "NullableTypeAnnotation":
    case "TypeofTypeAnnotation":
    case "UnionTypeAnnotation":
      break;
    default:
      return false;
  }
  if (flowTypeNeedsParens(frame)) return false;
  const parent = up.node;
  switch (parent.type) {
    case "ArrayTypeAnnotation":
      return true;
    case "IndexedAccessType":
    case "OptionalIndexedAccessType":
      return frame.name === "objectType";
    case "IntersectionTypeAnnotation":
    case "UnionTypeAnnotation":
      return frame.name !== parent.types.length - 1 || up.followed!;
    case "NullableTypeAnnotation":
      return up.followed!;
    case "TypeofTypeAnnotation":
      // `(a): typeof () => void => b` is fine.
      return up.followed === true;
    case "TypeAnnotation":
      // In `(a): (() => void) => b`, the arrow of the function follows.
      return (
        up.name === "returnType" &&
        up.parent?.node.type === "ArrowFunctionExpression" &&
        "=>"
      );
    default:
      return false;
  }
}

/**
 * Whether needsParens answers no for this value wherever it is in the tree,
 * which is so of anything that is not a node, of statements, and of
 * identifiers that are not also keywords.
 */
export function neverNeedsParens(value: any): boolean {
  if (value === null || typeof value !== "object") return true;
  const { type } = value;
  if (type === "Identifier") {
    return value.name !== "let" && value.name !== "async";
  }
  if (typeof type !== "string") return true;
  const kind = kinds.get(type);
  return kind !== undefined && kind.isStatement;
}

function isNode(value: any): boolean {
  if (value === null || typeof value !== "object") return false;
  return typeof value.type === "string" && kinds.has(value.type)
    ? true
    : n.Node.check(value) && (kindOf(value), true);
}

// TypeScript doesn't parse a conditional type directly after the `extends` of
// another one or of `infer A extends B`, nor in a function type there.
function deriveAfterExtends(frame: Frame, up: Frame): boolean {
  const parent = up.node;
  switch (parent.type) {
    case "TSConditionalType":
      return parent.extendsType === frame.node;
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
      return up.afterExtends!;
    default:
      return false;
  }
}

// In `A extends () => (infer U extends K) ? B : C`, the `?` would otherwise
// make `K ? B : C` the rest of a conditional type. That goes for the type a
// function type returns or asserts, and not for the types of its parameters.
function endsExtendsType(frame: Frame): boolean {
  for (let up = frame.parent; up; frame = up, up = up.parent) {
    switch (up.node.type) {
      case "TSConditionalType":
        // Directly after `extends`, TypeScript expects `infer U extends K`.
        return (
          up.node.extendsType === frame.node &&
          frame.node.type !== "TSInferType"
        );
      case "TSFunctionType":
      case "TSConstructorType":
        // The return type is called typeAnnotation in Babel 7.
        if (frame.hop !== "returnType" && frame.hop !== "typeAnnotation") {
          return false;
        }
        break;
      case "TSTypeAnnotation":
      case "TSTypePredicate":
        break;
      default:
        return false;
    }
  }
  return false;
}

// What firstInStatement answers for the nodes that begin with this one. Like
// inherit, this works down from the closest frame above that has the answer.
function getFirst(path: FastPathInstance, frame: Frame): First {
  if (frame.first === undefined) {
    // Frames say what is true of the tree. That a Flow type is being measured
    // for its first characters (see startOfChild) changes none of it.
    const wasFindingStart = findingStartOfFlowType;
    findingStartOfFlowType = false;
    try {
      const pending = [];
      let known = frame;
      while (known.first === undefined) {
        pending.push(known);
        known = known.parent!;
      }
      for (let i = pending.length - 1; i >= 0; --i) {
        setFirst(path, pending[i], pending[i].parent!);
      }
    } finally {
      findingStartOfFlowType = wasFindingStart;
    }
  }
  return frame.first!;
}

function setFirst(path: FastPathInstance, frame: Frame, up: Frame) {
  const { name } = frame;
  const parent = up.node;
  frame.first = First.No;
  switch (traitsOf(parent).role) {
    case Role.Block:
      if (up.name === "body" && name === 0) frame.first = First.Yes;
      return;
    case Role.ExpressionStatement:
      if (name === "expression") frame.first = First.Yes;
      return;
    case Role.ExportDefault:
      if (name === "declaration") {
        frame.first = First.ExportDefault;
        frame.firstTop = frame.node;
      }
      return;
    case Role.Assignment:
      if (name === "left") frame.first = First.Yes;
      return;
    case Role.Arrow:
      if (name === "body") frame.first = First.ArrowBody;
      return;
    case Role.Sequence:
      if (frame.hop !== "expressions" || name !== 0) return;
      break;
    case Role.Call:
      if (name !== "callee") return;
      break;
    case Role.TaggedTemplate:
      if (name !== "tag") return;
      break;
    case Role.Member:
      if (name !== "object") return;
      break;
    case Role.Chain:
      if (name !== "expression") return;
      break;
    case Role.Conditional:
      if (name !== "test") return;
      break;
    case Role.Binary:
      if (name !== "left") return;
      break;
    default:
      if (!isFirstOperand(parent, name)) return;
  }
  // The parent begins with this node, so the answer is that of the parent,
  // unless the parent gets parentheses: those come before its first operand,
  // as in `({} as T).x`.
  if (!up.parent) {
    frame.first = First.Yes;
  } else if (up.first !== First.No && !needsParensAt(path, up)) {
    frame.first = up.first;
    frame.firstTop = up.firstTop;
  }
}

// Whether the code of an expression starts with the operand that has the given
// name, as in `x++`, `x!`, `x as T` or `x<T>`.
function isFirstOperand(node: any, name: any) {
  switch (node.type) {
    case "UpdateExpression":
      return !node.prefix && name === "argument";
    case "BindExpression":
      return name === "object";
    case "TSNonNullExpression":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSInstantiationExpression":
      return name === "expression";
    default:
      return false;
  }
}

/**
 * Whether a decorated class expression needs parentheses, for the same reason
 * as `(class {}).a`. Others were never printed, and aren't needed.
 */
export function decoratedClassNeedsParens(path: FastPathInstance): boolean {
  const frame = path.frame();
  return (
    !!frame?.parent &&
    frame.node.type === "ClassExpression" &&
    (frame.parent.node.type === "Decorator" || isFirstInStatement(path, frame))
  );
}

/** Whether an expression would begin its statement, if it had no parentheses. */
export function isFirstInStatement(
  path: FastPathInstance,
  frame: Frame,
): boolean {
  const { node } = frame;
  switch (getFirst(path, frame)) {
    case First.Yes:
      return true;
    case First.ArrowBody:
      return n.ObjectExpression.check(node);
    case First.ExportDefault:
      // When the function or class is exported itself, that's fine, and an
      // object can come first here.
      return (
        frame.firstTop !== node &&
        !keepsParens(frame.firstTop) &&
        !n.ObjectExpression.check(node)
      );
    default:
      return false;
  }
}

// `async do {}` doesn't begin a block, so it needs no parentheses in
// `async do {}::a`. Nothing else to the left of this node can be another one, so
// going up from each takes no longer than visiting the tree.
function beginsBind(frame: Frame): boolean {
  for (let up = frame.parent; up; frame = up, up = up.parent) {
    if (!isLeftmost(up.node, frame.hop, frame.hopIndex)) return false;
    if (up.node.type === "BindExpression") return true;
  }
  return false;
}

// `for (let of` is reserved, as is `let` followed by `[` or a type operator at
// the start of a statement or `for` loop.
function isReadAsLetDeclaration(frame: Frame, parent: any): boolean {
  switch (getStart(frame)) {
    case Start.ForOfLeft:
      // Nothing that starts with `let` is allowed here.
      return true;
    case Start.ExpressionStatement:
    case Start.ForInit:
    case Start.ForInLeft:
      return (
        (parent.type === "MemberExpression" &&
          parent.computed === true &&
          !parent.optional &&
          frame.name === "object") ||
        parent.type === "TSAsExpression" ||
        parent.type === "TSSatisfiesExpression"
      );
    default:
      return false;
  }
}

// Does this `in` expression need parentheses only if it is in the head of a
// `for` loop and nothing around it has parentheses?
export function isRestrictedOnlyByForInit(path: FastPathInstance): boolean {
  const frame = path.frame();
  if (!frame || !frame.parent) return false;
  const { node } = frame;
  return (
    node.type === "BinaryExpression" &&
    node.operator === "in" &&
    !isLocal(frame)
  );
}

// frame.local, for the property that path.getName() or its array is in.
function isLocal(frame: Frame): boolean {
  return frame.field === frame.hop
    ? getLocal(frame)
    : isParenthesizedLocally(
        frame.node,
        frame.parent!.node,
        frame.field,
        frame.calls || undefined,
      );
}

// Is the first operator after this expression one of these? It can belong to
// an outer expression, as in `a == (x as T) | b`.
function isFollowedByOperator(frame: Frame, operators: string[]): boolean {
  const operator = getNextOperator(frame);
  return operator !== null && operators.includes(operator);
}

// The type in `x as T` absorbs a following `|` or `&`. If it ends with a name
// that has no type arguments, `<` begins them, and Babel takes `<=` for that as
// well.
const OPERATORS_IN_TYPES = ["|", "&"];
const OPERATORS_AFTER_TYPE_NAMES = ["|", "&", "<", "<<", "<="];
// Some versions of Babel or TypeScript, or Babel with JSX, don't take the `>` of
// `x<T>` for the end of type arguments before these.
const OPERATORS_NOT_AFTER_TYPE_ARGUMENTS = [
  "<",
  "<=",
  "<<",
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
    if (node && keepsParens(node)) return false;
  }
  return !!node;
}

// Whether the source of an expression ends with a `new` without `()`. This is
// remembered for all that end together, as they may all be printed separately.
const endsWithBareNew = new WeakMap<object, boolean>();

function getEndsWithBareNew(original: any): boolean {
  const { end } = original.loc;
  if (end.token === undefined) return false;
  const pending = [];
  let answer: boolean | undefined;
  for (let node = original; answer === undefined;) {
    if (node?.loc?.end.token !== end.token) {
      answer = false;
    } else if (node.type === "NewExpression") {
      answer = lacksArguments(node);
    } else {
      answer = endsWithBareNew.get(node);
      pending.push(node);
      node = node[RIGHTMOST_CHILD[node.type]];
    }
  }
  for (const node of pending) endsWithBareNew.set(node, answer);
  return answer;
}

// Returns the `new A` or `new A<T>` without `()` that the source of an
// expression ends with, unless it has been replaced since.
function getBareNewAtEnd(node: any): any {
  while (node?.original && node.type !== "NewExpression") {
    node = node[RIGHTMOST_CHILD[node.type]];
  }
  if (!node?.original) return null;
  // In `new new A<T>`, the inner one has the type arguments.
  while (
    !hasTypeArguments(node) &&
    node.callee.type === "NewExpression" &&
    node.callee.original &&
    lacksArguments(node.callee.original)
  ) {
    node = node.callee;
  }
  return node;
}

/**
 * Whether the source of a new expression looks like `new A` instead of
 * `new A()`.
 */
export function lacksArguments(node: any): boolean {
  if (node.arguments.length > 0 || !node.loc?.tokens || !node.callee.loc) {
    return false;
  }

  // The arguments come after the callee, so the `()` in `new new A()` belongs
  // to the inner expression.
  const [open, close] = node.loc.tokens
    .slice(node.callee.loc.end.token, node.loc.end.token)
    .filter((token: any) => !isCommentToken(token))
    .slice(-2);
  return open?.value !== "(" || close?.value !== ")";
}

/**
 * Whether an expression ends with a `new` whose source lacks `()`, and what
 * comes after it would become part of that, as in `a::new A` before `()`, or
 * would keep `<T>` from being its type arguments, as in `new A<T>` before `+ b`.
 */
export function endsWithUnsafeBareNew(path: FastPathInstance): boolean {
  const node = path.getValue();
  if (!getEndsWithBareNew(node.original)) return false;
  const next = getNextOperator(path.frame()!);
  if (
    next !== "(" &&
    next !== "{" &&
    !OPERATORS_NOT_AFTER_TYPE_ARGUMENTS.includes(next!)
  ) {
    return false;
  }
  const bareNew = getBareNewAtEnd(node);
  return !!bareNew && (next === "(" || hasTypeArguments(bareNew));
}

function endsWithTypeName(type: any): boolean {
  if (keepsParens(type)) {
    return false;
  }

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
    case "TSImportType":
    case "TSTypeQuery":
    case "TSTypeReference":
      return !hasTypeArguments(type);
    case "TSArrayType":
    case "TSIndexedAccessType":
    case "TSLiteralType":
    case "TSMappedType":
    case "TSParenthesizedType":
    case "TSTemplateLiteralType":
    case "TSThisType":
    case "TSTupleType":
    case "TSTypeLiteral":
      return false;
  }
  // Keywords such as `boolean` don't take type arguments.
  return !/^TS\w+Keyword$/.test(type.type);
}

// Whether there is a call anywhere in or under a node. `seen` remembers the
// answer for every node that was looked at, so that asking the same of the
// callee of each `new` in `new (new (new K())())()` looks at each node once.
function containsCall(node: any, seen: Map<any, boolean>): boolean {
  if (Array.isArray(node)) {
    return node.some((element) => containsCall(element, seen));
  }
  if (n.CallExpression.check(node)) return true;
  if (!n.Node.check(node)) return false;
  let result = seen.get(node);
  if (result === undefined) {
    result = types.someField(node, (_name: string, child: any) =>
      containsCall(child, seen),
    );
    seen.set(node, result);
  }
  return result;
}

// Parentheses that are not strictly required, but have always been printed.
function isParenthesizedByConvention(
  node: any,
  parent: any,
  name: any,
  seen?: Map<any, boolean>,
) {
  // The call could be anywhere, as in `new (a[b()])()`.
  if (parent.type === "NewExpression" && name === "callee") {
    return (
      node.type !== "ParenthesizedExpression" &&
      containsCall(node, seen || new Map())
    );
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

// TypeScript takes `<A extends B ? () => C : D>e` for an arrow function.
function hasFunctionBranch({ trueType, falseType }: any): boolean {
  return [trueType, falseType].some(
    (type) =>
      (type.type === "TSFunctionType" && !type.typeParameters) ||
      (type.type === "TSConditionalType" && hasFunctionBranch(type)),
  );
}

// `<<` is an operator in `class A extends B<<T>() => T> {}`, but not in calls or
// type references.
function startsAfterAngleBracket(node: any, frame: Frame) {
  if (node.type !== "TSFunctionType" || !node.typeParameters) return false;
  const up = frame.parent!;
  const parent = up.node;
  if (parent.type === "TSTypeAssertion") return true;
  if (parent.type !== "TSTypeParameterInstantiation" || frame.name !== 0) {
    return false;
  }
  switch (up.parent?.node.type) {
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

// `@a.b`, `@a.b()`, `@(a)` and `@(a)()` are decorators, but `@(a).b`, `@a?.b`
// and `@a?.()` are not.
function isDecoratorSyntax(node: any): boolean {
  if (node.type === "CallExpression") {
    const { callee } = node;
    if (node.optional) return false;
    if (
      // A decorated class only gets those that decoratedClassNeedsParens asks for.
      (keepsParens(callee) && !callee.decorators?.length) ||
      isParenthesizedLocally(callee, node, "callee")
    ) {
      return true;
    }
    node = callee;
  }
  if (node.type === "ParenthesizedExpression") return true;
  while (node.type === "MemberExpression" && !node.computed && !node.optional) {
    node = node.object;
    if (keepsParens(node)) return false;
  }
  return node.type === "Identifier";
}

function flowTypeNeedsParens(frame: Frame) {
  const { node, parent: up } = frame;
  if (!up) return false;
  const parent = up.node;
  const isIndexed =
    (parent.type === "IndexedAccessType" ||
      parent.type === "OptionalIndexedAccessType") &&
    frame.name === "objectType";

  // Only the first part of `typeof K[]` or `typeof K | L` belongs to `typeof`.
  if (parent.type === "TypeofTypeAnnotation") {
    switch (node.type) {
      case "ArrayTypeAnnotation":
      case "IndexedAccessType":
      case "IntersectionTypeAnnotation":
      case "NullableTypeAnnotation":
      case "OptionalIndexedAccessType":
      case "UnionTypeAnnotation":
        return true;
      default:
        return false;
    }
  }

  switch (node.type) {
    case "ArrayTypeAnnotation": {
      if (!isIndexed || parent.type !== "IndexedAccessType") return false;
      // `O?.['x'][]['y']` is one optional chain, unlike `(O?.['x'][])['y']`.
      // Only the outermost array of `K[][][]` is asked this.
      let { elementType } = node;
      while (elementType.type === "ArrayTypeAnnotation") {
        ({ elementType } = elementType);
      }
      return elementType.type === "OptionalIndexedAccessType";
    }
    case "OptionalIndexedAccessType":
      // `(O?.['x'])['y']` is distinct from `O?.['x']['y']`.
      return isIndexed && parent.type === "IndexedAccessType";
    case "NullableTypeAnnotation":
      return (
        isIndexed ||
        parent.type === "ArrayTypeAnnotation" ||
        (parent.type === "NullableTypeAnnotation" &&
          startsWhereTokensDiffer(up))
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
  // Nothing else has this copy: see FastPath#hold.
  parentPath.held = stack.length;
  return parentPath;
}

// A path that ends at the node of the frame, which is on the stack of `path`.
function pathAt(path: FastPathInstance, frame: Frame) {
  if (frame.depth === path.stack.length - 1) return path;
  const copy = path.copy();
  copy.stack.length = frame.depth + 1;
  // Nothing else has this copy: see FastPath#hold.
  copy.held = frame.depth + 1;
  return copy;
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
  return isArrowFunctionTypeAt(path.frame());
}

function isArrowFunctionTypeAt(frame: Frame | null) {
  const up = frame && frame.parent;
  const parent = up && up.node;
  return !(
    n.ObjectTypeCallProperty.check(parent) ||
    isObjectTypeMethod(parent) ||
    n.DeclareFunction.check(up?.parent?.parent?.node)
  );
}

// In the return type of an arrow function, Babel only takes `(A) => B` for a
// function type if it is within parentheses, a tuple or type arguments, unlike
// in `(a): { p: (A => B) } => a`. Otherwise `(A)` is a type of its own, and
// the arrow that follows belongs to the arrow function. If `oldPath` is
// given, types around it that have parentheses in the source keep them.
function isBareInArrowReturnType(
  path: FastPathInstance,
  frame: Frame,
  oldPath: FastPathInstance | null,
) {
  const { node } = frame;
  if (
    findingStartOfFlowType ||
    node.typeParameters ||
    !node.params.length ||
    node.params[0].name ||
    !isInArrowReturn(frame) ||
    oldPath?.hasParens() ||
    !isArrowFunctionTypeAt(frame)
  ) {
    return false;
  }
  if (!oldPath) return isBare(path, frame);

  // Parentheses around a type in between begin anew as well.
  for (let up = frame.parent!; ; up = up.parent!) {
    if (isArrowReturn(up)) return true;
    oldPath = oldPath && getParentPath(oldPath);
    if (oldPath?.hasParens() || needsParensAt(path, up)) return false;
  }
}

// Parentheses around a type in between begin anew. This works down from the
// closest frame that has the answer, so that nesting costs no recursion.
function isBare(path: FastPathInstance, frame: Frame): boolean {
  if (frame.bare === undefined) {
    const pending = [];
    let known = frame;
    while (known.bare === undefined) {
      pending.push(known);
      known = known.parent!;
    }
    for (let i = pending.length - 1; i >= 0; --i) {
      const up: Frame = pending[i].parent!;
      pending[i].bare =
        !!isInArrowReturn(pending[i]) &&
        (!!isArrowReturn(up) || (up.bare! && !needsParensAt(path, up)));
    }
  }
  return frame.bare!;
}

/**
 * Whether an arrow after a Flow type would belong to the end of it: `?(A) => B`
 * means `?((A) => B)`, and Babel reads `typeof (A) => B` in the same way.
 */
export function wouldTakeArrow(path: FastPathInstance): boolean {
  const { type } = path.getValue();
  if (type === "FunctionTypeAnnotation") return true;
  if (type !== "NullableTypeAnnotation" && type !== "TypeofTypeAnnotation") {
    return false;
  }
  return path.call(
    (path) =>
      wouldTakeArrow(path) ||
      path.needsParens() ||
      hasParensInSource(path.getValue()),
    type === "NullableTypeAnnotation" ? "typeAnnotation" : "argument",
  );
}

function hasParensInSource(node: any): boolean {
  const { loc } = node.original || node;
  if (!loc?.tokens) return false;
  const { tokens, start, end } = loc;
  return (
    tokens[indexOfTokenBefore(tokens, start.token)]?.value === "(" &&
    tokens[indexOfTokenAfter(tokens, end.token - 1)]?.value === ")"
  );
}

let findingStartOfFlowType = false;

// What the code of a Flow type begins with, apart from parentheses of its
// own: "(?" for `(?A)[]`, "[?" for `[?A]`, "<" for `<T>() => A`, and so on.
// Only the characters that are asked about below are told apart. "a" stands for
// any other type or name, "t" for `this`, "()" for a function type without
// parameters, and "(." for one that begins with `...`.
function startOfFlowType(path: FastPathInstance): string {
  const frame = path.frame()!;
  if (frame.flowStart === undefined)
    frame.flowStart = findStartOfFlowType(path);
  return frame.flowStart;
}

function findStartOfFlowType(path: FastPathInstance): string {
  const node = path.getValue();
  switch (node.type) {
    case "NullableTypeAnnotation":
      return "?" + startOfChild(path, "typeAnnotation")[0];
    case "TupleTypeAnnotation": {
      const name = node.types ? "types" : "elementTypes";
      if (!node[name]?.length) return "[]";
      const start = startOfChild(path, name, 0);
      return "[" + (start === "??" ? start : start[0]);
    }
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
      return lacksParensAroundParams(path.frame()) ? start : "(" + start[0];
    }
    case "ThisTypeAnnotation":
      return "t";
    default:
      return "a";
  }
}

function startOfChild(path: FastPathInstance, ...names: any[]): string {
  // Whether a function type is bare in a return type can depend on the
  // parentheses that are being decided here, so leave that out.
  const outermost = !findingStartOfFlowType;
  findingStartOfFlowType = true;
  // The child is asked about more than once: see FastPath#hold.
  const held = path.hold();
  try {
    return path.call(
      (childPath: FastPathInstance) =>
        childPath.needsParens()
          ? "(" + startOfFlowType(childPath)[0]
          : startOfFlowType(childPath),
      ...names,
    );
  } finally {
    path.held = held;
    if (outermost) findingStartOfFlowType = false;
  }
}

// A function type with an arrow can begin with any type in parentheses. After
// type parameters, its first parameter is like any other.
function isFirstParamOfArrow(param: Frame) {
  const functionType = param.parent;
  return (
    !!functionType &&
    functionType.node.params[0] === param.node &&
    !functionType.node.typeParameters &&
    isArrowFunctionTypeAt(functionType)
  );
}

// Whether a Flow function type is printed as `A => B`.
function lacksParensAroundParams(functionType: Frame | null) {
  return (
    !!functionType &&
    canOmitFunctionTypeParens(functionType.node) &&
    isArrowFunctionTypeAt(functionType) &&
    functionType.parent?.node.type !== "NullableTypeAnnotation"
  );
}

// Positions where the first characters of a Flow type would be taken for
// something else.
function startOfFlowTypeNeedsParens(path: FastPathInstance, frame: Frame) {
  const up = frame.parent;
  if (!up) return false;
  const parent = up.node;
  const { name } = frame;
  switch (parent.type) {
    case "ObjectTypeIndexer":
      // `{ [[A]]: B }` has an internal slot.
      return (
        name === "key" && !parent.id && flowStartAt(path, frame)[0] === "["
      );

    case "TypeParameterInstantiation": {
      // `f?.<<T>() => A>()` has a shift operator, as `implements A<<T>...`
      // and `interface A extends B<<T>...` have for Babel, which also takes
      // `new A<<T>() => B>()` for `(new A<...>)()`.
      const owner = up.parent?.node;
      return (
        name === 0 &&
        (owner?.type === "ClassImplements" ||
          owner?.type === "InterfaceExtends" ||
          owner?.type === "NewExpression" ||
          // ESTree has a CallExpression for `f?.()`.
          (/^(Optional)?CallExpression$/.test(owner?.type) &&
            owner.optional === true)) &&
        flowStartAt(path, frame)[0] === "<"
      );
    }

    case "DeclareExportDeclaration":
      // Babel takes `<` for the start of a JSX element here.
      return name === "declaration" && flowStartAt(path, frame)[0] === "<";

    case "FunctionTypeParam": {
      if (name !== "typeAnnotation" || parent.name) return false;
      // Ask this first: finding the start of a type looks at all the types it
      // begins with, and function types nest in their first parameters.
      if (isFirstParamOfArrow(up)) return false;
      const start = flowStartAt(path, frame);
      const isDeclared =
        up.parent?.parent?.parent?.parent?.node.type === "DeclareFunction";
      // `(?A)[]` and `[?A]` look like a parameter with a name: `(a?: A)`.
      return (
        start === "(?" ||
        start === "[?" ||
        (start === "[??" && !isDeclared) ||
        (start[0] === "t" && isTakenForThisParam(up)) ||
        (start[0] === "<" && isDeclared)
      );
    }

    default:
      return false;
  }
}

// If the list of parameters begins with `this`, Babel takes it for the one that
// declares the type of `this`, even without a colon. In `(A, this) => B`, it
// has read `(A` as a type by the time it sees the comma, and begins there.
function isTakenForThisParam(param: Frame) {
  const functionType = param.parent;
  if (!functionType || param.field !== "params") return false;
  const { params, typeParameters } = functionType.node;
  return (
    param.name ===
    (!typeParameters && !params[0].name && isArrowFunctionTypeAt(functionType)
      ? 1
      : 0)
  );
}

function flowStartAt(path: FastPathInstance, frame: Frame): string {
  return frame.flowStart === undefined
    ? startOfFlowType(pathAt(path, frame))
    : frame.flowStart;
}

// `(A, (?B)) => C` has a parameter with a name that is missing, so a nullable
// type that is a parameter itself needs a second pair of parentheses.
export function needsTwoPairsOfParens(path: FastPathInstance) {
  const frame = path.frame();
  const up = frame && frame.parent;
  return (
    !!up &&
    up.node.type === "FunctionTypeParam" &&
    !up.node.name &&
    frame.name === "typeAnnotation" &&
    flowStartAt(path, frame)[0] === "?" &&
    !isFirstParamOfArrow(up)
  );
}

// Not every parser needs the parentheses that the start of a Flow type calls
// for: Flow's own takes `implements A<<T>() => B>`, and `(a = b: T)`, which is
// not a type, but the same goes for it. This returns true if the source of the
// node had none in the same kind of place, so that it can be kept.
export function wasParsedWithoutParensAtStart(
  path: FastPathInstance,
  oldPath: FastPathInstance,
) {
  const reason = reasonForParensAtStart(path);
  return (
    reason !== null &&
    reason === reasonForParensAtStart(oldPath) &&
    !hadParensAroundParam(path.frame()!.parent, oldPath)
  );
}

// If only a parameter is reused, the parentheses around its type are not part
// of its source, and oldPath.hasParens() can't tell them from those of the list.
export function hadParensAroundParam(
  param: Frame | null,
  oldPath: FastPathInstance,
) {
  if (param?.node.type !== "FunctionTypeParam" || param.node.name) return false;
  const { loc } = oldPath.getValue();
  if (!loc?.tokens) return false;
  const open = indexOfTokenBefore(loc.tokens, loc.start.token);
  if (loc.tokens[open]?.value !== "(") return false;
  // These can be those of the list of parameters, which come after a name.
  const before = loc.tokens[indexOfTokenBefore(loc.tokens, open)]?.value;
  return (
    before === "(" ||
    before === "..." ||
    (before === "," &&
      (param.field !== "params" ||
        param.name > 0 ||
        isArrowFunctionTypeAt(param.parent)))
  );
}

/**
 * Whether the source of a Flow type begins with parentheses that aren't
 * needed, as in `(?A) | B`, so that it would be misread as a parameter.
 */
export function startsWithParamName(path: FastPathInstance): boolean {
  const frame = path.frame();
  const up = frame && frame.parent;
  if (up?.node.type !== "FunctionTypeParam" || up.node.name) return false;
  if (frame!.isGrouped || up.isGrouped) return false;
  const { loc } = frame!.node.original || {};
  if (!loc?.tokens || loc.tokens[loc.start.token]?.value !== "(") return false;
  const next = loc.tokens[indexOfTokenAfter(loc.tokens, loc.start.token)];
  return (
    next?.value === "?" &&
    !isFirstParamOfArrow(up) &&
    flowStartAt(path, frame!)[0] !== "("
  );
}

function reasonForParensAtStart(path: FastPathInstance): string | null {
  const frame = path.frame();
  const up = frame && frame.parent;
  if (!up) return null;
  const { node } = frame;
  const parent = up.node;
  if (node.type === "AssignmentExpression") {
    return parent.type === "TypeCastExpression" ? parent.type : null;
  }
  if (startOfFlowTypeNeedsParens(path, frame)) {
    return parent.type + flowStartAt(path, frame);
  }
  // Babel reads `typeof (A) => B` as `typeof ((A) => B)`.
  if (
    node.type === "FunctionTypeAnnotation" &&
    parent.type === "TypeofTypeAnnotation"
  ) {
    return parent.type;
  }
  return node.type === "NullableTypeAnnotation" &&
    parent.type === "NullableTypeAnnotation" &&
    startsWhereTokensDiffer(up)
    ? "??"
    : null;
}

// Whether a Flow function type needs parentheses: at its start, as the return
// type of an arrow function, or because something follows it (see isFollowed).
// If `oldPath` is given, types around it that have parentheses in the source
// keep them.
export function functionTypeNeedsParens(
  path: FastPathInstance,
  oldPath: FastPathInstance | null = null,
) {
  return functionTypeNeedsParensAt(path, path.frame()!, oldPath);
}

function functionTypeNeedsParensAt(
  path: FastPathInstance,
  frame: Frame,
  oldPath: FastPathInstance | null,
) {
  if (
    startOfFlowTypeNeedsParens(path, frame) ||
    // `typeof A => B` means `(typeof A) => B`.
    (frame.parent?.node.type === "TypeofTypeAnnotation" &&
      canOmitFunctionTypeParens(frame.node)) ||
    (isBareInArrowReturnType(path, frame, oldPath) &&
      // Flow's own parser takes most of these as they are.
      !(
        oldPath?.getValue().type === "FunctionTypeAnnotation" &&
        isBareInArrowReturnType(oldPath, oldPath.frame()!, oldPath)
      ))
  ) {
    return true;
  }
  if (!oldPath) return !!isFollowed(frame);

  let isInTypeof = false;
  for (;;) {
    const up = frame.parent;
    if (!up || oldPath?.hasParens() || flowTypeNeedsParens(frame)) {
      return false;
    }
    const parent = up.node;
    switch (parent.type) {
      case "ArrayTypeAnnotation":
        return true;
      case "IndexedAccessType":
      case "OptionalIndexedAccessType":
        return frame.name === "objectType";
      case "IntersectionTypeAnnotation":
      case "UnionTypeAnnotation":
        if (frame.name !== parent.types.length - 1) return true;
        break;
      case "NullableTypeAnnotation":
        break;
      case "TypeofTypeAnnotation":
        isInTypeof = true;
        break;
      case "TypeAnnotation":
        return (
          !isInTypeof &&
          up.name === "returnType" &&
          up.parent?.node.type === "ArrowFunctionExpression"
        );
      default:
        return false;
    }
    frame = up;
    oldPath = oldPath && getParentPath(oldPath);
  }
}

// The four kinds of expression that begin a declaration, block or loop at the
// start of a statement.
export function cannotBeFirstInStatement(node: any): boolean {
  switch (node?.type) {
    case "ClassExpression":
    case "DoExpression":
    case "FunctionExpression":
    case "ObjectExpression":
      return true;
    default:
      return false;
  }
}

/**
 * What path.needsParens answers for the node of a frame on the stack of
 * `path`. See FastPath#needsParens for the arguments.
 */
export function needsParensAt(
  path: FastPathInstance,
  frame: Frame,
  assumeExpressionContext?: boolean,
): boolean {
  const { node } = frame;
  // The answer is remembered unless these arguments or the measuring of a
  // Flow type (see startOfChild) could change it.
  if (
    findingStartOfFlowType ||
    (assumeExpressionContext && cannotBeFirstInStatement(node))
  ) {
    return findNeedsParens(path, frame, assumeExpressionContext);
  }
  if (frame.parens === undefined) {
    frame.parens = findNeedsParens(path, frame, false);
  }
  return frame.parens;
}

function findNeedsParens(
  path: FastPathInstance,
  frame: Frame,
  assumeExpressionContext: boolean | undefined,
): boolean {
  const { node } = frame;
  const parent = frame.parent && frame.parent.node;

  // These parentheses have a node of their own.
  if (parent && parent.type === "ParenthesizedExpression") {
    return false;
  }

  // Identifiers need parentheses only where they would be read as keywords,
  // even if they had parentheses originally.
  if (node.type === "Identifier") {
    return grammarRequiresParens(path, frame, assumeExpressionContext);
  }

  // This needs to come before `if (!parent) { return false }` because
  // an object destructuring assignment requires parens for
  // correctness even when it's the topmost expression.
  if (
    node.type === "AssignmentExpression" &&
    node.left.type === "ObjectPattern"
  ) {
    return true;
  }

  // Only statements don't need parentheses.
  if (kindOf(node).isStatement) {
    return false;
  }

  // Parentheses around the child of a JSX element or fragment are text, and
  // around the value of a JSX attribute they are a SyntaxError.
  if (
    parent &&
    (parent.type === "JSXElement" ||
      parent.type === "JSXFragment" ||
      parent.type === "JSXAttribute")
  ) {
    return false;
  }

  // The printer always prints the parentheses of a Flow type cast, which Babel
  // marks as extra. Only its source can be without them, see fixTypeCast.
  if (
    node.extra?.parenthesized &&
    (node.type !== "TypeCastExpression" || isCastWithoutParens(node))
  ) {
    return true;
  }

  if (!parent) return false;

  return grammarRequiresParens(path, frame, assumeExpressionContext);
}

// Returns true if printing node without parentheses in this position would
// produce a syntax error or a different AST.
function grammarRequiresParens(
  path: FastPathInstance,
  frame: Frame,
  assumeExpressionContext?: boolean,
): boolean {
  const { node, name } = frame;
  if (!frame.parent) return false;
  const parent = frame.parent.node;

  // Identifiers never bind too loosely, but can be mistaken for keywords.
  if (node.type === "Identifier") {
    // `for (async of` is reserved.
    if (node.name === "async") {
      return (
        parent.type === "ForOfStatement" && name === "left" && !parent.await
      );
    }
    return node.name === "let" && isReadAsLetDeclaration(frame, parent);
  }

  // Flow types. TypeScript has TSParenthesizedType nodes instead.
  if (startOfFlowTypeNeedsParens(path, frame)) return true;
  switch (node.type) {
    case "FunctionTypeAnnotation":
      return functionTypeNeedsParensAt(path, frame, null);
    case "ArrayTypeAnnotation":
    case "IndexedAccessType":
    case "IntersectionTypeAnnotation":
    case "NullableTypeAnnotation":
    case "OptionalIndexedAccessType":
    case "UnionTypeAnnotation":
      return flowTypeNeedsParens(frame);
  }

  if (kindOf(node).isTSType) {
    return (
      typeLevel(node) < requiredTypeLevel(parent, frame.field) ||
      (node.type === "TSConditionalType" && isAfterExtends(frame)) ||
      (node.type === "TSInferType" &&
        !!node.typeParameter.constraint &&
        endsExtendsType(frame)) ||
      (node.type === "TSConditionalType" &&
        parent.type === "TSTypeAssertion" &&
        hasFunctionBranch(node)) ||
      startsAfterAngleBracket(node, frame)
    );
  }

  // After `@` or `extends`, `module` is a name. ast-types doesn't count module
  // blocks as expressions.
  if (node.type === "ModuleExpression") {
    return parent.type === "Decorator" || getStart(frame) === Start.Superclass;
  }

  if (!kindOf(node).isExpression) return false;

  if (parent.type === "Decorator") return !isDecoratorSyntax(node);

  if (isLocal(frame)) return true;

  // `<a /> < b` and `c + <a /> < b` have two JSX elements side by side.
  if (
    parent.type === "BinaryExpression" &&
    parent.operator === "<" &&
    name === "left" &&
    endsWithJSX(node)
  ) {
    return true;
  }

  // `class A extends <a /><T> {}` has two JSX elements as well.
  if (
    name === "superClass" &&
    (parent.superTypeParameters || parent.superTypeArguments) &&
    endsWithJSX(node)
  ) {
    return true;
  }

  // In `class A extends (b::c<T>) {}`, the class would take the `<T>`.
  if (
    name === "superClass" &&
    (node.type === "TSInstantiationExpression"
      ? parent.superTypeParameters || parent.superTypeArguments
      : endsWithInstantiation(node))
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
          frame,
          endsWithTypeName(node.typeAnnotation)
            ? OPERATORS_AFTER_TYPE_NAMES
            : OPERATORS_IN_TYPES,
        ) ||
        // In `a + x as T * y`, `a + x` comes first, so `(x as T)` needs them.
        (isTypeBeforeTighterOperator(node, parent, name) &&
          isReadTooSoon(frame))
      );

    case "TSInstantiationExpression":
      return isFollowedByOperator(frame, OPERATORS_NOT_AFTER_TYPE_ARGUMENTS);

    // `1.p` is a syntax error.
    case "Literal":
    case "NumericLiteral":
      return (
        parent.type === "MemberExpression" &&
        name === "object" &&
        (node.type === "NumericLiteral" || typeof node.value === "number")
      );

    case "BinaryExpression":
      return (
        (node.operator === "in" && isParentInForInit(frame)) ||
        // The body of a Hack pipeline takes in everything that follows.
        (node.operator === "|>" &&
          parent.type === "ConditionalExpression" &&
          name === "test" &&
          usesTopic(node.right))
      );

    // The minimal pipeline proposal rejects `a |> await b << c`.
    case "AwaitExpression":
      // In the F# proposal, it has no argument.
      return !!node.argument && getStart(frame) === Start.PipelineBody;

    // Babel takes the `?` in `(a ? ::b.c : d)` for that of a parameter.
    case "BindExpression":
      return !node.object && getStart(frame) === Start.Consequent;

    // At the start of a statement, `throw a + b` throws the sum.
    case "UnaryExpression":
      return (
        node.operator === "throw" &&
        parent.type !== "ExpressionStatement" &&
        getStart(frame) === Start.ExpressionStatement
      );

    // Babel doesn't take `(a = b: T)`, unlike Flow's own parser.
    case "AssignmentExpression":
      return parent.type === "TypeCastExpression" && name === "expression";

    // These begin a declaration, block or loop at the start of a statement.
    case "ClassExpression":
    case "DoExpression":
    case "FunctionExpression":
    case "ObjectExpression":
      return (
        !assumeExpressionContext &&
        isFirstInStatement(path, frame) &&
        !(node.type === "DoExpression" && node.async && beginsBind(frame))
      );
  }

  return false;
}

// Whether the body of a pipeline refers to its topic, as in `a |> f(#)`. The
// topic of a pipeline within it is another one, so this looks at each node of
// nested pipelines once.
function usesTopic(node: any): boolean {
  if (Array.isArray(node)) return node.some(usesTopic);
  if (!isNode(node)) return false;
  if (node.type === "TopicReference") return true;
  if (node.type === "BinaryExpression" && node.operator === "|>") {
    return usesTopic(node.left);
  }
  return types.someField(node, (_name: string, child: any) => usesTopic(child));
}

function endsWithJSX(node: any): boolean {
  while (node.type !== "JSXElement" && node.type !== "JSXFragment") {
    const name = RIGHTMOST_CHILD[node.type];
    const child = name && node[name];
    // `c + (() => <a />)` ends with a parenthesis instead.
    if (
      !child ||
      keepsParens(child) ||
      isParenthesizedLocally(child, node, name)
    ) {
      return false;
    }
    node = child;
  }
  return true;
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
