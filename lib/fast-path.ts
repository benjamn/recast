import invariant from "tiny-invariant";
import * as types from "ast-types";
import {
  grammarRequiresParens,
  kindOf,
  parentOwnsParens,
  isObjectTypeMethod,
} from "./precedence";
import * as util from "./util";

const n = types.namedTypes;
type Node = types.namedTypes.Node;

type PathName = string | number;

export interface FastPathInstance {
  stack: any[];
  copy(): FastPathInstance;
  getName(): PathName | null;
  getValue(): any;
  valueIsDuplicate(): boolean;
  getNode(count?: number): any;
  getParentNode(count?: number): any;
  getRootValue(): any;
  call<T>(callback: (path: FastPathInstance) => T, ...names: PathName[]): T;
  each(callback: (path: FastPathInstance) => void, ...names: PathName[]): void;
  map<T>(
    callback: (path: FastPathInstance, index: number) => T,
    ...names: PathName[]
  ): T[];
  hasParens(): boolean;
  hasGroupingParens(): boolean;
  getPrevToken(node?: Node | null): util.Token | null;
  getNextToken(node?: Node | null): util.Token | null;
  needsParens(
    assumeExpressionContext?: boolean,
    mayReuseSource?: boolean,
  ): boolean;
  canBeFirstInStatement(): boolean;
  firstInStatement(): boolean;
}

interface FastPathConstructor {
  new (value: unknown): FastPathInstance;
  from(obj: any): FastPathInstance;
}

const FastPath = function FastPath(this: FastPathInstance, value: unknown) {
  invariant(this instanceof FastPath);
  this.stack = [value];
} as unknown as FastPathConstructor;

const FPp: FastPathInstance = FastPath.prototype;

// Static convenience function for coercing a value to a FastPath.
FastPath.from = function (obj) {
  if (obj instanceof FastPath) {
    // Return a defensive copy of any existing FastPath instances.
    return obj.copy();
  }

  if (obj instanceof types.NodePath) {
    // For backwards compatibility, unroll NodePath instances into
    // lightweight FastPath [..., name, value] stacks.
    const copy = Object.create(FastPath.prototype);
    const stack = [obj.value];
    for (let pp; (pp = obj.parentPath); obj = pp)
      stack.push(obj.name, pp.value);
    copy.stack = stack.reverse();
    return copy;
  }

  // Otherwise use obj as the value of the new FastPath instance.
  return new FastPath(obj);
};

FPp.copy = function copy() {
  const copy = Object.create(FastPath.prototype);
  copy.stack = this.stack.slice(0);
  return copy;
};

// The name of the current property is always the penultimate element of
// this.stack, and always a String.
FPp.getName = function getName() {
  const s = this.stack;
  const len = s.length;
  if (len > 1) {
    return s[len - 2];
  }
  // Since the name is always a string, null is a safe sentinel value to
  // return if we do not know the name of the (root) value.
  return null;
};

// The value of the current property is always the final element of
// this.stack.
FPp.getValue = function getValue() {
  const s = this.stack;
  return s[s.length - 1];
};

FPp.valueIsDuplicate = function () {
  const s = this.stack;
  const valueIndex = s.length - 1;
  const value = s[valueIndex];
  // Every other entry is a property name, which can't be the same as a node.
  for (let i = valueIndex - 2; i >= 0; i -= 2) {
    if (s[i] === value) return true;
  }
  return false;
};

function getNodeHelper(path: FastPathInstance, count: number) {
  const s = path.stack;

  for (let i = s.length - 1; i >= 0; i -= 2) {
    const value = s[i];
    if (n.Node.check(value) && --count < 0) {
      return value;
    }
  }

  return null;
}

FPp.getNode = function getNode(count = 0) {
  return getNodeHelper(this, ~~count);
};

FPp.getParentNode = function getParentNode(count = 0) {
  return getNodeHelper(this, ~~count + 1);
};

// The length of the stack can be either even or odd, depending on whether
// or not we have a name for the root value. The difference between the
// index of the root value and the index of the final value is always
// even, though, which allows us to return the root value in constant time
// (i.e. without iterating backwards through the stack).
FPp.getRootValue = function getRootValue() {
  const s = this.stack;
  if (s.length % 2 === 0) {
    return s[1];
  }
  return s[0];
};

