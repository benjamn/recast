import invariant from "tiny-invariant";
import * as linesModule from "./lines";
import * as types from "ast-types";
const Printable = types.namedTypes.Printable;
const ArrowFunctionExpression = types.namedTypes.ArrowFunctionExpression;
const BreakStatement = types.namedTypes.BreakStatement;
const Comment = types.namedTypes.Comment;
const ContinueStatement = types.namedTypes.ContinueStatement;
const Expression = types.namedTypes.Expression;
const FlowType = types.namedTypes.FlowType;
const NewExpression = types.namedTypes.NewExpression;
const ReturnStatement = types.namedTypes.ReturnStatement;
const SourceLocation = types.namedTypes.SourceLocation;
const TemplateElement = types.namedTypes.TemplateElement;
const YieldExpression = types.namedTypes.YieldExpression;
import {
  canOmitArrowParens,
  canOmitFunctionTypeParens,
  comparePos,
  copyPos,
  getParentExportDeclaration,
  hasDefiniteAssertion,
  hasDefiniteToken,
  hasDanglingElse,
  indexOfTokenAfter,
  isCommentToken,
  isShorthandProperty,
  isShorthandSpecifier,
} from "./util";
import FastPath, {
  FastPathInstance,
  hasGroupingParensAt,
  hasParensAt,
} from "./fast-path";
import {
  dependsOnGrouping,
  endsWithInstantiation,
  endsWithUnsafeBareNew,
  functionTypeNeedsParens,
  hadParensAroundParam,
  inherit,
  isArrowFunctionType,
  isRestrictedOnlyByForInit,
  kindOf,
  lacksArguments,
  needsTwoPairsOfParens,
  startsWithParamName,
  wasParsedWithoutParensAtStart,
  wouldTakeArrow,
} from "./precedence";
import type { Frame } from "./precedence";
import { isInLoopHead } from "./comments";
import type { ReprintFunction } from "./printer";
const { Statement } = types.namedTypes;
const isObject = types.builtInTypes.object;
const isArray = types.builtInTypes.array;
const isString = types.builtInTypes.string;
const isEnumerable = Object.prototype.propertyIsEnumerable;
// Lines.charAt returns one UTF-16 code unit, so either half of an astral
// identifier can appear at the edge of a replacement.
const riskyAdjoiningCharExp = /[$\p{ID_Continue}\p{Surrogate}]/u;

type Comment = types.namedTypes.Comment;
type Lines = linesModule.Lines;
type Node = types.namedTypes.Node;
type Loc = types.namedTypes.SourceLocation;
type Pos = types.namedTypes.Position;

interface Replacement {
  lines: Lines;
  start: Pos;
  end: Pos;
}

/** A new node to print over the source of an old one. */
interface Reprint {
  oldPath: FastPathInstance;
  newPath: FastPathInstance;
}

interface PatcherType {
  replace(loc: Loc, lines: string | Lines): void;
  get(loc?: Loc): Lines;
  tryToReprintComments(
    newNode: any,
    oldNode: any,
    print: ReprintFunction,
  ): boolean;
  deleteComments(node: any): void;
}

interface PatcherConstructor {
  new (lines: Lines): PatcherType;
}

const Patcher = function Patcher(this: PatcherType, lines: Lines) {
  invariant(this instanceof Patcher);
  invariant(lines instanceof linesModule.Lines);

  const self = this,
    replacements: Replacement[] = [];

  self.replace = function (loc, lines) {
    if (isString.check(lines)) lines = linesModule.fromString(lines);

    replacements.push({
      lines: lines,
      start: loc.start,
      end: loc.end,
    });
  };

  self.get = function (loc) {
    // If no location is provided, return the complete Lines object.
    loc = loc || {
      start: { line: 1, column: 0 },
      end: { line: lines.length, column: lines.getLineLength(lines.length) },
    };

    let sliceFrom = loc.start,
      toConcat: Lines[] = [];

    function pushSlice(from: Pos, to: Pos) {
      invariant(comparePos(from, to) <= 0);
      toConcat.push(lines.slice(from, to));
    }

    replacements
      .sort((a, b) => comparePos(a.start, b.start))
      .forEach(function (rep) {
        if (comparePos(sliceFrom, rep.start) > 0) {
          // Ignore nested replacement ranges.
        } else {
          pushSlice(sliceFrom, rep.start);
          toConcat.push(rep.lines);
          sliceFrom = rep.end;
        }
      });

    pushSlice(sliceFrom, loc.end);

    return linesModule.concat(toConcat);
  };
} as unknown as PatcherConstructor;
export { Patcher };

const Pp: PatcherType = Patcher.prototype;

Pp.tryToReprintComments = function (newNode, oldNode, print) {
  const patcher = this;

  if (!newNode.comments && !oldNode.comments) {
    // We were (vacuously) able to reprint all the comments!
    return true;
  }

  const reprints: Reprint[] = [];
  const ableToReprintComments = findCommentReprints(newNode, oldNode, reprints);

  if (ableToReprintComments && reprints.length > 0) {
    reprints.forEach(function (reprint) {
      const oldComment = reprint.oldPath.getValue();
      invariant(oldComment.leading || oldComment.trailing);
      patcher.replace(
        oldComment.loc,
        // Comments can't have .comments, so it doesn't matter whether we
        // print with comments or without.
        print(reprint.newPath).indentTail(oldComment.loc.indent),
      );
    });
  }

  return ableToReprintComments;
};

// Get all comments that are either leading or trailing, ignoring any
// comments that occur inside node.loc. Returns an empty array for nodes
// with no leading or trailing comments.
function getSurroundingComments(node: any) {
  const result: Comment[] = [];
  if (node.comments && node.comments.length > 0) {
    node.comments.forEach(function (comment: Comment) {
      if (comment.leading || comment.trailing) {
        result.push(comment);
      }
    });
  }
  return result;
}

function findCommentReprints(newNode: any, oldNode: any, reprints: Reprint[]) {
  const newPath = FastPath.from(newNode);
  const oldPath = FastPath.from(oldNode);

  newPath.stack.push("comments", getSurroundingComments(newNode));
  oldPath.stack.push("comments", getSurroundingComments(oldNode));

  // No need to pop anything from newPath.stack or oldPath.stack, since
  // newPath and oldPath are fresh local variables.
  return findArrayReprints(newPath, oldPath, reprints);
}

