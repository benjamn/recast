import invariant from "tiny-invariant";
import * as types from "ast-types";
const n = types.namedTypes;
const isArray = types.builtInTypes.array;
const isObject = types.builtInTypes.object;
import type { FastPathInstance } from "./fast-path";
import type { Frame } from "./precedence";
import type { PrintFunction, ReprintFunction } from "./printer";
import { Lines, concat } from "./lines";
import {
  comparePos,
  fixFaultyLocations,
  isExportDeclaration,
  isCommentToken,
  isEnumPart,
  isFlowEnumInitializer,
  isShorthandProperty,
} from "./util";

import type { Token, TokenizedLoc } from "./util";

type Node = types.namedTypes.Node;
type Comment = types.namedTypes.Comment;
type Loc = types.namedTypes.SourceLocation;

/** A comment from the parser, linked to its neighbors while being attached. */
interface ParsedComment extends Comment {
  type: "Block" | "Line" | "CommentBlock" | "CommentLine";
  loc: Loc & { lines?: Lines };
  precedingNode?: Node;
  enclosingNode?: any;
  followingNode?: Node;
}

const childNodesCache = new WeakMap<Node, Node[]>();
// Source token objects survive TreeCopier and located-node transplants without
// retaining parent nodes or introducing cycles in the copied AST.
const nonExpressionParens = new WeakSet<Token>();

function isTypeComment(comment: { type: string; value: string }) {
  return (
    (comment.type === "Block" || comment.type === "CommentBlock") &&
    comment.value.startsWith("*") &&
    /@type\b/.test(comment.value)
  );
}

interface CastSourceIndex {
  nonParen: number[];
  nonExpression: number[];
}

// Frames belong to the current print and include newly built ancestors. Cache
// the inherited answer so unannotated trees need no repeated ancestor scans.
function hasLeadingTypeComment(path: FastPathInstance) {
  const pending: Frame[] = [];
  let found = false;
  for (let frame = path.frame(); frame; frame = frame.parent) {
    if (frame.hasTypeCommentAncestor !== undefined) {
      found = frame.hasTypeCommentAncestor;
      break;
    }
    pending.push(frame);
    if (
      (frame.node.comments || []).some(
        (comment: { leading?: boolean; type: string; value: string }) =>
          comment.leading && isTypeComment(comment),
      )
    ) {
      found = true;
      break;
    }
  }
  pending.forEach((frame) => {
    frame.hasTypeCommentAncestor = found;
  });
  return found;
}

function getCastSourceIndex(
  path: FastPathInstance,
  tokens: Token[],
  lines: Lines,
): CastSourceIndex {
  const cache = path.commentCache || (path.commentCache = new WeakMap());
  let index = cache.get(tokens) as CastSourceIndex | undefined;
  if (index) return index;

  index = { nonParen: [0], nonExpression: [0] };
  tokens.forEach((token, i) => {
    const isOpen =
      token.value === "(" &&
      lines.sliceString(token.loc.start, token.loc.end) === "(";
    index!.nonParen.push(
      index!.nonParen[i] + Number(!isOpen && !isCommentToken(token)),
    );
    index!.nonExpression.push(
      index!.nonExpression[i] + Number(nonExpressionParens.has(token)),
    );
  });
  cache.set(tokens, index);
  return index;
}

