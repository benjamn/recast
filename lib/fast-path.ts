import invariant from "tiny-invariant";
import * as types from "ast-types";
import {
  frameOf,
  isFirstInStatement,
  isObjectTypeMethod,
  needsParensAt,
  neverNeedsParens,
  parentOwnsParens,
} from "./precedence";
import type { Frame } from "./precedence";
import * as util from "./util";

const n = types.namedTypes;
type Node = types.namedTypes.Node;

type PathName = string | number;

export interface FastPathInstance {
  stack: any[];
  /**
   * What is known about the nodes on the stack, by their index in it; see
   * Frame in ./precedence. Use push to add to the stack by hand.
   */
  topFrame: Frame | null;
  staleFrom: number;
  printing: number;
  /** The frame of the node that getNode() returns, if there is one. */
  frame(): Frame | null;
  dropFramesFrom(length: number): void;
  startPrinting(): number;
  push(name: PathName, value: unknown): void;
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

// No frame is this deep.
const NOWHERE = 0x3fffffff;

const FastPath = function FastPath(this: FastPathInstance, value: unknown) {
  invariant(this instanceof FastPath);
  this.stack = [value];
  this.topFrame = null;
  this.staleFrom = NOWHERE;
  this.printing = 0;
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
    copy.topFrame = null;
    copy.staleFrom = NOWHERE;
    copy.printing = 0;
    return copy;
  }

  // Otherwise use obj as the value of the new FastPath instance.
  return new FastPath(obj);
};

FPp.copy = function copy() {
  const copy = Object.create(FastPath.prototype);
  copy.stack = this.stack.slice(0);
  // Frames are about the nodes below them in the stack, so they can be shared.
  copy.topFrame = this.topFrame;
  copy.staleFrom = this.staleFrom;
  copy.printing = this.printing;
  return copy;
};

// The frame of the closest node at or above the end of the stack, or null if
// there is none. Frames are made when they are first asked for, each from the
// one above it, and this.topFrame is the lowest one that has been made.
//
// A frame goes with the value at its depth in the stack, so it has to go when
// that value does. Shortening the stack takes care of itself, since a frame
// below the end of the stack is plainly out of date. Lengthening it again
// does not: the frames left over from the last time the stack was this long
// are about other nodes, or about the same node somewhere else if the tree
// has it twice. Whatever lengthens the stack therefore says how short it has
// been, by calling dropFramesFrom, before a frame can be asked for. call,
// each and map do not, to stay as small as they are: they are where printing
// recurses, and V8 fits a whole level of that into one stack frame only as
// long as they are. Printing says it for them, in startPrinting.
FPp.frame = function frame() {
  const s = this.stack;
  const last = s.length - 1;
  const { staleFrom } = this;
  let top = this.topFrame;
  if (top !== null && top.depth === last && last < staleFrom) return top;
  while (top !== null && (top.depth > last || top.depth >= staleFrom)) {
    top = top.parent;
  }
  this.staleFrom = NOWHERE;
  return (this.topFrame = frameOf(s, top));
};

// Says that the stack has been as short as this since the frames at and
// beyond that length were made.
FPp.dropFramesFrom = function dropFramesFrom(length) {
  if (length < this.staleFrom) this.staleFrom = length;
};

// For the printer, when it begins the children of the node at the end of the
// stack. this.printing is the length the stack has at the innermost node whose
// children are being printed, which it cannot get shorter than until they
// are done. The value that this returns goes back into this.printing then.
// Frames at or beyond that length are left over from children that were
// printed before, since each child is reached through call, each or map.
FPp.startPrinting = function startPrinting() {
  const outer = this.printing;
  if (outer < this.staleFrom) this.staleFrom = outer;
  this.printing = this.stack.length;
  return outer;
};

// Adds a property and its value to the stack. To take them off again, shorten
// the stack.
FPp.push = function push(name, value) {
  const s = this.stack;
  this.dropFramesFrom(s.length);
  s.push(name, value);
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

// Inspired by require("ast-types").NodePath.prototype.needsParens, but it
// doesn't look up the path: everything about where the node is comes from its
// frame. Pass false for mayReuseSource if the node is printed from scratch,
// not from its original source.
FPp.needsParens = function (assumeExpressionContext, mayReuseSource) {
  // Most nodes are statements, or identifiers other than `let` and `async`,
  // which never get parentheses wherever they are.
  const s = this.stack;
  if (neverNeedsParens(s[s.length - 1])) return false;

  const frame = this.frame();

  // If the value of this path is some child of a Node and not a Node
  // itself, then it doesn't need parentheses. Only Node objects (in fact,
  // only Expression nodes) need parentheses.
  if (!frame || this.getValue() !== frame.node) {
    return false;
  }

  return needsParensAt(this, frame, assumeExpressionContext, mayReuseSource);
};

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
  const frame = this.frame();
  return !frame || isFirstInStatement(this, frame);
};

export default FastPath;