// Whether newNode has comments that can't all be kept as they are in oldNode.
function hasNewComments(newNode: any, oldNode: any) {
  const reprints: Reprint[] = [];
  return (
    getSurroundingComments(newNode).length > 0 &&
    (!findCommentReprints(newNode, oldNode, reprints) || reprints.length > 0)
  );
}

Pp.deleteComments = function (node) {
  if (!node.comments) {
    return;
  }

  const patcher = this;

  node.comments.forEach(function (comment: Comment) {
    if (comment.leading) {
      // Delete leading comments along with any trailing whitespace they
      // might have.
      patcher.replace(
        {
          start: comment.loc!.start,
          end: node.loc.lines.skipSpaces(comment.loc!.end, false, false),
        },
        "",
      );
    } else if (comment.trailing) {
      // Delete trailing comments along with any leading whitespace they
      // might have.
      patcher.replace(
        {
          start: node.loc.lines.skipSpaces(comment.loc!.start, true, false),
          end: comment.loc!.end,
        },
        "",
      );
    }
  });
};

function isCommentOutside(node: unknown, { start, end }: Loc) {
  return (
    Comment.check(node) &&
    (comparePos(node.loc!.end, start) <= 0 ||
      comparePos(node.loc!.start, end) >= 0)
  );
}