// Temporarily push properties named by string arguments given after the
// callback function onto this.stack, then call the callback with a
// reference to this (modified) FastPath object. Note that the stack will
// be restored to its original state after the callback is finished, so it
// is probably a mistake to retain a reference to the path.
FPp.call = function call(callback /*, name1, name2, ... */) {
  const s = this.stack;
  const origLen = s.length;
  let value = s[origLen - 1];
  const argc = arguments.length;
  for (let i = 1; i < argc; ++i) {
    const name = arguments[i];
    value = value[name];
    s.push(name, value);
  }
  const result = callback(this);
  s.length = origLen;
  return result;
};

// Similar to FastPath.prototype.call, except that the value obtained by
// accessing this.getValue()[name1][name2]... should be array-like. The
// callback will be called with a reference to this path object for each
// element of the array.
FPp.each = function each(callback /*, name1, name2, ... */) {
  const s = this.stack;
  const origLen = s.length;
  let value = s[origLen - 1];
  const argc = arguments.length;

  for (let i = 1; i < argc; ++i) {
    const name = arguments[i];
    value = value[name];
    s.push(name, value);
  }

  for (let i = 0; i < value.length; ++i) {
    if (i in value) {
      s.push(i, value[i]);
      // If the callback needs to know the value of i, call
      // path.getName(), assuming path is the parameter name.
      callback(this);
      s.length -= 2;
    }
  }

  s.length = origLen;
};

// Similar to FastPath.prototype.each, except that the results of the
// callback function invocations are stored in an array and returned at
// the end of the iteration.
FPp.map = function map(callback /*, name1, name2, ... */) {
  const s = this.stack;
  const origLen = s.length;
  let value = s[origLen - 1];
  const argc = arguments.length;

  for (let i = 1; i < argc; ++i) {
    const name = arguments[i];
    value = value[name];
    s.push(name, value);
  }

  const result = new Array(value.length);

  for (let i = 0; i < value.length; ++i) {
    if (i in value) {
      s.push(i, value[i]);
      result[i] = callback(this, i);
      s.length -= 2;
    }
  }

  s.length = origLen;

  return result;
};

// Returns true if the node at the tip of the path is wrapped with
// parentheses, OR if the only reason the node needed parentheses was that
// it couldn't be the first expression in the enclosing statement (see
// FastPath#canBeFirstInStatement), and it has an opening `(` character.
// For example, the FunctionExpression in `(function(){}())` appears to
// need parentheses only because it's the first expression in the AST, but
// since it happens to be preceded by a `(` (which is not apparent from
// the AST but can be determined using FastPath#getPrevToken), there is no
// ambiguity about how to parse it, so it counts as having parentheses,
// even though it is not immediately followed by a `)`.
FPp.hasParens = function () {
  const node = this.getNode();

  const prevToken = this.getPrevToken(node);
  if (!prevToken) {
    return false;
  }

  const nextToken = this.getNextToken(node);
  if (!nextToken) {
    return false;
  }

  if (prevToken.value === "(") {
    if (nextToken.value === ")") {
      // If the node preceded by a `(` token and followed by a `)` token,
      // then of course it has parentheses.
      return !isFlowMethodParameterList(this, prevToken);
    }

    // If this is one of the few Expression types that can't come first in
    // the enclosing statement because of parsing ambiguities (namely,
    // FunctionExpression, ObjectExpression, ClassExpression, and DoExpression) and
    // this.firstInStatement() returns true, and the node would not need
    // parentheses in an expression context because this.needsParens(true)
    // returns false, then it just needs an opening parenthesis to resolve
    // the parsing ambiguity that made it appear to need parentheses.
    const justNeedsOpeningParen =
      !this.canBeFirstInStatement() &&
      this.firstInStatement() &&
      !this.needsParens(true);

    if (justNeedsOpeningParen) {
      return true;
    }
  }

  return false;
};