function markNonExpressionParens(comment: ParsedComment, tokens: Token[]) {
  const owner = getParensOwner(comment);
  const ownerLoc =
    owner?.loc || declarationLocs.get(owner) || comment.enclosingNode?.loc;
  if (!ownerLoc) return;
  let after;
  switch (owner?.type) {
    case "CallExpression":
    case "OptionalCallExpression":
    case "NewExpression":
      after = owner.callee?.loc?.end;
      for (const field of ["typeArguments", "typeParameters"]) {
        const end = owner[field]?.loc?.end;
        if (end && (!after || comparePos(after, end) < 0)) after = end;
      }
      break;
    case "CatchClause":
      if (!owner.param) return;
      after = ownerLoc.start;
      break;
    case "IfStatement":
    case "ImportExpression":
    case "ForStatement":
    case "ForInStatement":
    case "ForOfStatement":
    case "WhileStatement":
    case "WithStatement":
    case "SwitchStatement":
      after = ownerLoc.start;
      break;
    case "DoWhileStatement":
      after = owner.body.loc?.end;
      break;
    default:
      if (!n.Function.check(owner)) return;
      after =
        owner.id?.loc?.end ||
        (owner as any).key?.loc?.end ||
        ((comment.enclosingNode?.method ||
          comment.enclosingNode?.kind === "get" ||
          comment.enclosingNode?.kind === "set") &&
          comment.enclosingNode.key?.loc?.end) ||
        ownerLoc.start;
      for (const field of ["typeArguments", "typeParameters"]) {
        const end = (owner as any)[field]?.loc?.end;
        if (end && (!after || comparePos(after, end) < 0)) after = end;
      }
  }
  if (after) {
    let low = 0;
    let high = tokens.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (comparePos(tokens[mid].loc.start, after) < 0) low = mid + 1;
      else high = mid;
    }
    for (let index = low; index < tokens.length; ++index) {
      const token = tokens[index];
      if (comparePos(token.loc.end, ownerLoc.end) > 0) break;
      if (n.ArrowFunctionExpression.check(owner) && token.value === "=>") break;
      if (
        token.value === "(" &&
        comment.loc.lines?.sliceString(token.loc.start, token.loc.end) === "("
      ) {
        nonExpressionParens.add(token);
        break;
      }
    }
  }
}

// The .loc of exported declarations, which fixFaultyLocations removes.
const declarationLocs = new WeakMap<Node, Loc>();

// TODO Move a non-caching implementation of this function into ast-types,
// and implement a caching wrapper function here.
function getSortedChildNodes(node: Node, lines: Lines, resultArray?: Node[]) {
  if (!node) {
    return resultArray;
  }

  const declaration = getExportedDeclaration(node);
  if (declaration?.loc) {
    declarationLocs.set(declaration, declaration.loc);
  }

  // The .loc checks below are sensitive to some of the problems that
  // are fixed by this utility function. Specifically, if it decides to
  // set node.loc to null, indicating that the node's .loc information
  // is unreliable, then we don't want to add node to the resultArray.
  fixFaultyLocations(node, lines);

  if (resultArray) {
    if (
      (n.Node.check(node) || isEnumPart(node)) &&
      n.SourceLocation.check(node.loc)
    ) {
      // This reverse insertion sort almost always takes constant
      // time because we almost always (maybe always?) append the
      // nodes in order anyway.
      let i = resultArray.length - 1;
      for (; i >= 0; --i) {
        const child = resultArray[i];
        if (
          child &&
          child.loc &&
          comparePos(child.loc.end, node.loc.start) <= 0
        ) {
          break;
        }
      }
      resultArray.splice(i + 1, 0, node);
      return resultArray;
    }
  } else {
    const childNodes = childNodesCache.get(node);
    if (childNodes) {
      return childNodes;
    }
  }

  let names: string[];
  if (isArray.check(node)) {
    names = Object.keys(node);
  } else if (isObject.check(node)) {
    names = isEnumPart(node)
      ? ["id", "init", "members"]
      : types.getFieldNames(node);
    if ((node as any).type === "FunctionTypeAnnotation") {
      // ast-types doesn't know the `this` parameter.
      names = [...names, "this"];
    }
    if (isShorthandProperty(node)) {
      // The key repeats the start of the value and is not printed, so comments
      // attached to it would be lost.
      names = names.filter((name) => name !== "key");
    }
    if ((node as any).decorators && !names.includes("decorators")) {
      // The definitions of parameters don't include their decorators.
      names = [...names, "decorators"];
    }
  } else {
    return resultArray;
  }

  if (!resultArray) {
    childNodesCache.set(node, (resultArray = []));
  }

  for (let i = 0, nameCount = names.length; i < nameCount; ++i) {
    getSortedChildNodes((node as any)[names[i]], lines, resultArray);
  }

  return resultArray;
}

function getExportedDeclaration(node: any) {
  return isExportDeclaration(node) ? node.declaration : null;
}

