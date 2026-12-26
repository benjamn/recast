import invariant from "tiny-invariant";
import * as types from "ast-types";
import * as util from "./util";

const n = types.namedTypes;
type Node = types.namedTypes.Node;
const isArray = types.builtInTypes.array;
const isNumber = types.builtInTypes.number;

const PRECEDENCE: Record<string, number> = {};
[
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
].forEach(function (tier, i) {
  tier.forEach(function (op) {
    PRECEDENCE[op] = i;
  });
});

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
  return s.lastIndexOf(s[valueIndex], valueIndex - 1) >= 0;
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
      return true;
    }

    // If this is one of the few Expression types that can't come first in
    // the enclosing statement because of parsing ambiguities (namely,
    // FunctionExpression, ObjectExpression, and ClassExpression) and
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
FPp.needsParens = function (assumeExpressionContext) {
  return needsParens.call(this, assumeExpressionContext, true);
};

function needsParens(
  this: FastPathInstance,
  assumeExpressionContext?: boolean,
  checkForLoopInit: boolean = true,
): boolean {
  const node = this.getNode();

  // If the value of this path is some child of a Node and not a Node
  // itself, then it doesn't need parentheses. Only Node objects (in fact,
  // only Expression nodes) need parentheses.
  if (this.getValue() !== node) {
    return false;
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

  const parent = this.getParentNode();

  const name = this.getName();

  // Only statements don't need parentheses.
  if (n.Statement.check(node)) {
    return false;
  }

  // Identifiers never need parentheses.
  if (node.type === "Identifier") {
    return false;
  }

  if (parent && parent.type === "ParenthesizedExpression") {
    return false;
  }

  if (node.extra && node.extra.parenthesized) {
    return true;
  }

  if (!parent) return false;

  // Wrap e.g. `-1` in parentheses inside `(-1) ** 2`, and `await x` inside
  // `(await x) ** 2`.
  if (
    (node.type === "UnaryExpression" || node.type === "AwaitExpression") &&
    parent.type === "BinaryExpression" &&
    name === "left" &&
    parent.left === node &&
    parent.operator === "**"
  ) {
    return true;
  }

  // The minimal pipeline proposal rejects `a |> await b`.
  if (
    node.type === "AwaitExpression" &&
    parent.type === "BinaryExpression" &&
    name === "right" &&
    parent.right === node &&
    parent.operator === "|>"
  ) {
    return true;
  }

  const isNewCallee =
    parent.type === "NewExpression" &&
    name === "callee" &&
    parent.callee === node;

  // The tag of a tagged template literal occupies a MemberExpression /
  // CallExpression (LeftHandSideExpression) position, so a lower-precedence
  // tag expression must be wrapped in parentheses, just like the callee of a
  // call or new expression. Without this, e.g. the AST for `(a || b)`x``
  // would print as `a || b`x``, which parses as `a || (b`x`)`. The same goes
  // for the superclass of a class and the constructor in `new (A || B)(x)`,
  // which would otherwise parse as `(new A) || B(x)`.
  if (
    isNewCallee ||
    (parent.type === "TaggedTemplateExpression" &&
      name === "tag" &&
      parent.tag === node) ||
    ((parent.type === "ClassDeclaration" ||
      parent.type === "ClassExpression") &&
      name === "superClass" &&
      parent.superClass === node)
  ) {
    switch (node.type) {
      case "UnaryExpression":
      case "UpdateExpression":
      case "BinaryExpression":
      case "LogicalExpression":
      case "ConditionalExpression":
      case "AssignmentExpression":
      case "AwaitExpression":
      case "YieldExpression":
      case "ArrowFunctionExpression":
        return true;
    }
  }

  // The operand of `await` or another unary operator is a UnaryExpression, so
  // anything that binds more loosely than a unary operator must be wrapped in
  // parentheses. Without them `await (a || b)` would print as `await a || b`,
  // which parses as `(await a) || b`, and `await (() => x)` would print as a
  // SyntaxError.
  if (
    (parent.type === "AwaitExpression" || parent.type === "UnaryExpression") &&
    name === "argument" &&
    parent.argument === node
  ) {
    switch (node.type) {
      case "BinaryExpression":
      case "LogicalExpression":
      case "ConditionalExpression":
      case "AssignmentExpression":
      case "ArrowFunctionExpression":
      case "YieldExpression":
      case "TSAsExpression":
      case "TSSatisfiesExpression":
        return true;
    }
  }

  // The operand of `as` / `satisfies` is a RelationalExpression, so anything
  // that binds more loosely than a relational operator must be wrapped in
  // parentheses. Without them `(a || b) as T` would print as `a || b as T`,
  // which parses as `a || (b as T)`.
  if (
    (parent.type === "TSAsExpression" ||
      parent.type === "TSSatisfiesExpression") &&
    name === "expression" &&
    parent.expression === node
  ) {
    switch (node.type) {
      case "LogicalExpression":
      case "ConditionalExpression":
      case "AssignmentExpression":
      case "YieldExpression":
      case "ArrowFunctionExpression":
        return true;

      case "BinaryExpression":
        if (PRECEDENCE[node.operator] < PRECEDENCE["<"]) {
          return true;
        }
        break;
    }
  }

  // The operand of a non-null assertion `x!` is a postfix operator applied to
  // a LeftHandSideExpression, so every operator expression needs parentheses,
  // just like the object of a member expression. Without them `(a || b)!`
  // would print as `a || b!` and `(-a)!` as `-a!`, which parses as `-(a!)`.
  if (
    parent.type === "TSNonNullExpression" &&
    name === "expression" &&
    parent.expression === node
  ) {
    switch (node.type) {
      case "UnaryExpression":
      case "UpdateExpression":
      case "AwaitExpression":
      case "BinaryExpression":
      case "LogicalExpression":
      case "ConditionalExpression":
      case "AssignmentExpression":
      case "YieldExpression":
      case "ArrowFunctionExpression":
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSTypeAssertion":
        return true;
    }
  }

  // The operand of an angle-bracket type assertion `<T>x` is a
  // UnaryExpression, so binary operators and everything looser than them need
  // parentheses, as does a trailing `as` / `satisfies`, which would otherwise
  // apply to the whole assertion.
  if (
    parent.type === "TSTypeAssertion" &&
    name === "expression" &&
    parent.expression === node
  ) {
    switch (node.type) {
      case "BinaryExpression":
      case "LogicalExpression":
      case "ConditionalExpression":
      case "AssignmentExpression":
      case "YieldExpression":
      case "ArrowFunctionExpression":
      case "TSAsExpression":
      case "TSSatisfiesExpression":
        return true;
    }
  }

  switch (node.type) {
    case "SpreadElement":
    case "SpreadProperty":
      // `n.MemberExpression.check` also matches `OptionalMemberExpression`, so
      // both kinds of member expression are handled the same way.
      return (
        n.MemberExpression.check(parent) &&
        name === "object" &&
        parent.object === node
      );

    case "UnaryExpression":
    case "AwaitExpression":
    case "UpdateExpression":
      // These bind looser than a MemberExpression / CallExpression, so they
      // need parentheses in those positions, e.g. `(a++).b`, `(a++)()`,
      // `(!a)()`. Without them the output is invalid syntax (`a++.b`) or
      // changes meaning (`++a.b` parses as `++(a.b)`, `await a.b` as
      // `await (a.b)`, `!a()` as `!(a())`).
      switch (parent.type) {
        case "MemberExpression":
        case "OptionalMemberExpression":
          return name === "object" && parent.object === node;

        case "CallExpression":
        case "OptionalCallExpression":
          return name === "callee" && parent.callee === node;

        default:
          return false;
      }

    case "BinaryExpression":
    case "LogicalExpression":
      switch (parent.type) {
        // `OptionalCallExpression` / `OptionalMemberExpression` are the
        // optional-chaining counterparts of `CallExpression` /
        // `MemberExpression` and parenthesize their operands the same way.
        case "CallExpression":
        case "OptionalCallExpression":
          return name === "callee" && parent.callee === node;

        case "UnaryExpression":
        case "SpreadElement":
        case "SpreadProperty":
          return true;

        case "MemberExpression":
        case "OptionalMemberExpression":
          return name === "object" && parent.object === node;

        case "BinaryExpression":
        case "LogicalExpression": {
          const po = parent.operator;
          const pp = PRECEDENCE[po];
          const no = node.operator;
          const np = PRECEDENCE[no];

          // `??` cannot be combined with `||` or `&&` without parentheses.
          // The `CoalesceExpression` production only admits
          // `BitwiseORExpression` operands, plus a nested
          // `CoalesceExpression` on the left, so both `a || b ?? c` and
          // `a ?? b || c` are SyntaxErrors. Comparing precedence only
          // parenthesizes a `??` nested inside `||` or `&&`, never a `||`
          // or `&&` nested inside `??`.
          if (
            (po === "??" && (no === "||" || no === "&&")) ||
            (no === "??" && (po === "||" || po === "&&"))
          ) {
            return true;
          }

          if (pp > np) {
            return true;
          }

          if (pp === np) {
            // `**` is right-associative, so `a ** b ** c` parses as
            // `a ** (b ** c)`: the left operand needs parentheses
            // (e.g. `(a ** b) ** c`), the right operand does not. Every other
            // binary/logical operator is left-associative, so the right
            // operand needs parentheses (e.g. `a - (b - c)`).
            if (po === "**") {
              return name === "left";
            }

            if (name === "right") {
              invariant(parent.right === node);
              return true;
            }
          }

          break;
        }

        default:
          break;
      }

      if (
        checkForLoopInit &&
        node.type === "BinaryExpression" &&
        node.operator === "in" &&
        isInForLoopInit(this)
      ) {
        return true;
      }

      break;

    case "SequenceExpression":
      switch (parent.type) {
        case "ReturnStatement":
          return false;

        case "ForStatement":
          // Although parentheses wouldn't hurt around sequence expressions in
          // the head of for loops, traditional style dictates that e.g. i++,
          // j++ should not be wrapped with parentheses.
          return false;

        case "ExpressionStatement":
          return name !== "expression";

        default:
          // Otherwise err on the side of overparenthesization, adding
          // explicit exceptions above if this proves overzealous.
          return true;
      }

    case "OptionalIndexedAccessType":
      return node.optional && parent.type === "IndexedAccessType";

    case "IntersectionTypeAnnotation":
    case "UnionTypeAnnotation":
      return parent.type === "NullableTypeAnnotation";

    case "Literal":
      return (
        parent.type === "MemberExpression" &&
        isNumber.check(node.value) &&
        name === "object" &&
        parent.object === node
      );

    // Babel 6 Literal split
    case "NumericLiteral":
      return (
        parent.type === "MemberExpression" &&
        name === "object" &&
        parent.object === node
      );

    case "YieldExpression":
    case "AssignmentExpression":
    case "ConditionalExpression":
      switch (parent.type) {
        case "UnaryExpression":
        case "SpreadElement":
        case "SpreadProperty":
        case "BinaryExpression":
        case "LogicalExpression":
          return true;

        // Optional-chaining parents, e.g. `(a = b)?.c` like `(a = b).c`.
        case "CallExpression":
        case "OptionalCallExpression":
          return name === "callee" && parent.callee === node;

        case "ConditionalExpression":
          return name === "test" && parent.test === node;

        case "MemberExpression":
        case "OptionalMemberExpression":
          return name === "object" && parent.object === node;

        default:
          return false;
      }

    case "ArrowFunctionExpression":
      if (parent.type === "UnaryExpression") {
        return true;
      }

      if (parent.type === "ConditionalExpression") {
        // Without parens, the conditional becomes the arrow's body.
        return name === "test" && parent.test === node;
      }

      if (
        n.CallExpression.check(parent) &&
        name === "callee" &&
        parent.callee === node
      ) {
        return true;
      }

      if (
        n.MemberExpression.check(parent) &&
        name === "object" &&
        parent.object === node
      ) {
        return true;
      }

      if (
        n.TSAsExpression &&
        n.TSAsExpression.check(parent) &&
        name === "expression" &&
        parent.expression === node
      ) {
        return true;
      }

      return isBinary(parent);

    case "ObjectExpression":
      if (
        parent.type === "ArrowFunctionExpression" &&
        name === "body" &&
        parent.body === node
      ) {
        return true;
      }

      break;

    case "TSAsExpression":
      if (
        parent.type === "ArrowFunctionExpression" &&
        name === "body" &&
        parent.body === node &&
        node.expression.type === "ObjectExpression"
      ) {
        return true;
      }
      break;

    case "CallExpression":
      if (
        name === "declaration" &&
        n.ExportDefaultDeclaration.check(parent) &&
        n.FunctionExpression.check(node.callee)
      ) {
        return true;
      }
  }

  if (isNewCallee) {
    return containsCallExpression(node);
  }

  if (
    assumeExpressionContext !== true &&
    !this.canBeFirstInStatement() &&
    this.firstInStatement()
  ) {
    return true;
  }

  return false;
}

// Returns true if `path` (a `BinaryExpression` with `operator === "in"`) sits
// inside the `[~In]` initializer of a `for` or `for-in` loop without an
// enclosing parenthesized expression or delimiter that re-enables `in`.
function isInForLoopInit(path: FastPathInstance): boolean {
  const s = path.stack;
  for (let i = s.length - 3; i >= 0; i -= 2) {
    const parent = s[i];
    if (!n.Node.check(parent)) {
      continue;
    }

    const fieldName = s[i + 1];

    if (parent.type === "ForStatement") {
      return fieldName === "init";
    }

    if (parent.type === "ForInStatement") {
      return fieldName === "left";
    }

    let propagates = false;
    switch (parent.type) {
      case "VariableDeclarator":
        propagates = fieldName === "init";
        break;
      case "VariableDeclaration":
        propagates = fieldName === "declarations";
        break;
      case "SequenceExpression":
        propagates = fieldName === "expressions";
        break;
      case "AssignmentExpression":
        propagates = fieldName === "right";
        break;
      case "ConditionalExpression":
        propagates = fieldName === "test" || fieldName === "alternate";
        break;
      case "LogicalExpression":
        propagates = fieldName === "left" || fieldName === "right";
        break;
      case "BinaryExpression": {
        const op = (parent as types.namedTypes.BinaryExpression).operator;
        // An enclosing `in` either sits outside any `[~In]` context, is
        // shielded above, or will be parenthesized itself (shielding us).
        propagates =
          op !== "in" &&
          (fieldName === "left" || fieldName === "right") &&
          !(PRECEDENCE[op] > PRECEDENCE["in"]);
        break;
      }
      case "ArrowFunctionExpression":
        propagates = fieldName === "body";
        break;
      case "YieldExpression":
        propagates = fieldName === "argument";
        break;
      case "TSAsExpression":
      case "TSSatisfiesExpression":
        propagates = fieldName === "expression";
        break;
    }

    if (!propagates) {
      return false;
    }

    // If the enclosing expression will itself be printed with parentheses,
    // those parentheses re-enable the `in` operator inside it.
    if (
      parent.type !== "VariableDeclarator" &&
      parent.type !== "VariableDeclaration"
    ) {
      const parentPath = Object.create(FastPath.prototype) as FastPathInstance;
      parentPath.stack = s.slice(0, i + 1);
      if (needsParens.call(parentPath, false, false)) {
        return false;
      }
    }
  }

  return false;
}

/** @internal */
export function hasEnclosingForInitParens(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
): boolean {
  const node = newPath.getNode();
  if (
    !node ||
    node.type !== "BinaryExpression" ||
    node.operator !== "in" ||
    newPath.getValue() !== node
  ) {
    return false;
  }

  // If this `in` expression needs parentheses for a reason other than being in
  // a `for` loop initializer, parentheses around an ancestor cannot replace
  // parentheses directly on this node.
  if (needsParens.call(newPath, false, false)) {
    return false;
  }

  // Check whether an enclosing expression inside the reprinted subtree already
  // has parentheses in the original source.
  const s = oldPath.stack;
  for (let i = s.length - 3; i >= 0; i -= 2) {
    const ancestor = s[i];
    if (!n.Node.check(ancestor)) {
      continue;
    }
    if (!n.Expression.check(ancestor)) {
      return false;
    }
    const ancestorPath = Object.create(FastPath.prototype) as FastPathInstance;
    ancestorPath.stack = s.slice(0, i + 1);
    if (ancestorPath.hasParens()) {
      return true;
    }
  }

  return false;
}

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

function containsCallExpression(node: unknown): boolean {
  if (n.CallExpression.check(node)) {
    return true;
  }

  if (isArray.check(node)) {
    return node.some(containsCallExpression);
  }

  if (n.Node.check(node)) {
    return types.someField(node, (_name: string, child: unknown) =>
      containsCallExpression(child),
    );
  }

  return false;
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

  return true;
};

FPp.firstInStatement = function () {
  const s = this.stack;
  let parentName, parent;
  let childName, child;

  for (let i = s.length - 1; i >= 0; i -= 2) {
    if (n.Node.check(s[i])) {
      childName = parentName;
      child = parent;
      parentName = s[i - 1];
      parent = s[i];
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

    if (n.MemberExpression.check(parent) && childName === "object") {
      invariant(parent.object === child);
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

    if (
      n.UnaryExpression.check(parent) &&
      !parent.prefix &&
      childName === "argument"
    ) {
      invariant(parent.argument === child);
      continue;
    }

    return false;
  }

  return true;
};

export default FastPath;