// In `{ m(A): B }` and `declare function f(A): B`, the parentheses around `A`
// are those of the parameter list. Unlike those of `(A) => B`, they never
// group a type, so `A` has none of its own.
function isFlowMethodParameterList(path: FastPathInstance, openingToken: any) {
  // The path is that of the parameter or of its type, which begin together.
  const depth = path.getNode().type === "FunctionTypeParam" ? 0 : 1;
  const param = depth ? path.getParentNode() : path.getNode();
  if (param?.type !== "FunctionTypeParam" || param.name) return false;
  const functionType = path.getParentNode(depth);
  const owner = path.getParentNode(depth + 1);
  if (
    functionType?.type !== "FunctionTypeAnnotation" ||
    functionType.params[0] !== param ||
    !(
      n.ObjectTypeCallProperty.check(owner) ||
      isObjectTypeMethod(owner) ||
      n.DeclareFunction.check(path.getParentNode(depth + 3))
    )
  ) {
    return false;
  }
  const { loc, typeParameters } = functionType;
  const index = typeParameters?.loc
    ? typeParameters.loc.end?.token
    : loc?.start?.token;
  return !loc?.tokens || loc.tokens[index] === openingToken;
}

// Like hasParens, but ignores parentheses that belong to the syntax of the
// parent, such as those in `f(x)` and `if (x)`.
FPp.hasGroupingParens = function () {
  const node = this.getNode();
  const prev = this.getPrevToken(node);
  const next = this.getNextToken(node);
  if (!prev || !next || prev.value !== "(" || next.value !== ")") return false;
  if (isFlowMethodParameterList(this, prev)) return false;
  const name = this.getName();
  const field =
    typeof name === "number" ? this.stack[this.stack.length - 4] : name;
  return !parentOwnsParens(this.getParentNode(), field);
};

FPp.getPrevToken = function (node) {
  node = node || this.getNode();
  const loc = node && (node.loc as util.TokenizedLoc | null | undefined);
  const tokens = loc && loc.tokens;
  if (tokens && loc.start.token > 0) {
    let index = loc.start.token - 1;
    // Comments are not syntax. Skip them so that a comment between a node and
    // its opening parenthesis does not hide the parenthesis from hasParens.
    while (index > 0 && util.isCommentToken(tokens[index])) {
      index--;
    }
    const token = tokens[index];
    if (token && !util.isCommentToken(token)) {
      // Do not return tokens that fall outside the root subtree.
      const rootLoc = this.getRootValue().loc;
      if (util.comparePos(rootLoc.start, token.loc.start) <= 0) {
        return token;
      }
    }
  }
  return null;
};

FPp.getNextToken = function (node) {
  node = node || this.getNode();
  const loc = node && (node.loc as util.TokenizedLoc | null | undefined);
  const tokens = loc && loc.tokens;
  if (tokens && loc.end.token < tokens.length) {
    let index = loc.end.token;
    while (index < tokens.length - 1 && util.isCommentToken(tokens[index])) {
      index++;
    }
    const token = tokens[index];
    if (token && !util.isCommentToken(token)) {
      // Do not return tokens that fall outside the root subtree.
      const rootLoc = this.getRootValue().loc;
      if (util.comparePos(token.loc.end, rootLoc.end) <= 0) {
        return token;
      }
    }
  }
  return null;
};