// As efficiently as possible, decorate the comment object with
// .precedingNode, .enclosingNode, and/or .followingNode properties, at
// least one of which is guaranteed to be defined.
function decorateComment(node: Node, comment: ParsedComment, lines: Lines) {
  const childNodes = getSortedChildNodes(node, lines);

  // An exported declaration is not among the child nodes, because it has no
  // .loc anymore. Without this, its own child nodes would get the comments
  // around it, and the comments of an empty object would get lost.
  const declaration = getExportedDeclaration(node);
  const declarationLoc = declaration && declarationLocs.get(declaration);
  if (declarationLoc) {
    if (comparePos(comment.loc.end, declarationLoc.start) <= 0) {
      comment.followingNode = declaration;
    } else if (comparePos(declarationLoc.end, comment.loc.start) <= 0) {
      comment.precedingNode = declaration;
    } else {
      decorateComment((comment.enclosingNode = declaration), comment, lines);
    }
    return;
  }

  // Time to dust off the old binary search robes and wizard hat.
  let left = 0;
  let right = childNodes && childNodes.length;
  let precedingNode: Node | undefined;
  let followingNode: Node | undefined;

  while (typeof right === "number" && left < right) {
    const middle = (left + right) >> 1;
    const child = childNodes![middle];

    if (
      comparePos(child.loc!.start, comment.loc!.start) <= 0 &&
      comparePos(comment.loc!.end, child.loc!.end) <= 0
    ) {
      // The comment is completely contained by this child node.
      decorateComment((comment.enclosingNode = child), comment, lines);
      return; // Abandon the binary search at this level.
    }

    if (comparePos(child.loc!.end, comment.loc!.start) <= 0) {
      // This child node falls completely before the comment.
      // Because we will never consider this node or any nodes
      // before it again, this node must be the closest preceding
      // node we have encountered so far.
      precedingNode = child;
      left = middle + 1;
      continue;
    }

    if (comparePos(comment.loc!.end, child.loc!.start) <= 0) {
      // This child node falls completely after the comment.
      // Because we will never consider this node or any nodes after
      // it again, this node must be the closest following node we
      // have encountered so far.
      followingNode = child;
      right = middle;
      continue;
    }

    throw new Error("Comment location overlaps with node location");
  }

  if (precedingNode) {
    comment.precedingNode = precedingNode;
  }

  if (followingNode) {
    comment.followingNode = followingNode;
  }
}

// Finds the comments that have nothing but whitespace and other comments
// between them and a pair of parentheses, as in `f(/* none */)`.
function findCommentsAloneInParens(comments: ParsedComment[], lines: Lines) {
  const found = new Set<ParsedComment>();
  let group: ParsedComment[] = [];

  comments.forEach(function (comment, index) {
    group.push(comment);

    const close = lines.skipSpaces(comment.loc.end);
    const next = comments[index + 1];
    if (close && next && comparePos(close, next.loc.start) === 0) {
      return;
    }

    const open = lines.skipSpaces(group[0].loc.start, true);
    if (
      open &&
      lines.prevPos(open) &&
      lines.charAt(open) === "(" &&
      close &&
      lines.charAt(close) === ")"
    ) {
      group.forEach((comment) => found.add(comment));
    }

    group = [];
  });

  return found;
}

// Finds the call or function whose parentheses may hold the given comment.
function getParensOwner(comment: ParsedComment) {
  const owner = comment.enclosingNode;
  return n.Function.check(owner?.value) ? owner.value : owner;
}

function getParensContents(owner: any) {
  return owner?.arguments || owner?.params || owner?.parameters;
}

// Finds the call without arguments or the function without parameters that
// has the given comment, which is alone in parentheses, between its own.
function getEmptyParensOwner(comment: ParsedComment) {
  const owner = getParensOwner(comment);
  const contents = getParensContents(owner);
  return isArray.check(contents) && contents.length === 0 ? owner : null;
}

function withoutTemplateText(node?: Node) {
  return n.TemplateElement.check(node) ? undefined : node;
}

