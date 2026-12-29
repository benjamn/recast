import invariant from "tiny-invariant";
import * as types from "ast-types";
import {
  cannotBeFirstInStatement,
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
   * What is known about the closest node at or above the end of the stack when
   * it was last asked for, linked to those above it; see Frame in ./precedence.
   * @internal
   */
  topFrame: Frame | null;
  /**
   * How much of the stack stays as it is for now; see hold.
   * @internal
   */
  held: number;
  /**
   * How much of the stack hasn't changed since topFrame was made.
   * @internal
   */
  sure: number;
  /**
   * Nodes that the patcher has found to differ from their original source while
   * printing this path, with what they were compared to. Copies share it.
   * @internal
   */
  changes: Map<any, any> | null;
  /**
   * Source-comment indexes shared by paths within one print operation.
   * @internal
   */
  commentCache: WeakMap<object, unknown> | null;
  /**
   * The frame of the node that getNode() returns, if there is one.
   * @internal
   */
  frame(): Frame | null;
  /**
   * Promises that the stack won't get shorter than it is now, nor the nodes on
   * it change, until `held` is set back to what this returns.
   * @internal
   */
  hold(): number;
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
  needsParens(assumeExpressionContext?: boolean): boolean;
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
  this.topFrame = null;
  this.held = 0;
  this.sure = 0;
  this.changes = null;
  this.commentCache = null;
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
    copy.held = 0;
    copy.sure = 0;
    copy.changes = null;
    copy.commentCache = null;
    return copy;
  }

  // Otherwise use obj as the value of the new FastPath instance.
  return new FastPath(obj);
};

FPp.copy = function copy() {
  const copy = Object.create(FastPath.prototype);
  copy.stack = this.stack.slice(0);
  // Frames are about the nodes below them in the stack, so they can be shared.
  // Whoever has the copy may shorten its stack, so nothing is promised.
  copy.topFrame = this.topFrame;
  copy.held = 0;
  copy.sure = this.held < this.sure ? this.held : this.sure;
  copy.changes = this.changes;
  copy.commentCache = this.commentCache;
  return copy;
};

// The frame of the closest node at or above the end of the stack, or null if
// there is none. Each frame is made from the one above it.
//
// A frame, and what it remembers, is only good while the stack up to its node
// and the tree around that node stay as they were. Nothing here can tell
// whether they have: call, each and map say nothing when they change the
// stack, to stay as small as they are. They are where the printer recurses,
// and V8 fits a whole level of that into one stack frame only as long as they
// are. So frames are made again each time they are asked for, unless hold
// vouches for them: this.topFrame is kept only as far as this.held.
FPp.frame = function frame() {
  const s = this.stack;
  const last = s.length - 1;
  const { held } = this;
  const sure = held < this.sure ? held : this.sure;
  let top = this.topFrame;
  if (top !== null && top.depth === last && last < sure) return top;
  while (top !== null && top.depth >= sure) top = top.parent;
  this.sure = held <= last ? held : last + 1;
  return (this.topFrame = frameOf(s, top));
};

// Promises that until the value this returns is put back in this.held, the
// stack will not get shorter than it is now, and nothing will change about
// the nodes in it that would change their frames. The printer and the patcher
// promise that for the node whose children they are working on, so that its
// frame and those above it are made once for all of the children.
FPp.hold = function hold() {
  const outer = this.held;
  // The stack may have been as short as that since the frames were made.
  if (outer < this.sure) this.sure = outer;
  this.held = this.stack.length;
  return outer;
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
  return !!node && hasParensAround(this, node, null);
};

/** What path.hasParens answers for a node whose frame is in its stack. */
export function hasParensAt(path: FastPathInstance, frame: Frame): boolean {
  return hasParensAround(path, frame.node, frame);
}

function hasParensAround(
  path: FastPathInstance,
  node: any,
  frame: Frame | null,
): boolean {
  const prevToken = path.getPrevToken(node);
  if (!prevToken || prevToken.value !== "(") {
    return false;
  }

  const nextToken = path.getNextToken(node);
  if (!nextToken) {
    return false;
  }

  if (nextToken.value === ")") {
    // If the node preceded by a `(` token and followed by a `)` token,
    // then of course it has parentheses.
    return !(
      isFlowParameter(
        node,
        frame ? frame.parent?.node : path.getParentNode(),
      ) && isFlowMethodParameterList(frame || path.frame())
    );
  }

  // If this is one of the few Expression types that can't come first in
  // the enclosing statement because of parsing ambiguities (namely,
  // FunctionExpression, ObjectExpression, ClassExpression, and DoExpression) and
  // this.firstInStatement() returns true, and the node would not need
  // parentheses in an expression context because this.needsParens(true)
  // returns false, then it just needs an opening parenthesis to resolve
  // the parsing ambiguity that made it appear to need parentheses.
  if (!cannotBeFirstInStatement(node)) return false;
  frame ||= path.frame()!;
  return isFirstInStatement(path, frame) && !needsParensAt(path, frame, true);
}

