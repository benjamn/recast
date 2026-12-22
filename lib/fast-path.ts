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
      return true;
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

// Inspired by require("ast-types").NodePath.prototype.needsParens, but
// more efficient because we're iterating backwards through a stack.
FPp.needsParens = function (assumeExpressionContext) {
  const node = this.getNode();

  // If the value of this path is some child of a Node and not a Node
  // itself, then it doesn't need parentheses. Only Node objects (in fact,
  // only Expression nodes) need parentheses.
  if (this.getValue() !== node) {
    return false;
  }

  // Identifiers never need parentheses.
  if (node.type === "Identifier") {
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

  if (parent && parent.type === "ParenthesizedExpression") {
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

  const isTemplateTag =
    parent.type === "TaggedTemplateExpression" &&
    name === "tag" &&
    parent.tag === node;

  // Parentheses end an optional chain. Without them `(a?.b).c` would print as
  // `a?.b.c`, which does not evaluate `.c` when `a` is nullish, and
  // `new (a?.b)()` would print as a SyntaxError. ESTree marks the end of a
  // chain with a ChainExpression, Babel by using a MemberExpression or
  // CallExpression, not an optional one, for the parent.
  if (
    (node.type === "ChainExpression" &&
      (isNewCallee ||
        isTemplateTag ||
        (n.MemberExpression.check(parent) &&
          name === "object" &&
          parent.object === node) ||
        (n.CallExpression.check(parent) &&
          name === "callee" &&
          parent.callee === node))) ||
    ((node.type === "OptionalMemberExpression" ||
      node.type === "OptionalCallExpression") &&
      (isNewCallee ||
        isTemplateTag ||
        (parent.type === "MemberExpression" &&
          name === "object" &&
          parent.object === node) ||
        (parent.type === "CallExpression" &&
          name === "callee" &&
          parent.callee === node)))
  ) {
    return true;
  }

  // The tag of a tagged template literal occupies a MemberExpression /
  // CallExpression (LeftHandSideExpression) position, so a lower-precedence
  // tag expression must be wrapped in parentheses, just like the callee of a
  // call or new expression. Without this, e.g. the AST for `(a || b)`x``
  // would print as `a || b`x``, which parses as `a || (b`x`)`. The same goes
  // for the superclass of a class and the constructor in `new (A || B)(x)`,
  // which would otherwise parse as `(new A) || B(x)`.
  if (
    isNewCallee ||
    isTemplateTag ||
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
      case "TSAsExpression":
      case "TSSatisfiesExpression":
      case "TSTypeAssertion":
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
        return PRECEDENCE[node.operator] < PRECEDENCE["<"];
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

  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSTypeAssertion"
  ) {
    if (
      (name === "object" && n.MemberExpression.check(parent)) ||
      (name === "callee" && n.CallExpression.check(parent)) ||
      (name === "left" && parent.type === "AssignmentExpression") ||
      parent.type === "UpdateExpression" ||
      parent.type === "TSInstantiationExpression"
    ) {
      return true;
    }

    if (node.type === "TSTypeAssertion") {
      // TypeScript rejects `<T>x ** y`.
      if (name === "left" && parent.operator === "**") {
        return true;
      }
    } else if (
      parent.type === "UnaryExpression" ||
      parent.type === "AwaitExpression"
    ) {
      return true;
    } else if (n.BinaryExpression.check(parent)) {
      // `y + x as T` parses as `(y + x) as T`, and in `x as T | y` the type
      // absorbs `| y`.
      return (
        PRECEDENCE[parent.operator] >= PRECEDENCE["<"] ||
        (name === "left" && ["|", "&"].indexOf(parent.operator) >= 0)
      );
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
          return false;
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

    // Flow types. TypeScript has TSParenthesizedType nodes instead.
    case "OptionalIndexedAccessType":
    case "NullableTypeAnnotation":
    case "IntersectionTypeAnnotation":
    case "UnionTypeAnnotation":
      return flowTypeNeedsParens(this, parent);

    case "FunctionTypeAnnotation":
      return functionTypeNeedsParens(this);

    // The TypeScript types that can need parentheses, ordered from the loosest
    // to the tightest: wherever a type needs them, so do the types above it.
    case "TSConditionalType":
      if (isAfterExtends(this)) {
        return true;
      }
    // Fall through to TSFunctionType...
    case "TSFunctionType":
    case "TSConstructorType":
      if (
        parent.type === "TSUnionType" ||
        (parent.type === "TSConditionalType" && name === "checkType")
      ) {
        return true;
      }
    // Fall through to TSUnionType...
    case "TSUnionType":
      if (parent.type === "TSIntersectionType") {
        return true;
      }
    // Fall through to TSIntersectionType...
    case "TSIntersectionType":
      if (parent.type === "TSTypeOperator") {
        return true;
      }
    // Fall through to TSInferType...
    case "TSInferType":
      // The constraint of `infer A extends B` would take in what follows it.
      if (
        node.type === "TSInferType" &&
        node.typeParameter.constraint &&
        (parent.type === "TSUnionType" ||
          parent.type === "TSIntersectionType" ||
          parent.type === "TSTypeOperator")
      ) {
        return true;
      }
    // Fall through to TSTypeOperator...
    case "TSTypeOperator":
      return (
        parent.type === "TSArrayType" ||
        parent.type === "TSOptionalType" ||
        (parent.type === "TSIndexedAccessType" && name === "objectType")
      );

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
        node.expression.type === "ObjectExpression" &&
        // In `() => ({}) as T`, the object has parentheses of its own.
        !node.expression.extra?.parenthesized
      ) {
        return true;
      }
      break;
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

function flowTypeNeedsParens(path: FastPathInstance, parent: any) {
  const isIndexed =
    (parent.type === "IndexedAccessType" ||
      parent.type === "OptionalIndexedAccessType") &&
    path.getName() === "objectType";

  switch (path.getValue().type) {
    case "OptionalIndexedAccessType":
      // `(O?.['x'])['y']` is distinct from `O?.['x']['y']`.
      return isIndexed && parent.type === "IndexedAccessType";
    case "NullableTypeAnnotation":
      return isIndexed || parent.type === "ArrayTypeAnnotation";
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

// The return type of a function type extends as far as possible, so it needs
// parentheses if something follows that would become part of it. That can come
// from further up, as in `?(() => void) | A`. If `oldPath` is given, types
// around it that have parentheses in the source keep them.
export function functionTypeNeedsParens(
  path: FastPathInstance,
  oldPath: FastPathInstance | null = null,
) {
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