export function attach(
  comments: any[],
  ast: Node,
  lines: Lines,
  tokens: Token[] = [],
) {
  if (!isArray.check(comments)) {
    return;
  }

  const tiesToBreak: ParsedComment[] = [];
  const aloneInParens = findCommentsAloneInParens(comments, lines);

  comments.forEach(function (comment: ParsedComment) {
    comment.loc.lines = lines;
    decorateComment(ast, comment, lines);
    markNonExpressionParens(comment, tokens);

    // The text of a template literal can't have comments, they would become a
    // part of it. They belong to the expression on the other side.
    const pn = withoutTemplateText(comment.precedingNode);
    const en = comment.enclosingNode;
    const fn = withoutTemplateText(comment.followingNode);
    const emptyParensOwner = aloneInParens.has(comment)
      ? getEmptyParensOwner(comment)
      : null;

    if (emptyParensOwner) {
      breakTies(tiesToBreak, lines);
      addDanglingComment(emptyParensOwner, comment);
    } else if (pn && fn) {
      const tieCount = tiesToBreak.length;
      if (tieCount > 0) {
        const lastTie = tiesToBreak[tieCount - 1];

        invariant(
          (lastTie.precedingNode === comment.precedingNode) ===
            (lastTie.followingNode === comment.followingNode),
        );

        if (lastTie.followingNode !== comment.followingNode) {
          breakTies(tiesToBreak, lines);
        }
      }

      tiesToBreak.push(comment);
    } else if (pn) {
      // No contest: we have a trailing comment.
      breakTies(tiesToBreak, lines);
      addTrailingComment(pn, comment);
    } else if (fn) {
      // No contest: we have a leading comment.
      breakTies(tiesToBreak, lines);
      addLeadingComment(fn, comment);
    } else if (en) {
      // The enclosing node has no child nodes at all, so what we
      // have here is a dangling comment, e.g. [/* crickets */].
      breakTies(tiesToBreak, lines);
      addDanglingComment(en, comment);
    } else {
      throw new Error("AST contains no nodes at all?");
    }
  });

  breakTies(tiesToBreak, lines);

  comments.forEach(function (comment: ParsedComment) {
    // These node references were useful for breaking ties, but we
    // don't need them anymore, and they create cycles in the AST that
    // may lead to infinite recursion if we don't delete them here.
    delete comment.precedingNode;
    delete comment.enclosingNode;
    delete comment.followingNode;
  });
}

// Checks whether the opening parenthesis after these comments wraps the node
// that follows, as in `a ? /* b */ (b) : c`. The first parameter or argument
// comes after a parenthesis that belongs to the enclosing node, as in
// `function f /* f */ (a) {}`, so the comments have to come after that one. The
// comments in a call have a rule of their own in breakTies, and those in the
// head of a do-while loop stay with its body.
function isBeforeParenthesizedNode(comments: ParsedComment[], lines: Lines) {
  const { enclosingNode, precedingNode, followingNode } = comments[0];
  if (
    enclosingNode?.type === "CallExpression" ||
    enclosingNode?.type === "DoWhileStatement"
  ) {
    return false;
  }

  const contents = getParensContents(getParensOwner(comments[0]));
  if (contents?.[0] !== followingNode) {
    return true;
  }

  let gapStartPos = precedingNode!.loc!.end;
  return comments.some(function (comment) {
    const gap = lines.sliceString(gapStartPos, comment.loc.start);
    gapStartPos = comment.loc.end;
    return gap.includes("(");
  });
}

// Checks whether async, private or other modifiers can come before the name of
// this node. Most of them can't be followed by a line break, just like type.
function canHaveModifiers(node: any) {
  switch (node.type) {
    case "Property":
      return node.method && !node.computed;
    case "ObjectMethod":
    case "MethodDefinition":
    case "ClassMethod":
    case "ClassPrivateMethod":
    case "ClassProperty":
    case "ClassPrivateProperty":
    case "ClassAccessorProperty":
    case "TSDeclareMethod":
      return !node.computed;
    default:
      return false;
  }
}