// Is this node, or the parent that begins with it, a parameter of a Flow type?
// Asking this first saves making the frames of a path just for its parentheses.
function isFlowParameter(node: any, parent: any): boolean {
  return (
    node.type === "FunctionTypeParam" || parent?.type === "FunctionTypeParam"
  );
}

// In `{ m(A): B }` and `declare function f(A): B`, the parentheses around `A`
// are those of the parameter list. Unlike those of `(A) => B`, they never
// group a type, so `A` has none of its own. This is about the frame of a node
// that has parentheses directly around it.
function isFlowMethodParameterList(frame: Frame | null) {
  // The node is the parameter or its type, which begin together.
  const param =
    frame?.node.type === "FunctionTypeParam" ? frame : frame?.parent;
  if (param?.node.type !== "FunctionTypeParam" || param.node.name) return false;
  const functionType = param.parent;
  const owner = functionType?.parent;
  if (
    functionType?.node.type !== "FunctionTypeAnnotation" ||
    functionType.node.params[0] !== param.node ||
    !(
      n.ObjectTypeCallProperty.check(owner?.node) ||
      isObjectTypeMethod(owner?.node) ||
      n.DeclareFunction.check(owner?.parent?.parent?.node)
    )
  ) {
    return false;
  }
  // Those of the list are the outermost of the parentheses that come before
  // the first parameter. The token before them ends a name or type parameters,
  // or separates two members. Where functionType.loc begins says nothing:
  // Babel starts it at the name of a method.
  const { loc } = frame!.node;
  const index = util.indexOfTokenBefore(loc.tokens, loc.start.token);
  return loc.tokens[util.indexOfTokenBefore(loc.tokens, index)]?.value !== "(";
}

// Like hasParens, but ignores parentheses that belong to the syntax of the
// parent, such as those in `f(x)` and `if (x)`.
FPp.hasGroupingParens = function () {
  const node = this.getNode();
  if (!node || !isBetweenParens(this, node)) return false;
  const frame = this.frame()!;
  const name = this.getName();
  const field =
    typeof name === "number" ? this.stack[this.stack.length - 4] : name;
  return !parensBelongToParent(frame, field);
};

/** What path.hasGroupingParens answers for a node further up its stack. */
export function hasGroupingParensAt(
  path: FastPathInstance,
  frame: Frame,
): boolean {
  return (
    isBetweenParens(path, frame.node) &&
    !parensBelongToParent(frame, frame.field)
  );
}

function parensBelongToParent(frame: Frame, field: any): boolean {
  const parent = frame.parent?.node;
  return (
    (isFlowParameter(frame.node, parent) && isFlowMethodParameterList(frame)) ||
    parentOwnsParens(parent, field)
  );
}

function isBetweenParens(path: FastPathInstance, node: any): boolean {
  return (
    path.getPrevToken(node)?.value === "(" &&
    path.getNextToken(node)?.value === ")"
  );
}

FPp.getPrevToken = function (node) {
  node = node || this.getNode();
  const loc = node && (node.loc as util.TokenizedLoc | null | undefined);
  const tokens = loc && loc.tokens;
  if (tokens && loc.start.token > 0) {
    const token = tokens[util.indexOfTokenBefore(tokens, loc.start.token)];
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
// frame.
FPp.needsParens = function (assumeExpressionContext) {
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

  return needsParensAt(this, frame, assumeExpressionContext);
};

FPp.canBeFirstInStatement = function () {
  return !cannotBeFirstInStatement(this.getNode());
};

FPp.firstInStatement = function () {
  const frame = this.frame();
  return !frame || isFirstInStatement(this, frame);
};

// These used to be defined here.
export {
  functionTypeNeedsParens,
  isArrowFunctionType,
  isObjectTypeMethod,
} from "./precedence";

export default FastPath;