// The source of a Flow function type fits only where it needs an arrow too,
// unlike the `(): T` of a method or declared function. After `?` it also needs
// parentheses, because Babel parses `?A => B` as `(?A) => B`.
function canReuseFunctionType(path: FastPathInstance, orig: any) {
  const { loc, returnType } = orig;
  if (!isArrowFunctionType(path) || !returnType?.loc) return false;

  const tokens = loc.tokens
    .slice(loc.start.token, returnType.loc.start.token)
    .filter((token: any) => !isCommentToken(token))
    .map((token: any) => token.value);
  const arrow = tokens.lastIndexOf("=>");
  if (arrow < 0 || tokens.lastIndexOf(":") > arrow) return false;

  return (
    path.getParentNode()?.type !== "NullableTypeAnnotation" ||
    (/^[(<]$/.test(tokens[0]) && tokens[arrow - 1] === ")")
  );
}

// The source of the `this` parameter of a Flow function type starts with the
// word this, which is not in its node, so it can't be used for another
// parameter, or the other way around.
function canReuseFunctionTypeParam(path: FastPathInstance, orig: any) {
  const typeLoc = orig.typeAnnotation?.loc;
  const wasThis =
    !orig.name &&
    Boolean(typeLoc) &&
    comparePos(orig.loc.start, typeLoc.start) < 0;
  return wasThis === (path.getName() === "this");
}

// Leave decorators and their comments out of the source of a class, along with
// the spaces after them. Where they sat between two tokens, as in
// `abstract/* 1 */class`, a single space keeps those tokens apart.
function removeDecorators(
  lines: Lines,
  origLoc: Loc,
  decorators: Node[] | undefined,
  patcher: PatcherType,
) {
  const ranges: { start: Pos; end: Pos }[] = [];
  (decorators || [])
    .flatMap((decorator: Node) => [decorator, ...(decorator.comments || [])])
    .map(({ loc }) => ({ start: loc!.start, end: loc!.end }))
    .sort((a, b) => comparePos(a.start, b.start))
    .forEach(function (range) {
      const last = ranges[ranges.length - 1];
      if (last && comparePos(range.start, lines.skipSpaces(last.end)!) <= 0) {
        if (comparePos(range.end, last.end) > 0) last.end = range.end;
      } else {
        ranges.push(range);
      }
    });

  ranges.forEach(function ({ start, end }) {
    const afterToken =
      comparePos(start, origLoc.start) > 0 &&
      comparePos(lines.skipSpaces(start, true)!, start) === 0;
    if (!afterToken) {
      patcher.replace({ start, end: lines.skipSpaces(end)! }, "");
    } else {
      patcher.replace({ start, end }, /\S/.test(lines.charAt(end)) ? " " : "");
    }
  });
}

export function getReprinter(path: FastPathInstance, avoidRootParens = false) {
  invariant(path instanceof FastPath);

  // Make sure that this path refers specifically to a Node, rather than
  // some non-Node subproperty of a Node.
  const node = path.getValue();
  if (!Printable.check(node)) return;

  const orig = (node as any).original;
  const origLoc = orig && orig.loc;
  const lines = origLoc && origLoc.lines;
  const reprints: Reprint[] = [];

  if (!lines) return;

  if (
    types.namedTypes.FunctionTypeAnnotation.check(node) &&
    !canReuseFunctionType(path, orig)
  ) {
    return;
  }

  if (
    types.namedTypes.FunctionTypeParam.check(node) &&
    !canReuseFunctionTypeParam(path, orig)
  ) {
    return;
  }

  // Without its own `()`, `new A<T>` can't be moved to just anywhere.
  if (
    !avoidRootParens &&
    kindOf(node).isExpression &&
    endsWithUnsafeBareNew(path)
  ) {
    return;
  }

  if (!findReprints(path, reprints)) return;

  // The comments before and after this node are outside origLoc, so they
  // can't be patched here. They are printed together with the node instead,
  // see printComments and tryToReprintComments.
  const innerReprints = reprints.filter(
    (reprint) => !isCommentOutside(reprint.oldPath.getValue(), origLoc),
  );

  return function (print: ReprintFunction) {
    const patcher = new Patcher(lines);

    // An export declaration prints the decorators of its class before the
    // `export` keyword, so if the class was not exported before, leave them
    // and their comments out of its source.
    if (getParentExportDeclaration(path)) {
      removeDecorators(lines, origLoc, orig.decorators, patcher);
    }

    innerReprints.forEach(function (reprint) {
      const newNode = reprint.newPath.getValue();
      const oldNode = reprint.oldPath.getValue();

      SourceLocation.assert(oldNode.loc, true);

      const needToPrintNewPathWithComments = !patcher.tryToReprintComments(
        newNode,
        oldNode,
        print,
      );

      if (needToPrintNewPathWithComments) {
        // Since we were not able to preserve all leading/trailing
        // comments, we delete oldNode's comments, print newPath with
        // comments, and then patch the resulting lines where oldNode used
        // to be.
        patcher.deleteComments(oldNode);
      }

      const hasGroupingParens = reprint.oldPath.hasGroupingParens();
      // Nothing else has these copies, and their stacks only get longer.
      reprint.newPath.held = reprint.newPath.stack.length;
      reprint.oldPath.held = reprint.oldPath.stack.length;
      rememberParens(reprint.newPath, reprint.oldPath);
      let newLines = print(reprint.newPath, {
        includeComments: needToPrintNewPathWithComments,
        // If the oldNode we're replacing already had parentheses, we may
        // not need to print the new node with any extra parentheses,
        // because the existing parentheses will suffice. However, if the
        // newNode has a different type than the oldNode, let the printer
        // decide if reprint.newPath needs parentheses, as usual.
        avoidRootParens:
          hasGroupingParens ||
          (oldNode.type === newNode.type &&
            (reprint.oldPath.hasParens() ||
              // The source shows which parentheses its parser can do without.
              (newNode.type === "FunctionTypeAnnotation" &&
                !newNode.extra?.parenthesized &&
                !functionTypeNeedsParens(reprint.newPath, reprint.oldPath)))),
      }).indentTail(oldNode.loc.indent);

      if (
        keepsParensAroundParam(reprint.newPath, reprint.oldPath) &&
        // Source like `(?A) | B` needs no more than the pair it is in.
        newLines.charAt(newLines.firstPos()) !== "(" &&
        (newNode.type === "FunctionTypeParam"
          ? reprint.newPath.call(needsTwoPairsOfParens, "typeAnnotation")
          : needsTwoPairsOfParens(reprint.newPath))
      ) {
        newLines = linesModule.concat(["(", newLines, ")"]);
      }

      // A line break directly after throw is a syntax error.
      if (
        newLines.length > 1 &&
        newLines.startsWithComment() &&
        isUnparenthesizedThrowArgument(reprint.oldPath)
      ) {
        newLines = linesModule.concat(["(", newLines, ")"]);
      }

      // Where the source goes on, once the comments of oldNode are deleted.
      const loc = needToPrintNewPathWithComments
        ? getLocWithComments(oldNode)
        : oldNode.loc;
      const nls =
        needsLeadingSpace(lines, loc, newLines) &&
        // `A<<T>() => B>` is fine where it doesn't get parentheses.
        !(
          newNode.type === "FunctionTypeAnnotation" &&
          newLines.charAt(newLines.firstPos()) === "<"
        );
      const nts =
        needsTrailingSpace(lines, loc, newLines) ||
        // `a<T>==b` would be tokenized as `a<T >= =b`.
        (lines.charAt(loc.end) === "=" && endsWithInstantiation(newNode)) ||
        // In `/a/in b`, the `in` would be read as flags.
        (newNode.type !== "TemplateElement" &&
          riskyAdjoiningCharExp.test(lines.charAt(loc.end)) &&
          endsWithRegExp(newNode, newLines));

      // If we try to replace the argument of a ReturnStatement like
      // return"asdf" with e.g. a literal null expression, we run the risk
      // of ending up with returnnull, so we need to add an extra leading
      // space in situations where that might happen. Likewise for
      // "asdf"in obj. See #170. The text of a TemplateElement can't fuse
      // with the code around it, and a space added there would become part
      // of the string.
      if ((nls || nts) && !TemplateElement.check(oldNode)) {
        const newParts = [];
        nls && newParts.push(" ");
        newParts.push(newLines);
        nts && newParts.push(" ");
        newLines = linesModule.concat(newParts);
      }

      newLines = addMissingSemicolon(
        lines,
        loc.end,
        reprint.newPath,
        newLines,
        innerReprints,
      );

      // Where code follows on the same line, keep it out of the comment.
      // Past the end of origLoc, that code isn't part of what is printed here.
      const next = lines.skipSpaces(loc.end);
      if (
        next?.line === loc.end.line &&
        comparePos(next, origLoc.end) < 0 &&
        endsWithLineComment(newNode, newLines)
      ) {
        const indent = lines.getIndentAt(oldNode.loc.start.line);
        patcher.replace(
          { start: oldNode.loc.start, end: next },
          linesModule.concat([newLines, "\n", " ".repeat(indent)]),
        );
        return;
      }

      patcher.replace(oldNode.loc, newLines);
    });

    // Recall that origLoc is the .loc of an ancestor node that is
    // guaranteed to contain all the reprinted nodes and comments.
    const patchedLines = patcher.get(origLoc).indentTail(-orig.loc.indent);

    if (!avoidRootParens && path.needsParens()) {
      const pairs = needsTwoPairsOfParens(path) ? 2 : 1;
      return linesModule.concat([
        "(".repeat(pairs),
        patchedLines,
        ")".repeat(pairs),
      ]);
    }

    return patchedLines;
  };
}

// Whether what was printed for a node ends in one of its //-style comments.
// Many kinds of nodes can end in the comment of a node within them.
function endsWithLineComment(node: any, lines: Lines) {
  // Printing may turn the tabs of a comment into spaces.
  const squash = (text: string) => text.replace(/\s+/g, "");
  const lastLine = squash(
    lines.slice({ line: lines.length, column: 0 }).toString(),
  );
  let found = false;
  if (lastLine.includes("//")) {
    types.visit(node, {
      visitComment(path) {
        const { type, leading, value } = path.value;
        // A line break follows a leading comment.
        if (!leading && (type === "Line" || type === "CommentLine")) {
          const text = "//" + squash(value);
          const index = lastLine.lastIndexOf(text);
          // Only semicolons and block comments may follow, or the text is
          // that of a string, for example.
          found ||=
            index >= 0 &&
            /^(;|\/\*.*?\*\/)*$/.test(lastLine.slice(index + text.length));
        }
        return false;
      },
    });
  }
  return found;
}

function isUnparenthesizedThrowArgument(path: any) {
  return (
    path.getName() === "argument" &&
    path.getParentNode()?.type === "ThrowStatement" &&
    !path.hasParens()
  );
}

// The .loc of a node with those of its comments that Patcher#deleteComments
// deletes, as long as there is nothing else in between.
function getLocWithComments(node: any): Loc {
  const { lines } = node.loc;
  let { start, end } = node.loc;
  const comments: Comment[] = node.comments || [];
  for (const { leading, loc } of [...comments].reverse()) {
    const next = leading && lines.skipSpaces(loc!.end, false, false);
    if (next && comparePos(next, start) === 0) start = loc!.start;
  }
  for (const { trailing, loc } of comments) {
    const previous = trailing && lines.skipSpaces(loc!.start, true, false);
    if (previous && comparePos(previous, end) === 0) end = loc!.end;
  }
  return { start, end };
}

// Whether the code of a node ends with a regular expression without flags. What
// else can end with a slash is a comment.
function endsWithRegExp(node: any, lines: Lines) {
  const pos = lines.lastPos();
  return (
    lines.prevPos(pos) &&
    lines.charAt(pos) === "/" &&
    !node.comments?.some((comment: Comment) => comment.trailing)
  );
}

// Pairs of characters that would change meaning if printed side by side:
// `- -a`, `a < <T>b`, `a / /r/` and `{ a: ::b.c }`.
const riskyAdjoiningPairs = ["++", "--", "<<", "//", "::"];

// If the last character before oldLoc and the first character of newLines
// are both identifier characters, or one of riskyAdjoiningPairs, they must be
// separated by a space, otherwise they will most likely get fused together
// into a single token.
function needsLeadingSpace(oldLines: Lines, oldLoc: Loc, newLines: Lines) {
  const posBeforeOldLoc = copyPos(oldLoc.start);

  // The character just before the location occupied by oldNode.
  const charBeforeOldLoc =
    oldLines.prevPos(posBeforeOldLoc) && oldLines.charAt(posBeforeOldLoc);

  // First character of the reprinted node.
  const newFirstPos = newLines.firstPos();
  const newFirstChar = newLines.charAt(newFirstPos);

  if (charBeforeOldLoc === "/" && oldLines.prevPos(posBeforeOldLoc)) {
    // The slash of `/*c*/` doesn't begin another comment.
    if (oldLines.charAt(posBeforeOldLoc) === "*") return false;
  }

  // In scripts, `<!--` begins a comment.
  if (charBeforeOldLoc === "<" && newFirstChar === "!") {
    const { line, column } = newFirstPos;
    const newStart = newLines.slice(newFirstPos, { line, column: column + 3 });
    return newStart.toString() === "!--";
  }

  return (
    charBeforeOldLoc &&
    newFirstChar &&
    ((riskyAdjoiningCharExp.test(charBeforeOldLoc) &&
      riskyAdjoiningCharExp.test(newFirstChar)) ||
      riskyAdjoiningPairs.includes(charBeforeOldLoc + newFirstChar))
  );
}

// If the last character of newLines and the first character after oldLoc
// are both identifier characters, they must be separated by a space,
// otherwise they will most likely get fused together into a single token.
function needsTrailingSpace(oldLines: Lines, oldLoc: Loc, newLines: Lines) {
  // The character just after the location occupied by oldNode.
  const charAfterOldLoc = oldLines.charAt(oldLoc.end);

  const newLastPos = newLines.lastPos();

  // Last character of the reprinted node.
  const newLastChar =
    newLines.prevPos(newLastPos) && newLines.charAt(newLastPos);

  // A non-null assertion must not fuse with a following `=` into `!=`.
  if (newLastChar === "!" && charAfterOldLoc === "=") {
    return true;
  }

  return (
    newLastChar &&
    riskyAdjoiningCharExp.test(newLastChar) &&
    charAfterOldLoc &&
    riskyAdjoiningCharExp.test(charAfterOldLoc)
  );
}

// A statement or class member that was at the end of a line or block may have no
// semicolon. If it is moved to the place of one with more code after it on the
// same line, as in `{ a(); b() }`, this adds the semicolon.
function addMissingSemicolon(
  oldLines: Lines,
  oldEnd: Pos,
  newPath: FastPathInstance,
  newLines: Lines,
  reprints: Reprint[],
) {
  const node: any = newPath.getValue();
  if (
    !(Statement.check(node) || node.type === "Directive") ||
    isInLoopHead(newPath)
  ) {
    return newLines;
  }

  const next = oldLines.skipSpaces(oldEnd);
  if (!next || next.line !== oldEnd.line) {
    return newLines;
  }

  const restOfLine = oldLines
    .sliceString(next, {
      line: next.line,
      column: oldLines.getLineLength(next.line),
    })
    .replace(/^(\s|\/\*.*?\*\/)+/, "");
  if (
    (restOfLine === "" || restOfLine.startsWith("//")) &&
    // If these comments belong to a node that is replaced as well, the line
    // break after them is deleted together with them.
    !reprints.some(
      ({ oldPath }) =>
        comparePos(getLocWithComments(oldPath.getValue()).start, next) === 0,
    )
  ) {
    return newLines;
  }

  let last = node;
  for (let next = node; next; next = getLastStatement(next)) {
    last = next;
  }

  if (!needsSemicolon(last) || /^[;,}]/.test(restOfLine)) {
    return newLines;
  }

  const text = newLines.toString({ lineTerminator: "\n" });
  const code = removeTrailingComments(text, node);
  if (code.endsWith(";")) {
    return newLines;
  }

  const [restOfCodeLine, ...linesBelow] = text.slice(code.length).split("\n");
  const line = newLines.length - linesBelow.length;
  const codeEnd = {
    line,
    column: newLines.getLineLength(line) - restOfCodeLine.length,
  };
  return linesModule.concat([
    newLines.slice(newLines.firstPos(), codeEnd),
    ";",
    newLines.slice(codeEnd),
  ]);
}