// Inspired by require("ast-types").NodePath.prototype.needsParens, but
// more efficient because we're iterating backwards through a stack.
// Pass false for mayReuseSource if the node is printed from scratch, not from
// its original source.
FPp.needsParens = function (assumeExpressionContext, mayReuseSource) {
  const node = this.getNode();

  // If the value of this path is some child of a Node and not a Node
  // itself, then it doesn't need parentheses. Only Node objects (in fact,
  // only Expression nodes) need parentheses.
  if (this.getValue() !== node) {
    return false;
  }

  const parent = this.getParentNode();

  // These parentheses have a node of their own.
  if (parent && parent.type === "ParenthesizedExpression") {
    return false;
  }

  // Identifiers need parentheses only where they would be read as keywords,
  // even if they had parentheses originally.
  if (node.type === "Identifier") {
    return grammarRequiresParens(this, parent, assumeExpressionContext);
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

  if (node.extra && node.extra.parenthesized) {
    return true;
  }

  if (!parent) return false;

  return grammarRequiresParens(
    this,
    parent,
    assumeExpressionContext,
    mayReuseSource,
  );
};

function isBinary(node: unknown) {
  return n.BinaryExpression.check(node) || n.LogicalExpression.check(node);
}

// @ts-ignore 'isUnaryLike' is declared but its value is never read. [6133]
function isUnaryLike(node: unknown) {
  return (
    n.UnaryExpression.check(node) ||
    // I considered making SpreadElement and SpreadProperty subtypes of
    // UnaryExpression, but they're not really Expression nodes.
    (n.SpreadElement && n.SpreadElement.check(node)) ||
    (n.SpreadProperty && n.SpreadProperty.check(node))
  );
}

FPp.canBeFirstInStatement = function () {
  const node = this.getNode();

  if (n.FunctionExpression.check(node)) {
    return false;
  }

  if (n.ObjectExpression.check(node)) {
    return false;
  }

  if (n.ClassExpression.check(node)) {
    return false;
  }

  if (n.DoExpression.check(node)) {
    return false;
  }

  return true;
};

FPp.firstInStatement = function () {
  const s = this.stack;
  let parentName, parent;
  let childName, child;
  let childPath;
  let parentIndex = s.length - 1;

  for (let i = s.length - 1; i >= 0; i -= 2) {
    if (n.Node.check(s[i])) {
      childName = parentName;
      child = parent;
      parentName = s[i - 1];
      parent = s[i];

      // The parentheses around an expression come before its first operand, as
      // in `({} as T).x`.
      if (child && child !== this.getNode()) {
        // One copy is enough, because the way up only shortens it.
        childPath = childPath || this.copy();
        childPath.stack.length = parentIndex + 1;
        if (childPath.needsParens()) {
          return false;
        }
      }
      parentIndex = i;
    }

    if (!parent || !child) {
      continue;
    }

    if (
      n.BlockStatement.check(parent) &&
      parentName === "body" &&
      childName === 0
    ) {
      invariant(parent.body[0] === child);
      return true;
    }

    if (n.ExpressionStatement.check(parent) && childName === "expression") {
      invariant(parent.expression === child);
      return true;
    }

    if (
      n.ExportDefaultDeclaration.check(parent) &&
      childName === "declaration"
    ) {
      invariant(parent.declaration === child);
      // A function or class at the start of an expression would be parsed as a
      // declaration, unless the expression is already in parentheses. When it
      // is exported itself, that's fine. An object can come first here.
      const node = this.getNode();
      return (
        child !== node &&
        !child.extra?.parenthesized &&
        !n.ObjectExpression.check(node)
      );
    }

    if (n.AssignmentExpression.check(parent) && childName === "left") {
      invariant(parent.left === child);
      return true;
    }

    if (n.ArrowFunctionExpression.check(parent) && childName === "body") {
      invariant(parent.body === child);
      // A leading brace starts a block here. Function and class expressions
      // can begin a concise body without parentheses.
      return n.ObjectExpression.check(this.getNode());
    }

    // s[i + 1] and s[i + 2] represent the array between the parent
    // SequenceExpression node and its child nodes
    if (
      n.SequenceExpression.check(parent) &&
      s[i + 1] === "expressions" &&
      childName === 0
    ) {
      invariant(parent.expressions[0] === child);
      continue;
    }

    if (n.CallExpression.check(parent) && childName === "callee") {
      invariant(parent.callee === child);
      continue;
    }

    if (n.TaggedTemplateExpression.check(parent) && childName === "tag") {
      invariant(parent.tag === child);
      continue;
    }

    if (n.MemberExpression.check(parent) && childName === "object") {
      invariant(parent.object === child);
      continue;
    }

    if (n.ChainExpression.check(parent) && childName === "expression") {
      invariant(parent.expression === child);
      continue;
    }

    if (n.ConditionalExpression.check(parent) && childName === "test") {
      invariant(parent.test === child);
      continue;
    }

    if (isBinary(parent) && childName === "left") {
      invariant(parent.left === child);
      continue;
    }

    if (isFirstOperand(parent, childName)) {
      continue;
    }

    return false;
  }

  return true;
};

// Whether the code of an expression starts with the operand that has the given
// name, as in `x++`, `x!`, `x as T` or `x<T>`.
function isFirstOperand(node: any, name: any) {
  switch (node.type) {
    case "UpdateExpression":
      return !node.prefix && name === "argument";
    case "TSNonNullExpression":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSInstantiationExpression":
      return name === "expression";
    default:
      return false;
  }
}

export default FastPath;
