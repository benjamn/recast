import invariant from "tiny-invariant";
import * as types from "ast-types";
const n = types.namedTypes;
const isArray = types.builtInTypes.array;
const isObject = types.builtInTypes.object;
import type { FastPathInstance } from "./fast-path";
import type { PrintFunction } from "./printer";
import { Lines, concat } from "./lines";
import {
  comparePos,
  fixFaultyLocations,
  getParentExportDeclaration,
  isExportDeclaration,
  isEnumPart,
  isShorthandProperty,
} from "./util";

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

// The .loc of exported declarations, which fixFaultyLocations removes.
const declarationLocs = new WeakMap<Node, Loc>();

// TODO Move a non-caching implementation of this function into ast-types,
// and implement a caching wrapper function here.
function getSortedChildNodes(node: Node, lines: Lines, resultArray?: Node[]) {
  if (!node) {
    return resultArray;
  }

  // The locations of a node with cached child nodes are fixed already. This
  // function runs for every comment, so don't go through them again.
  const cachedChildNodes = !resultArray && childNodesCache.get(node);
  if (cachedChildNodes) {
    return cachedChildNodes;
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
  }

  let names: string[];
  if (isArray.check(node)) {
    names = Object.keys(node);
  } else if (isObject.check(node)) {
    names = isEnumPart(node)
      ? ["id", "init", "members"]
      : types.getFieldNames(node).filter((name) => isEnumerable(node, name));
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

// The deprecated properties of typescript-eslint are not enumerable. They
// return copies of nodes, and comments attached to those would be lost.
function isEnumerable(node: object, name: string) {
  return Object.prototype.propertyIsEnumerable.call(node, name);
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
  return n.Function.check(owner?.value) ||
    owner?.value?.type === "TSEmptyBodyFunctionExpression"
    ? owner.value
    : owner;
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

// Checks whether this is a //-style comment directly after the colon of a switch
// case, as in `case 1: // one`. It describes the case, not its first statement.
// A case without statements ends at the colon, so the comment comes after it.
function isAfterCaseColon(comment: ParsedComment, lines: Lines) {
  const { type, loc, enclosingNode } = comment;
  if (
    !n.SwitchCase.check(enclosingNode) ||
    (type !== "Line" && type !== "CommentLine")
  ) {
    return false;
  }

  const pos = lines.skipSpaces(loc.start, true);
  return (
    !!pos &&
    pos.line === loc.start.line &&
    lines.prevPos(pos) &&
    lines.charAt(pos) === ":"
  );
}

function withoutTemplateText(node?: Node) {
  return n.TemplateElement.check(node) ? undefined : node;
}

export function attach(comments: any[], ast: Node, lines: Lines) {
  if (!isArray.check(comments)) {
    return;
  }

  const tiesToBreak: ParsedComment[] = [];
  const aloneInParens = findCommentsAloneInParens(comments, lines);

  comments.forEach(function (comment: ParsedComment) {
    comment.loc.lines = lines;
    decorateComment(ast, comment, lines);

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
    } else if (en && isAfterCaseColon(comment, lines)) {
      breakTies(tiesToBreak, lines);
      addDanglingComment(en, comment);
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
    case "PropertyDefinition":
    case "AccessorProperty":
    case "TSAbstractMethodDefinition":
    case "TSAbstractPropertyDefinition":
    case "TSAbstractAccessorProperty":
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
    comment.loc.start.column > fn.loc!.start.column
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
      --indexOfFirstLeadingComment;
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

// Whether this is a comment on one of the children of a JSX element, where it
// would be text without braces around it.
function isBetweenJSXChildren(commentPath: FastPathInstance) {
  const parent: any = commentPath.getParentNode();
  return (
    (n.JSXElement.check(parent) || n.JSXFragment.check(parent)) &&
    isArray.check(parent.children) &&
    parent.children.includes(commentPath.getNode())
  );
}

function printJSXComment(commentPath: FastPathInstance, print: PrintFunction) {
  const { type, value } = commentPath.getValue();
  const lines = print(commentPath);
  if (type !== "Line" && type !== "CommentLine") {
    return concat(["{", lines, "}"]);
  }
  if (value.includes("*/")) {
    return concat(["{", lines, "\n}"]);
  }
  const text = lines.slice({ line: 1, column: 2 }).trimRight();
  return concat(["{/*", text, " */}"]);
}

function printLeadingComment(
  commentPath: FastPathInstance,
  print: PrintFunction,
) {
  const comment = commentPath.getValue();
  n.Comment.assert(comment);

  const loc = comment.loc;
  const lines = loc && loc.lines;
  const isInJSX = isBetweenJSXChildren(commentPath);
  const parts: (string | Lines)[] = [
    isInJSX ? printJSXComment(commentPath, print) : print(commentPath),
  ];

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
      // preserve it exactly as we found it. In JSX, it would be text.
      if (!isInJSX) parts.push(trailingSpace);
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
  afterLineComment: boolean,
) {
  const comment = commentPath.getValue();
  n.Comment.assert(comment);

  const loc = comment.loc;
  const lines = loc && loc.lines;
  const isInJSX = isBetweenJSXChildren(commentPath);
  const parts: (string | Lines)[] = [];

  if (lines instanceof Lines) {
    const fromPos = lines.skipSpaces(loc.start, true) || lines.firstPos();
    const leadingSpace = lines.slice(fromPos, loc.start);

    if (leadingSpace.length === 1 && !afterLineComment) {
      // If the leading space contains no newlines, then we want to
      // preserve it exactly as we found it. In JSX, it would be text.
      if (!isInJSX) parts.push(leadingSpace);
    } else {
      // If the leading space contains newlines, then replace it
      // with just that many newlines, sans all other spaces. After a
      // //-style comment, there has to be at least one.
      parts.push(new Array(Math.max(leadingSpace.length, 2)).join("\n"));
    }
  } else if (afterLineComment) {
    // On the line of a //-style comment, this one would become a part of it.
    parts.push("\n");
  }

  parts.push(
    isInJSX ? printJSXComment(commentPath, print) : print(commentPath),
  );

  return concat(parts);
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

// Whether this is a declaration that was not exported in the source. Its comments
// belong around the whole export, as in `/* a */ export const b = 1`.
export function isNewlyExported(path: FastPathInstance) {
  const declaration = path.getValue();
  const original = declaration?.original;
  return (
    !!getParentExportDeclaration(path) &&
    n.Statement.check(declaration) &&
    // The originals of exported declarations have no .loc, see fixFaultyLocations.
    (!original || !!original.loc)
  );
}

export function printComments(
  path: FastPathInstance,
  print: PrintFunction,
): Lines {
  const value = path.getValue();
  const innerLines = print(path);
  const comments =
    (n.Node.check(value) || (value && isEnumPart(value))) &&
    types.getFieldValue(value, "comments");

  // The comments of a newly exported declaration are printed in genericPrint.
  if (!comments || comments.length === 0 || isNewlyExported(path)) {
    return innerLines;
  }

  const leadingParts: Lines[] = [];
  const trailingParts: (string | Lines)[] = [innerLines];
  const isStatement = n.Statement.check(value) && !isInLoopHead(path);
  let endsWithLineComment = false;

  if (n.SwitchCase.check(value) && value.consequent.length === 0) {
    // Without statements, the comment after the colon is the last thing in
    // innerLines.
    endsWithLineComment = comments.some(
      ({ type, leading, trailing }: any) =>
        !leading && !trailing && (type === "Line" || type === "CommentLine"),
    );
  }

  path.each(function (commentPath) {
    const comment = commentPath.getValue();
    const leading = types.getFieldValue(comment, "leading");
    const trailing = types.getFieldValue(comment, "trailing");
    const isBlockComment =
      comment.type === "Block" || comment.type === "CommentBlock";

    if (leading || (trailing && !isStatement && !isBlockComment)) {
      leadingParts.push(printLeadingComment(commentPath, print));
    } else if (trailing) {
      trailingParts.push(
        printTrailingComment(commentPath, print, endsWithLineComment),
      );
      endsWithLineComment = !isBlockComment;
    }
  }, "comments");

  // Type parameters are a statement to ast-types as well, but the parameters
  // or the rest of the class come after them.
  if (endsWithLineComment && n.TSTypeParameterDeclaration.check(value)) {
    trailingParts.push("\n");
  }

  return concat([...leadingParts, ...trailingParts]);
}