// Whitespace, comments, strings or else a single character.
const tokenExp =
  /\s+|\/\/.*|\/\*[^]*?\*\/|"[^"\\]*(?:\\[^][^"\\]*)*"|'[^'\\]*(?:\\[^][^'\\]*)*'|[^]/y;

// The text of a template up to the next expression or the end.
const templateTextExp = /[^`\\$]*(?:(?:\\[^]|\$(?!\{))[^`\\$]*)*(?:`|\$\{)?/y;

// Returns the printed code of a node without the comments at the end, which can
// belong to any of the nodes that end there, as in `if (a) b(); /* c */`. Only a
// scan from the start can tell them from the end of a string, a template or a
// regular expression with the same text.
function removeTrailingComments(text: string, node: any) {
  const literals = getSpecialLiterals(node);
  const braces: string[] = [];
  let pos = 0;
  const next = (exp: RegExp) => {
    exp.lastIndex = pos;
    const [match] = exp.exec(text)!;
    pos += match.length;
    return match;
  };

  let codeEnd = 0;
  while (pos < text.length) {
    const isAfterTag = pos === codeEnd && /[>}]/.test(text.charAt(pos - 1));
    const literalEnd = findLiteralEnd(text, pos, literals, isAfterTag);
    if (literalEnd) {
      pos = codeEnd = literalEnd;
      continue;
    }

    const token = next(tokenExp);
    if (/^(\s|\/\/|\/\*)/.test(token)) continue;

    if (token === "{") {
      braces.push(token);
    } else if (token === "`" || (token === "}" && braces.pop() === "${")) {
      if (next(templateTextExp).endsWith("${")) braces.push("${");
    }
    codeEnd = pos;
  }
  return text.slice(0, codeEnd);
}