function breakTies(tiesToBreak: ParsedComment[], lines: Lines) {
  const tieCount = tiesToBreak.length;
  if (tieCount === 0) {
    return;
  }

  const pn = tiesToBreak[0].precedingNode!;
  const fn = tiesToBreak[0].followingNode!;
  let gapEndPos = fn.loc!.start;

  // Iterate backwards through tiesToBreak, examining the gaps
  // between the tied comments. In order to qualify as leading, a
  // comment must be separated from fn by an unbroken series of
  // whitespace-only gaps (or other comments).
  let indexOfFirstLeadingComment = tieCount;
  let comment;
  for (; indexOfFirstLeadingComment > 0; --indexOfFirstLeadingComment) {
    comment = tiesToBreak[indexOfFirstLeadingComment - 1];
    invariant(comment.precedingNode === pn);
    invariant(comment.followingNode === fn);

    const gap = lines.sliceString(comment.loc.end, gapEndPos);
    if (
      /[^\s(]/.test(gap) ||
      (gap.includes("(") &&
        !isBeforeParenthesizedNode(
          tiesToBreak.slice(0, indexOfFirstLeadingComment),
          lines,
        ))
    ) {
      // The gap string contained something other than whitespace or the
      // parentheses around fn.
      break;
    }

    gapEndPos = comment.loc.start;
  }

  const en = tiesToBreak[0].enclosingNode;
  // A blank line separates groups of comments between adjacent statements.
  // At the top level, attach receives the Program itself, so en is
  // absent. Other node pairs use the existing rules, including arguments.
  const betweenStatements =
    n.Statement.check(pn) &&
    n.Statement.check(fn) &&
    (!en || n.BlockStatement.check(en) || n.SwitchCase.check(en));

  while (
    indexOfFirstLeadingComment <= tieCount &&
    (comment = tiesToBreak[indexOfFirstLeadingComment]) &&
    // If the comment is a //-style comment and indented more
    // deeply than the node itself, reconsider it as trailing.
    (comment.type === "Line" || comment.type === "CommentLine") &&
    comment.loc.start.column > fn.loc!.start.column &&
    // A line comment after an opening call delimiter belongs with its contents.
    !(
      en?.type === "CallExpression" &&
      lines
        .sliceString(
          indexOfFirstLeadingComment === 0
            ? pn.loc!.end
            : tiesToBreak[indexOfFirstLeadingComment - 1].loc.end,
          comment.loc.start,
        )
        .includes("(")
    )
  ) {
    if (betweenStatements) {
      const previousEnd =
        indexOfFirstLeadingComment === 0
          ? pn.loc!.end
          : tiesToBreak[indexOfFirstLeadingComment - 1].loc.end;
      if (comment.loc.start.line > previousEnd.line + 1) {
        break;
      }
    }
    ++indexOfFirstLeadingComment;
  }

  if (indexOfFirstLeadingComment) {
    const { enclosingNode } = tiesToBreak[indexOfFirstLeadingComment - 1];

    if (enclosingNode?.type === "CallExpression") {
      let gapStart = tiesToBreak[indexOfFirstLeadingComment - 1].loc.end;
      const hasClosingParen = tiesToBreak
        .slice(indexOfFirstLeadingComment)
        .some((comment) => {
          const gap = lines.sliceString(gapStart, comment.loc.start);
          gapStart = comment.loc.end;
          return gap.includes(")");
        });
      // Comment contents may contain delimiters that do not close the call.
      if (
        !hasClosingParen &&
        !lines.sliceString(gapStart, fn.loc!.start).includes(")")
      ) {
        --indexOfFirstLeadingComment;
      }
    }
  }

  // TypeScript allows no line break between type, interface or namespace and
  // the name, so a //-style comment after the name can only lead what follows.
  const declaration = tiesToBreak[0].enclosingNode;
  if (
    n.TSTypeAliasDeclaration.check(declaration) ||
    n.TSInterfaceDeclaration.check(declaration) ||
    n.TSModuleDeclaration.check(declaration) ||
    (declaration?.key === pn && canHaveModifiers(declaration))
  ) {
    const indexOfFirstLineComment = tiesToBreak.findIndex(
      ({ type }) => type === "Line" || type === "CommentLine",
    );
    if (indexOfFirstLineComment >= 0) {
      indexOfFirstLeadingComment = Math.min(
        indexOfFirstLeadingComment,
        indexOfFirstLineComment,
      );
    }
  }

  tiesToBreak.forEach(function (comment, i) {
    if (i < indexOfFirstLeadingComment) {
      addTrailingComment(pn, comment);
    } else {
      addLeadingComment(fn, comment);
    }
  });

  tiesToBreak.length = 0;
}

function addCommentHelper(node: Node, comment: ParsedComment) {
  const comments = node.comments || (node.comments = []);
  comments.push(comment);
}

function addLeadingComment(node: Node, comment: ParsedComment) {
  comment.leading = true;
  comment.trailing = false;
  addCommentHelper(node, comment);
}

function addDanglingComment(node: Node, comment: ParsedComment) {
  comment.leading = false;
  comment.trailing = false;
  addCommentHelper(node, comment);
}

function addTrailingComment(node: Node, comment: ParsedComment) {
  comment.leading = false;
  comment.trailing = true;
  addCommentHelper(node, comment);
}

function printLeadingComment(
  commentPath: FastPathInstance,
  print: PrintFunction,
) {
  const comment = commentPath.getValue();
  n.Comment.assert(comment);

  const loc = comment.loc;
  const lines = loc && loc.lines;
  const parts: (string | Lines)[] = [print(commentPath)];

  if (comment.trailing) {
    // When we print trailing comments as leading comments, we don't
    // want to bring any trailing spaces along.
    parts.push("\n");
  } else if (lines instanceof Lines) {
    const trailingSpace = lines.slice(
      loc.end,
      lines.skipSpaces(loc.end) || lines.lastPos(),
    );

    if (trailingSpace.length === 1) {
      // If the trailing space contains no newlines, then we want to
      // preserve it exactly as we found it.
      parts.push(trailingSpace);
    } else {
      // If the trailing space contains newlines, then replace it
      // with just that many newlines, with all other spaces removed.
      parts.push(new Array(trailingSpace.length).join("\n"));
    }
  } else {
    parts.push("\n");
  }

  return concat(parts);
}

function printTrailingComment(
  commentPath: FastPathInstance,
  print: PrintFunction,
) {
  const comment = commentPath.getValue();
  n.Comment.assert(comment);

  const loc = comment.loc;
  const lines = loc && loc.lines;
  const parts: (string | Lines)[] = [];

  if (lines instanceof Lines) {
    const fromPos = lines.skipSpaces(loc.start, true) || lines.firstPos();
    const leadingSpace = lines.slice(fromPos, loc.start);

    if (leadingSpace.length === 1) {
      // If the leading space contains no newlines, then we want to
      // preserve it exactly as we found it.
      parts.push(leadingSpace);
    } else {
      // If the leading space contains newlines, then replace it
      // with just that many newlines, sans all other spaces.
      parts.push(new Array(leadingSpace.length).join("\n"));
    }
  }

  parts.push(print(commentPath));

  return concat(parts);
}

function isExpressionPosition(path: FastPathInstance) {
  const value = path.getValue();
  if (!n.Expression.check(value)) {
    return false;
  }
  // Expression nodes can also occur in name-only roles: identifiers may be
  // bindings, and literals may be property keys or static module sources.
  const name = path.getName();
  if (isFlowEnumInitializer(path)) {
    return false;
  }
  const parent = path.getParentNode();
  if (!parent) {
    return true;
  }
  if (
    (name === "moduleReference" && n.TSImportEqualsDeclaration.check(parent)) ||
    (name === "expression" && n.TSExternalModuleReference.check(parent))
  ) {
    return false;
  }
  if (name === "value" && n.ImportAttribute.check(parent)) {
    return false;
  }
  if (
    name === "value" &&
    n.FunctionExpression.check(value) &&
    (n.MethodDefinition.check(parent) ||
      ((n.Property.check(parent) || n.ObjectProperty.check(parent)) &&
        (types.getFieldValue(parent, "method") ||
          types.getFieldValue(parent, "kind") === "get" ||
          types.getFieldValue(parent, "kind") === "set")))
  ) {
    return false;
  }
  if (
    name === "source" &&
    (n.ImportDeclaration.check(parent) ||
      n.ExportNamedDeclaration.check(parent) ||
      n.ExportAllDeclaration.check(parent))
  ) {
    return false;
  }
  if (
    typeof name === "string" &&
    [
      "id",
      "param",
      "label",
      "local",
      "imported",
      "exported",
      "name",
      "typeName",
      "meta",
    ].includes(name)
  ) {
    return false;
  }
  if (
    typeof name === "number" &&
    ["params", "parameters"].some(
      (field) =>
        Array.isArray(parent[field]) && parent[field].indexOf(value) >= 0,
    )
  ) {
    return false;
  }
  if (n.FlowType.check(parent) || n.TSType.check(parent)) {
    return false;
  }
  if (n.Pattern.check(parent) && !n.Expression.check(parent)) {
    return n.AssignmentPattern.check(parent) && name === "right";
  }
  if ((name === "key" || name === "property") && !parent.computed) {
    return false;
  }
  if (name === "value" && n.ObjectPattern.check(path.getParentNode(1))) {
    return false;
  }
  if (parent.type === "TSParameterProperty" && name === "parameter") {
    return false;
  }
  return (
    parent.type !== "TSQualifiedName" &&
    parent.type !== "QualifiedTypeIdentifier"
  );
}

// Use the operand's source tokens, which remain available when it is moved
// under a builder-created root without a location.
function getCastBoundaries(path: FastPathInstance) {
  const value = path.getValue();
  const loc = value?.loc as (TokenizedLoc & { lines?: Lines }) | undefined;
  const tokens = loc?.tokens;
  if (
    !tokens ||
    !loc.lines ||
    !isExpressionPosition(path) ||
    !hasLeadingTypeComment(path)
  ) {
    return;
  }
  const index = getCastSourceIndex(path, tokens, loc.lines);

  let before = loc.start.token - 1;
  let after = loc.end.token;
  while (before >= 0 && isCommentToken(tokens[before])) --before;
  while (after < tokens.length && isCommentToken(tokens[after])) ++after;
  const open = tokens[before];
  const isParen = (token: Token | undefined, paren: string) =>
    token?.value === paren &&
    loc.lines?.sliceString(token.loc.start, token.loc.end) === paren;
  if (!isParen(open, "(") || !isParen(tokens[after], ")")) {
    return;
  }

  const annotations: ParsedComment[] = [];
  let owner = value;
  let parentIndex = path.stack.length - 3;
  while (owner) {
    const comments = types.getFieldValue(owner, "comments") || [];
    comments.forEach(function (comment: ParsedComment) {
      if (
        comment.leading &&
        comment.loc?.lines === loc.lines &&
        isTypeComment(comment)
      ) {
        annotations.push(comment);
      }
    });

    // Parsers can attach an annotation to a member expression rather than
    // its operand. Follow only ancestors beginning at the same opening run.
    owner = undefined;
    for (; parentIndex >= 0; parentIndex -= 2) {
      const parent = path.stack[parentIndex];
      if (n.Node.check(parent)) {
        owner = parent;
        parentIndex -= 2;
        break;
      }
    }
    const start = owner?.loc?.start?.token;
    if (
      owner?.loc?.tokens !== tokens ||
      !Number.isInteger(start) ||
      start < 0 ||
      start > before ||
      index.nonParen[before + 1] - index.nonParen[start]
    ) {
      break;
    }
  }

  const boundaries: {
    open: Token;
    close: Token;
    lines: Lines;
    annotation: ParsedComment;
  }[] = [];
  while (isParen(tokens[before], "(") && isParen(tokens[after], ")")) {
    if (nonExpressionParens.has(tokens[before])) break;
    let annotation: ParsedComment | undefined;
    annotations.forEach((comment) => {
      const end = (comment.loc as TokenizedLoc).end.token;
      if (
        comparePos(comment.loc.end, tokens[before].loc.start) <= 0 &&
        (!annotation || comparePos(annotation.loc.end, comment.loc.end) < 0) &&
        !(Number.isInteger(end)
          ? index.nonExpression[before + 1] - index.nonExpression[end]
          : tokens
              .slice(end, before + 1)
              .some((token) => nonExpressionParens.has(token)))
      ) {
        annotation = comment;
      }
    });
    if (!annotation) break;
    const previous = boundaries[boundaries.length - 1];
    if (previous?.annotation === annotation) {
      // A redundant grouping pair has no separate annotation. Keep its full
      // source envelope for comment placement, but emit just one pair.
      previous.open = tokens[before];
      previous.close = tokens[after];
    } else {
      boundaries.push({
        open: tokens[before],
        close: tokens[after],
        lines: loc.lines,
        annotation,
      });
    }
    --before;
    ++after;
    while (before >= 0 && isCommentToken(tokens[before])) --before;
    while (after < tokens.length && isCommentToken(tokens[after])) ++after;
  }
  return boundaries.length ? boundaries : undefined;
}

// ast-types treats the variables of a loop as a statement, but unlike after
// other statements, a //-style comment after them would hide the rest of the
// head.
export function isInLoopHead(path: FastPathInstance) {
  const name = path.getName();
  return (
    n.VariableDeclaration.check(path.getValue()) &&
    (name === "init" || name === "left")
  );
}

export function printComments(
  path: FastPathInstance,
  print: ReprintFunction,
): Lines {
  const value = path.getValue();
  const casts = getCastBoundaries(path);
  const innerLines = print(
    path,
    casts
      ? { avoidRootParens: true, parenthesizedByComments: true }
      : undefined,
  );
  const comments =
    (n.Node.check(value) || (value && isEnumPart(value))) &&
    types.getFieldValue(value, "comments");

  if (!comments || comments.length === 0) {
    return casts
      ? casts.reduce((lines) => concat(["(", lines, ")"]), innerLines)
      : innerLines;
  }

  const leadingParts: Lines[] = [];
  const insideParts = (casts || []).map(() => ({
    leading: [] as Lines[],
    trailing: [] as Lines[],
    endsWithLineComment: false,
  }));
  const trailingParts: (string | Lines)[] = [innerLines];
  const isStatement = n.Statement.check(value) && !isInLoopHead(path);
  let endsWithLineComment = false;

  path.each(function (commentPath) {
    const comment = commentPath.getValue();
    const leading = types.getFieldValue(comment, "leading");
    const trailing = types.getFieldValue(comment, "trailing");
    const isBlockComment =
      comment.type === "Block" || comment.type === "CommentBlock";
    const insideCast = casts?.findIndex(
      (cast) =>
        comment.loc?.lines === cast.lines &&
        comparePos(cast.open.loc.end, comment.loc.start) <= 0 &&
        comparePos(comment.loc.end, cast.close.loc.start) <= 0,
    );

    if (insideCast !== undefined && insideCast >= 0) {
      const parts = insideParts[insideCast];
      if (leading || (trailing && !isStatement && !isBlockComment)) {
        parts.leading.push(printLeadingComment(commentPath, print));
      } else if (trailing) {
        parts.trailing.push(printTrailingComment(commentPath, print));
        parts.endsWithLineComment = !isBlockComment;
      }
      return;
    }

    if (leading || (trailing && !isStatement && !isBlockComment)) {
      leadingParts.push(printLeadingComment(commentPath, print));
    } else if (trailing) {
      trailingParts.push(printTrailingComment(commentPath, print));
      endsWithLineComment = !isBlockComment;
    }
  }, "comments");

  insideParts.forEach((parts) => {
    trailingParts[0] = concat([
      "(",
      ...parts.leading,
      trailingParts[0],
      ...parts.trailing,
      parts.endsWithLineComment ? "\n" : "",
      ")",
    ]);
  });

  // Type parameters are a statement to ast-types as well, but the parameters
  // or the rest of the class come after them.
  if (endsWithLineComment && n.TSTypeParameterDeclaration.check(value)) {
    trailingParts.push("\n");
  }

  return concat([...leadingParts, ...trailingParts]);
}