interface SpecialLiteral {
  isJSXText: boolean;
  // The ways in which it can be printed, as lists of the characters except for
  // whitespace, which can differ as well.
  texts: string[][];
}

// Returns the literals in this node that can't be recognized without knowing
// the syntax around them: regular expressions, JSX text and the strings of JSX
// attributes, where a backslash has no special meaning. Unlike types.visit, this
// does not add any missing fields to the nodes.
function getSpecialLiterals(value: any, result: SpecialLiteral[] = []) {
  if (isArray.check(value)) {
    value.forEach((item) => getSpecialLiterals(item, result));
  } else if (types.namedTypes.Node.check(value)) {
    const node: any = value;
    const texts = getSpecialTexts(node)
      .map((text) => (text || "").replace(/\s+/g, "").split(""))
      .filter((chars) => chars.length > 0);
    if (texts.length > 0) {
      result.push({ isJSXText: node.type === "JSXText", texts });
    }
    for (const name of types.getFieldNames(node)) {
      if (name !== "comments") {
        getSpecialLiterals(node[name], result);
      }
    }
  }
  return result;
}

// Returns the ways in which a special literal can be printed.
function getSpecialTexts(node: any): (string | undefined)[] {
  const { type, value, extra, raw } = node;
  if (type === "JSXText") {
    return [extra?.raw, raw, value];
  }
  if (type === "JSXAttribute" && typeof value?.value === "string") {
    const string = value.value;
    return string.includes("\\")
      ? [value.extra?.raw, value.raw, `"${string}"`, `'${string}'`]
      : [];
  }
  const regExp = type === "RegExpLiteral" ? node : node.regex;
  if (regExp || value instanceof RegExp) {
    const { pattern, flags } = regExp || {};
    return [
      extra?.raw,
      raw,
      regExp ? `/${pattern}/${flags || ""}` : `${value}`,
    ];
  }
  return [];
}

// If one of these literals starts at this position, returns where it ends, and
// removes it from the list, because each of them occurs only once.
function findLiteralEnd(
  text: string,
  start: number,
  literals: SpecialLiteral[],
  isAfterTag: boolean,
): number | null {
  const isComment = /^\/[/*]/.test(text.slice(start, start + 2));
  for (const [index, { isJSXText, texts }] of literals.entries()) {
    for (const chars of texts) {
      if (isJSXText ? !isAfterTag : isComment || text[start] !== chars[0]) {
        continue;
      }
      let end = start;
      const matches = chars.every((char) => {
        while (/\s/.test(text.charAt(end))) end++;
        return text.charAt(end++) === char;
      });
      if (matches && (!isJSXText || /^\s*[<{]/.test(text.slice(end)))) {
        literals.splice(index, 1);
        return end;
      }
    }
  }
  return null;
}

// Returns the statement or declaration that this one ends with, if any.
function getLastStatement(node: any) {
  switch (node.type) {
    case "IfStatement":
      return node.alternate || node.consequent;
    case "ForStatement":
    case "ForInStatement":
    case "ForOfStatement":
    case "ForAwaitStatement":
    case "WhileStatement":
    case "WithStatement":
    case "LabeledStatement":
      return node.body;
    case "ExportNamedDeclaration":
    case "ExportDefaultDeclaration":
    case "DeclareExportDeclaration":
      return node.declaration;
    default:
      return null;
  }
}

// Returns true if the semicolon at the end of this node can only be left out
// before a line break or the end of a block.
function needsSemicolon(node: any) {
  switch (node.type) {
    case "Directive":
    case "ExpressionStatement":
    case "VariableDeclaration":
    case "ReturnStatement":
    case "ThrowStatement":
    case "BreakStatement":
    case "ContinueStatement":
    case "DebuggerStatement":
    case "ImportDeclaration":
    case "ExportNamedDeclaration":
    case "ExportAllDeclaration":
    case "ClassProperty":
    case "ClassPrivateProperty":
    case "ClassAccessorProperty":
    case "TypeAlias":
    case "OpaqueType":
    case "DeclareVariable":
    case "DeclareFunction":
    case "DeclareTypeAlias":
    case "DeclareOpaqueType":
    case "DeclareModuleExports":
    case "DeclareExportDeclaration":
    case "DeclareExportAllDeclaration":
    case "TSTypeAliasDeclaration":
    case "TSDeclareFunction":
    case "TSDeclareMethod":
    case "TSIndexSignature":
    case "TSImportEqualsDeclaration":
    case "TSExportAssignment":
    case "TSNamespaceExportDeclaration":
      return true;
    case "TSModuleDeclaration":
      return !node.body;
    default:
      // What follows `export default`.
      return Expression.check(node) || FlowType.check(node);
  }
}

function findReprints(newPath: FastPathInstance, reprints: Reprint[]) {
  const newNode = newPath.getValue();
  Printable.assert(newNode);

  const oldNode = newNode.original;
  Printable.assert(oldNode);

  invariant(reprints.length === 0);

  if (newNode.type !== oldNode.type) {
    return false;
  }

  const oldPath = new FastPath(oldNode);
  const canReprint = findChildReprints(newPath, oldPath, reprints);

  if (!canReprint) {
    // Make absolutely sure the calling code does not attempt to reprint
    // any nodes.
    reprints.length = 0;
  }

  return canReprint;
}

function findAnyReprints(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
  reprints: Reprint[],
) {
  const newNode = newPath.getValue();
  const oldNode = oldPath.getValue();

  if (newNode === oldNode) return true;

  if (isArray.check(newNode))
    return findArrayReprints(newPath, oldPath, reprints);

  if (isObject.check(newNode))
    return findObjectReprints(newPath, oldPath, reprints);

  return false;
}

function findArrayReprints(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
  reprints: Reprint[],
) {
  const newNode = newPath.getValue();
  const oldNode = oldPath.getValue();

  if (
    newNode === oldNode ||
    newPath.valueIsDuplicate() ||
    oldPath.valueIsDuplicate()
  ) {
    return true;
  }

  isArray.assert(newNode);
  const len = newNode.length;

  if (!(isArray.check(oldNode) && oldNode.length === len)) return false;

  for (let i = 0; i < len; ++i) {
    newPath.stack.push(i, newNode[i]);
    oldPath.stack.push(i, oldNode[i]);
    const canReprint = findAnyReprints(newPath, oldPath, reprints);
    newPath.stack.length -= 2;
    oldPath.stack.length -= 2;
    if (!canReprint) {
      return false;
    }
  }

  return true;
}

function findObjectReprints(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
  reprints: Reprint[],
) {
  const newNode = newPath.getValue();

  if (newNode.original === null) {
    // If newNode.original node was set to null, reprint the node.
    return false;
  }

  const oldNode = oldPath.getValue();
  if (!isObject.check(oldNode)) return false;

  if (
    newNode === oldNode ||
    newPath.valueIsDuplicate() ||
    oldPath.valueIsDuplicate()
  ) {
    return true;
  }

  if (Printable.check(newNode)) {
    if (!Printable.check(oldNode)) {
      return false;
    }

    const oldParentNode = oldPath.getParentNode();
    if (oldParentNode?.type === "FunctionTypeAnnotation") {
      const newParentNode = newPath.getParentNode();
      if (
        newParentNode?.type === "FunctionTypeAnnotation" &&
        canOmitFunctionTypeParens(oldParentNode) &&
        !canOmitFunctionTypeParens(newParentNode)
      ) {
        return false;
      }
    }

    // Here we need to decide whether the reprinted code for newNode is
    // appropriate for patching into the location of oldNode.

    if ((newNode as Node).type === (oldNode as Node).type) {
      const childReprints: Reprint[] = [];

      if (findChildReprints(newPath, oldPath, childReprints)) {
        reprints.push.apply(reprints, childReprints);
      } else if (oldNode.loc) {
        // If we have no .loc information for oldNode, then we won't be
        // able to reprint it.
        reprints.push({
          oldPath: oldPath.copy(),
          newPath: newPath.copy(),
        });
      } else {
        return false;
      }

      return true;
    }

    if (
      Expression.check(newNode) &&
      Expression.check(oldNode) &&
      // If we have no .loc information for oldNode, then we won't be
      // able to reprint it.
      oldNode.loc
    ) {
      // If both nodes are subtypes of Expression, then we should be able
      // to fill the location occupied by the old node with code printed
      // for the new node with no ill consequences.
      reprints.push({
        oldPath: oldPath.copy(),
        newPath: newPath.copy(),
      });

      return true;
    }

    // The nodes have different types, and at least one of the types is
    // not a subtype of the Expression type, so we cannot safely assume
    // the nodes are syntactically interchangeable.
    return false;
  }

  return findChildReprints(newPath, oldPath, reprints);
}

// Source that was parsed without parentheses doesn't need them, as long as it
// stays where it was. This returns true if the node hasn't changed, and nothing
// that could matter has changed about the nodes around it, up to the statement
// or parentheses that they are in.
//
// Such sources can be nested, as in `a ? ::b[a ? ::c.d : e] : f`, so what is
// found out about one is kept in the frames of oldPath, for the levels below.
function isUnchangedInPlace(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
) {
  const frame = oldPath.frame()!;
  return (
    isInUnchangedPlace(newPath, oldPath, frame) &&
    isUnchanged(newPath, oldPath, frame)
  );
}

function isInUnchangedPlace(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
  frame: Frame,
): boolean {
  const newStack = newPath.stack;
  // oldPath begins at the node whose source is being reused.
  const depth = newStack.length - oldPath.stack.length;
  return inherit(frame, "inPlace", (_frame, up) => {
    const oldNode = up.node;
    const newNode = newStack[depth + up.depth];
    const isSame = Object.keys(oldNode).every(
      (key) =>
        (typeof oldNode[key] === "object" && oldNode[key] !== null) ||
        oldNode[key] === newNode[key] ||
        // The kind of a declaration doesn't matter to the code in it.
        (key === "kind" && oldNode.type === "VariableDeclaration"),
    );
    if (!isSame) return false;
    return (
      // A declaration can be in the head of a `for` loop, which matters.
      (Statement.check(oldNode) && oldNode.type !== "VariableDeclaration") ||
      oldNode.type === "Program" ||
      // The parentheses around the outermost node might not be reused.
      (up.parent !== null && hasGroupingParensAt(oldPath, up)) ||
      up.inPlace!
    );
  });
}

function isUnchanged(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
  frame: Frame,
): boolean {
  // Everything within an unchanged node is unchanged too.
  if (inherit(frame, "unchanged", (_frame, up) => up.unchanged!)) return true;

  // If a node has changed, it is printed again, and then what is within it can
  // be asked about on a new path. Remember where the difference is.
  let newNode = newPath.getValue();
  let oldNode = oldPath.getValue();
  const { changes } = newPath;
  if (changes?.get(newNode) === oldNode) return false;
  const difference: any[] = [];
  if (types.astNodesAreEquivalent(newNode, oldNode, difference)) {
    return (frame.unchanged = true);
  }
  for (const key of difference) {
    if (!isObject.check(newNode) || !isObject.check(oldNode)) break;
    changes?.set(newNode, oldNode);
    newNode = (newNode as any)[key];
    oldNode = (oldNode as any)[key];
  }
  return false;
}

// Whether an expression around this one has parentheses in its source.
function isInsideParens(path: FastPathInstance): boolean {
  return inherit(
    path.frame()!,
    "insideParens",
    (_frame, up) =>
      kindOf(up.node).isExpression &&
      (hasParensAt(path, up) || up.insideParens!),
  );
}

// Any expression can come after `@` in parentheses. Those are added around its
// source if they aren't there yet, so nothing else about it has to change.
function isMovedIntoDecorator(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
) {
  return (
    !oldPath.getParentNode() && newPath.getParentNode()?.type === "Decorator"
  );
}

// Whether the source of an arrow function looks like `a => a` instead of
// `(a) => a`.
function lacksArrowParens(path: FastPathInstance) {
  const { params } = path.getValue();
  const nextToken = params.length === 1 && path.getNextToken(params[0]);
  return !!nextToken && nextToken.value === "=>";
}

// Whether the parent continues this expression with a property, arguments, type
// arguments, a template literal or `!`.
function isFollowedByAccess(path: FastPathInstance) {
  const node = path.getValue();
  const parent = path.getParentNode();
  switch (parent && parent.type) {
    case "MemberExpression":
    case "OptionalMemberExpression":
      return parent.object === node;
    case "CallExpression":
    case "OptionalCallExpression":
    case "NewExpression":
      return parent.callee === node;
    case "TaggedTemplateExpression":
      return parent.tag === node;
    case "TSNonNullExpression":
    case "TSInstantiationExpression":
      return true;
    default:
      return false;
  }
}

// Whether these are the paths of a parameter of a Flow function type, or of its
// type, with parentheses around it in source that is kept. If the parameter is
// printed on its own, they are lost.
function keepsParensAroundParam(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
) {
  const frame = newPath.frame()!;
  const isParam = frame.node.type === "FunctionTypeParam";
  return (
    !!oldPath.getParentNode(isParam ? 0 : 1) &&
    hadParensAroundParam(isParam ? frame : frame.parent, oldPath)
  );
}

// Tells the frame of newPath about parentheses in the source that will still be
// there, and matter to what is within them.
function rememberParens(newPath: FastPathInstance, oldPath: FastPathInstance) {
  const frame = newPath.frame();
  if (!frame) return;
  if (dependsOnGrouping(frame)) {
    frame.isGrouped ||= oldPath.hasGroupingParens();
  }
  if (keepsParensAroundParam(newPath, oldPath)) frame.isGrouped = true;
  if (
    frame.name === "typeAnnotation" &&
    frame.parent?.node.type === "TypeCastExpression"
  ) {
    const loc = oldPath.getParentNode()?.expression?.loc;
    frame.isAfterParens ||=
      !!loc?.tokens &&
      loc.tokens[indexOfTokenAfter(loc.tokens, loc.end.token - 1)]?.value ===
        ")";
  }
}

function findChildReprints(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
  reprints: Reprint[],
) {
  // Neither stack gets shorter than it is now, nor do the trees change, while
  // these two nodes and what is under them are compared: see FastPath#hold.
  const newHeld = newPath.hold();
  const oldHeld = oldPath.hold();
  rememberParens(newPath, oldPath);
  const canReprint = findReprintsWithin(newPath, oldPath, reprints);
  newPath.held = newHeld;
  oldPath.held = oldHeld;
  return canReprint;
}

function findReprintsWithin(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
  reprints: Reprint[],
) {
  const newNode = newPath.getValue();
  const oldNode = oldPath.getValue();

  if (newNode.original === null) {
    // If newNode.original node was set to null, reprint the node.
    return false;
  }

  if (
    types.namedTypes.IfStatement.check(newNode) &&
    newNode.alternate &&
    hasDanglingElse(newNode.consequent)
  ) {
    return false;
  }

  // If this node needs parentheses and will not be wrapped with
  // parentheses when reprinted, then return false to skip reprinting and
  // let it be printed generically.
  if (
    newPath.needsParens() &&
    !oldPath.hasParens() &&
    (newNode.type !== "FunctionTypeAnnotation" ||
      functionTypeNeedsParens(newPath, oldPath)) &&
    !(isRestrictedOnlyByForInit(newPath) && isInsideParens(oldPath)) &&
    !wasParsedWithoutParensAtStart(newPath, oldPath) &&
    !isMovedIntoDecorator(newPath, oldPath) &&
    !isUnchangedInPlace(newPath, oldPath)
  ) {
    return false;
  }

  // The parentheses in `(a) => a` belong to the function, not to its
  // parameter. If the parameter of `a => a` needs them now, or could need
  // them because of a new or edited comment, reprint the function.
  if (
    ArrowFunctionExpression.check(newNode) &&
    lacksArrowParens(oldPath) &&
    (!canOmitArrowParens(newNode) ||
      hasNewComments(newNode.params[0], oldNode.params[0]))
  ) {
    return false;
  }

  // Without its own `()`, `new A` would take the arguments or the property
  // that follows it, as in `new A.b`. That can't happen when the source around
  // it is kept, as in `new new A`.
  if (
    NewExpression.check(newNode) &&
    !oldPath.getParentNode() &&
    isFollowedByAccess(newPath) &&
    lacksArguments(oldNode)
  ) {
    return false;
  }

  // The first `|` in the source of a type like `| A | B` can only be there at
  // the start of a union, unlike in `C | (| A | B)`.
  if (
    /^(TS)?(Intersection|Union)Type/.test(newNode.type) &&
    newPath.getParentNode()?.type === newNode.type &&
    newPath.getName() !== 0 &&
    !oldPath.hasParens() &&
    /^[&|]$/.test(oldNode.loc?.tokens?.[oldNode.loc.start.token]?.value)
  ) {
    return false;
  }

  // Source that stays where it is keeps the parentheses around it. Babel makes
  // them part of the parameter if they are in the list of `<T>((A)) => B`.
  if (
    !oldPath.getParentNode(1) &&
    startsWithParamName(newPath) &&
    !(oldPath.getParentNode()?.loc?.start.token < oldNode.loc?.start.token)
  ) {
    return false;
  }

  // Without parentheses around it, the parameter of `?A => B` can't turn into
  // `?(A | B)`, nor that of `A => B` into `typeof (A)`.
  const param = newNode.type === "FunctionTypeAnnotation" && newNode.params[0];
  if (
    param?.typeAnnotation &&
    param.typeAnnotation !== oldNode.params[0]?.typeAnnotation &&
    !oldNode.typeParameters &&
    oldNode.loc?.tokens &&
    oldNode.loc.tokens[oldNode.loc.start.token]?.value !== "(" &&
    isArrowFunctionType(newPath) &&
    (/^(Intersection|Union)/.test(param.typeAnnotation.type) ||
      (newPath.call(wouldTakeArrow, "params", 0, "typeAnnotation") &&
        // Flow's own parser reads `typeof (A) => B` as `(typeof A) => B`.
        !oldPath.call(wouldTakeArrow, "params", 0, "typeAnnotation")))
  ) {
    return false;
  }

  // Adding or removing an import/export alias changes syntax that belongs
  // to the specifier itself, not to either of its identifiers.
  if (isShorthandSpecifier(newNode) !== isShorthandSpecifier(oldNode)) {
    return false;
  }

  // The same goes for `{ a }` turning into `{ a: b }`.
  if (isShorthandProperty(newNode) !== isShorthandProperty(oldNode)) {
    return false;
  }

  // The `!` of `let x!: T` is within the source of the identifier, but
  // belongs to the declarator.
  if (
    newNode.type === "Identifier" &&
    newPath.getParentNode() &&
    hasDefiniteAssertion(newPath) !== hasDefiniteToken(oldNode)
  ) {
    return false;
  }

  const keys = Object.keys(oldNode);
  for (const key of Object.keys(newNode)) {
    if (!isEnumerable.call(oldNode, key)) keys.push(key);
  }

  // Don't bother traversing file.tokens, an often very large array
  // returned by Babylon, and useless for our purposes.
  const skipTokens = oldNode.type === "File" || newNode.type === "File";

  const originalReprintCount = reprints.length;

  for (const k of keys) {
    if (
      // Don't bother traversing .loc objects looking for reprintable nodes.
      k === "loc" ||
      (skipTokens && k === "tokens") ||
      // Ignore "private" AST properties added by e.g. Babel plugins and
      // parsers like Babylon.
      k.charAt(0) === "_"
    ) {
      continue;
    }

    // An identical defined value (e.g. an unchanged primitive) can always
    // be reused, so skip pushing it onto the paths.
    const newValue = newNode[k];
    const oldValue = oldNode[k];
    if (newValue !== undefined && newValue === oldValue) {
      continue;
    }

    if (k === "kind" && oldNode.type === "VariableDeclaration") {
      if (!findKindReprint(newPath, oldPath, reprints)) {
        return false;
      }
      continue;
    }

    // types.getFieldValue only differs from a plain property read when the
    // value is undefined (it may then return the field's default).
    newPath.stack.push(
      k,
      newValue !== undefined ? newValue : types.getFieldValue(newNode, k),
    );
    oldPath.stack.push(
      k,
      oldValue !== undefined ? oldValue : types.getFieldValue(oldNode, k),
    );
    const canReprint = findAnyReprints(newPath, oldPath, reprints);
    newPath.stack.length -= 2;
    oldPath.stack.length -= 2;

    if (!canReprint) {
      return false;
    }
  }

  // Some parsers give sibling children the same source range (e.g. the
  // imported/local identifiers of an unaliased import specifier). Patching
  // such children separately cannot add or remove the syntax (like `as`)
  // that the parent's printer derives from comparing them, so reprint the
  // parent if anything changed within it.
  if (
    reprints.length > originalReprintCount &&
    hasOverlappingChildren(oldNode)
  ) {
    return false;
  }

  // Patch a changed throw argument as a unit. A leading comment on its
  // leftmost child may require parentheses around the whole expression,
  // not just that child (e.g. a destructuring assignment target).
  if (
    reprints.length > originalReprintCount &&
    isUnparenthesizedThrowArgument(oldPath) &&
    oldNode.loc
  ) {
    for (let i = originalReprintCount; i < reprints.length; ++i) {
      const loc = reprints[i].oldPath.getValue().loc;
      if (comparePos(loc.start, oldNode.loc.start) === 0) {
        return false;
      }
    }
  }

  // Return statements might end up running into ASI issues due to
  // comments inserted deep within the tree, so reprint them if anything
  // changed within them.
  if (
    reprints.length > originalReprintCount &&
    ReturnStatement.check(newPath.getNode())
  ) {
    return false;
  }

  // A new comment on the label of a break or continue has the same problem.
  if (
    (BreakStatement.check(newNode) || ContinueStatement.check(newNode)) &&
    newNode.label &&
    oldNode.label &&
    hasNewComments(newNode.label, oldNode.label)
  ) {
    return false;
  }

  // A yield expression has the same problem, but only with a comment directly
  // after yield. After `yield*` or `yield (`, a line break is fine.
  if (
    YieldExpression.check(newNode) &&
    oldNode.argument &&
    reprints.slice(originalReprintCount).some(({ oldPath }) => {
      const { start } = oldPath.getValue().loc;
      return (
        comparePos(start, oldNode.loc.start) > 0 &&
        comparePos(start, getTokenAfterYield(oldNode).loc.start) <= 0
      );
    })
  ) {
    return false;
  }

  return true;
}

// The keyword of a variable declaration is not a node, but its token has a
// location, so a new kind can be patched in without reprinting the declaration.
function findKindReprint(
  newPath: FastPathInstance,
  oldPath: FastPathInstance,
  reprints: Reprint[],
) {
  const { kind } = newPath.getValue();
  const oldNode = oldPath.getValue();
  const token = oldPath.getPrevToken(oldNode.declarations[0]);

  // The two tokens of `await using` can't be replaced as one.
  if (!token || token.value !== oldNode.kind || !isString.check(kind)) {
    return false;
  }

  // A declaration has no semicolon in the head of a loop, so let the printer
  // remove or add it if the declaration moved into or out of one.
  if (isInLoopHead(newPath) !== wasInLoopHead(oldNode)) {
    return false;
  }

  // Before a line break, `using` is an identifier instead of a keyword.
  if (
    kind.endsWith("using") &&
    token.loc.end.line !== oldNode.declarations[0].loc.start.line
  ) {
    return false;
  }

  const kindPath = newPath.copy();
  kindPath.stack.push("kind", kind);
  reprints.push({ oldPath: new FastPath(token), newPath: kindPath });

  return true;
}

// Whether the source of a variable declaration comes from the head of a loop.
function wasInLoopHead({ loc }: any) {
  // An exported declaration has no location of its own.
  if (!loc) {
    return false;
  }

  let index = loc.start.token - 1;
  while (isCommentToken(loc.tokens[index])) {
    index--;
  }
  return loc.tokens[index]?.value === "(";
}

// Returns the first token between yield and the code of its argument, or the
// first token of the argument.
function getTokenAfterYield({ loc }: any) {
  let index = loc.start.token + 1;
  while (isCommentToken(loc.tokens[index])) {
    index++;
  }
  return loc.tokens[index];
}

// Returns true if any two direct child nodes of node have overlapping
// source ranges.
function hasOverlappingChildren(node: any) {
  const locs: Loc[] = [];

  Object.keys(node).forEach(function (key) {
    if (key === "loc" || key.charAt(0) === "_") {
      return;
    }

    const child = node[key];
    if (isObject.check(child) && !isArray.check(child) && child.loc) {
      locs.push(child.loc);
    }
  });

  for (let i = 0; i < locs.length; ++i) {
    for (let j = i + 1; j < locs.length; ++j) {
      if (
        comparePos(locs[i].start, locs[j].end) < 0 &&
        comparePos(locs[j].start, locs[i].end) < 0
      ) {
        return true;
      }
    }
  }

  return false;
}
