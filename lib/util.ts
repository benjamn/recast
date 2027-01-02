import invariant from "tiny-invariant";
import * as types from "ast-types";
const n = types.namedTypes;
import sourceMap from "source-map-js";
import type { RawSourceMap } from "source-map-js";
import type { FastPathInstance } from "./fast-path";
import type { Lines } from "./lines";
import type { InputSourceMap, Options, TrailingCommaOptions } from "./options";
const SourceMapConsumer = sourceMap.SourceMapConsumer;
const SourceMapGenerator = sourceMap.SourceMapGenerator;
type Loc = types.namedTypes.SourceLocation;
type Node = types.namedTypes.Node;
type Pos = types.namedTypes.Position;
type Printable = types.namedTypes.Printable;

const hasOwn = Object.prototype.hasOwnProperty;

export interface Token {
  type: unknown;
  value: string;
  loc: Loc;
}

/** The location of a parsed node, with the range of its tokens. */
export interface TokenizedLoc extends Loc {
  start: Pos & { token: number };
  end: Pos & { token: number };
  tokens: Token[];
}

export function hasDanglingElse(
  node: types.namedTypes.IfStatement["consequent"],
): boolean {
  switch (node.type) {
    case "IfStatement":
      return !node.alternate || hasDanglingElse(node.alternate);
    case "ForStatement":
    case "ForInStatement":
    case "ForOfStatement":
    case "ForAwaitStatement":
    case "WhileStatement":
    case "WithStatement":
    case "LabeledStatement":
      return hasDanglingElse(node.body);
    default:
      return false;
  }
}

// The name of the child statement that the end of a statement belongs to, such
// as the body of a loop.
export function getLastChildStatement(node: any): string | null {
  switch (node?.type) {
    case "IfStatement":
      return node.alternate ? "alternate" : "consequent";
    case "ForStatement":
    case "ForInStatement":
    case "ForOfStatement":
    case "ForAwaitStatement":
    case "WhileStatement":
    case "WithStatement":
    case "LabeledStatement":
      return "body";
    default:
      return null;
  }
}

export function getLineTerminator(): string {
  return isBrowser() ? "\n" : require("os").EOL || "\n";
}

export function isBrowser() {
  return (
    typeof window !== "undefined" && typeof window.document !== "undefined"
  );
}

export function getOption(options: any, key: string, defaultValue: unknown) {
  if (options && hasOwn.call(options, key)) {
    return options[key];
  }
  return defaultValue;
}

export function comparePos(pos1: Pos, pos2: Pos) {
  return pos1.line - pos2.line || pos1.column - pos2.column;
}

export function copyPos(pos: Pos): Pos {
  return {
    line: pos.line,
    column: pos.column,
  };
}

export function composeSourceMaps(
  formerMap: InputSourceMap | null | undefined,
  latterMap: RawSourceMap | null | undefined,
): InputSourceMap | null {
  if (formerMap) {
    if (!latterMap) {
      return formerMap;
    }
  } else {
    return latterMap || null;
  }

  const smcFormer = new SourceMapConsumer(formerMap as RawSourceMap);
  const smcLatter = new SourceMapConsumer(latterMap);
  const smg = new SourceMapGenerator({
    file: latterMap.file,
    sourceRoot: latterMap.sourceRoot,
  });

  const sourcesToContents: Record<string, string> = {};

  smcLatter.eachMapping(function (mapping) {
    const generated = {
      line: mapping.generatedLine,
      column: mapping.generatedColumn,
    };

    if (mapping.originalLine === null || mapping.originalColumn === null) {
      smg.addMapping({ generated });
      return;
    }

    const origPos = smcFormer.originalPositionFor({
      line: mapping.originalLine,
      column: mapping.originalColumn,
    });

    const sourceName = origPos.source;
    if (sourceName === null) {
      smg.addMapping({ generated });
      return;
    }

    smg.addMapping({
      source: sourceName,
      original: copyPos(origPos),
      generated,
      name: origPos.name ?? mapping.name,
    });

    const sourceContent = smcFormer.sourceContentFor(sourceName);
    if (sourceContent && !hasOwn.call(sourcesToContents, sourceName)) {
      sourcesToContents[sourceName] = sourceContent;
      smg.setSourceContent(sourceName, sourceContent);
    }
  });

  return smg.toJSON();
}

export function getTrueLoc(node: any, lines: Lines): Loc | null {
  // It's possible that node is newly-created (not parsed by Esprima),
  // in which case it probably won't have a .loc property (or an
  // .original property for that matter). That's fine; we'll just
  // pretty-print it as usual.
  if (!node.loc) {
    return null;
  }

  const result = {
    start: node.loc.start,
    end: node.loc.end,
  };

  function include(node: Printable) {
    expandLoc(result, node.loc);
  }

  // If the node is an export declaration and its .declaration has any
  // decorators, their locations might contribute to the true start/end
  // positions of the export declaration node.
  if (
    node.declaration &&
    node.declaration.decorators &&
    isExportDeclaration(node)
  ) {
    node.declaration.decorators.forEach(include);
  }

  if (comparePos(result.start, result.end) < 0) {
    // Trim leading whitespace.
    result.start = copyPos(result.start);
    lines.skipSpaces(result.start, false, true);

    if (comparePos(result.start, result.end) < 0) {
      // Trim trailing whitespace, if the end location is not already the
      // same as the start location.
      result.end = copyPos(result.end);
      lines.skipSpaces(result.end, true, true);
    }
  }

  // If the node has any comments, their locations might contribute to
  // the true start/end positions of the node.
  if (node.comments) {
    node.comments.forEach(include);
  }

  return result;
}

function expandLoc(
  parentLoc: Loc | null | undefined,
  childLoc: Loc | null | undefined,
) {
  if (parentLoc && childLoc) {
    if (comparePos(childLoc.start, parentLoc.start) < 0) {
      parentLoc.start = childLoc.start;
    }

    if (comparePos(parentLoc.end, childLoc.end) < 0) {
      parentLoc.end = childLoc.end;
    }
  }
}

const flowTrivia = String.raw`\s|\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\n]*\n`;
const colonBeforePredicate = new RegExp(`^:(?:${flowTrivia})*`);
const closingParens = new RegExp(`^(?:(?:${flowTrivia})*\\))*`);

// Get the position after the text that matches the pattern at the start.
function skipMatch(lines: Lines, start: Pos, end: Pos, pattern: RegExp) {
  const pos = copyPos(start);
  const match = lines
    .sliceString(start, end, {
      reuseWhitespace: false,
      useTabs: false,
      lineTerminator: "\n",
    })
    .match(pattern);
  for (let i = match ? match[0].length : 0; i > 0; --i) {
    lines.nextPos(pos);
  }
  return pos;
}

// Without a return type, flow-parser includes the colon in the .loc of the
// predicate. Start it after the colon, like Babel, because it is printed anyway.
//
// Babel includes the predicate of a function in the .loc of its return type, and
// for `declare function` in the .loc of the name and its type. End them after
// the type, so that reusing their source doesn't print the predicate twice.
function fixFlowPredicate(node: any, lines: Lines) {
  const predicateLoc = node.predicate.loc;
  if (!predicateLoc) return;

  const start = skipMatch(
    lines,
    predicateLoc.start,
    predicateLoc.end,
    colonBeforePredicate,
  );
  predicateLoc.start = start;

  let nodes = [node.returnType];
  let type = node.returnType?.typeAnnotation;
  if (node.type === "DeclareFunction") {
    const typeAnnotation = node.id?.typeAnnotation;
    const functionType = typeAnnotation?.typeAnnotation;
    nodes = [node.id, typeAnnotation, functionType];
    type = functionType?.returnType;
  }
  if (!type?.loc) return;

  // The .loc of a type leaves out the parentheses around it.
  const end = skipMatch(lines, type.loc.end, start, closingParens);

  nodes.forEach(function (child) {
    if (child?.loc && comparePos(child.loc.end, start) > 0) {
      child.loc.end = copyPos(end);
    }
  });
}

// The .loc information that fixFaultyLocations took from exported declarations.
export const exportedLocs = new WeakMap<object, Loc>();

export function fixFaultyLocations(node: any, lines: Lines) {
  const loc = node.loc;
  if (loc) {
    if (loc.start.line < 1) {
      loc.start.line = 1;
    }

    if (loc.end.line < 1) {
      loc.end.line = 1;
    }
  }

  if (node.predicate) {
    fixFlowPredicate(node, lines);
  }

  if (node.type === "File") {
    // Babylon returns File nodes whose .loc.{start,end} do not include
    // leading or trailing whitespace.
    loc.start = lines.firstPos();
    loc.end = lines.lastPos();
  }

  fixForLoopHead(node, lines);
  fixTemplateLiteral(node, lines);
  fixConditionalType(node, lines);
  fixTypeCast(node, lines);

  if (node.type === "AssignmentPattern" && node.left.decorators) {
    // Babel gives the decorators of a parameter with both a type and a default
    // value to the left side, and starts the AssignmentPattern after them.
    node.left.decorators.forEach(function (decorator: Printable) {
      expandLoc(loc, decorator.loc);
    });
  }

  if (loc && node.decorators) {
    // Expand the .loc of the node responsible for printing the decorators
    // (here, the decorated node) so that it includes node.decorators.
    node.decorators.forEach(function (decorator: Printable) {
      expandLoc(loc, decorator.loc);
    });
  } else if (node.declaration && isExportDeclaration(node)) {
    // fixTemplateLiteral needs the template literal's .loc to trim the
    // backticks from its quasis, so it has to run before the .loc is gone.
    fixTemplateLiteral(node.declaration, lines);

    // Nullify .loc information for the child declaration so that we never
    // try to reprint it without also reprinting the export declaration.
    if (node.declaration.loc) {
      exportedLocs.set(node.declaration, node.declaration.loc);
      node.declaration.loc = null;
    }

    // Expand the .loc of the node responsible for printing the decorators
    // (here, the export declaration) so that it includes node.decorators.
    const decorators = node.declaration.decorators;
    if (decorators) {
      decorators.forEach(function (decorator: Printable) {
        expandLoc(loc, decorator.loc);
      });
    }
  } else if (
    (n.MethodDefinition && n.MethodDefinition.check(node)) ||
    (n.Property.check(node) && (node.method || node.shorthand))
  ) {
    // If the node is a MethodDefinition or a .method or .shorthand
    // Property, then the location information stored in
    // node.value.loc is very likely untrustworthy (just the {body}
    // part of a method, or nothing in the case of shorthand
    // properties), so we null out that information to prevent
    // accidental reuse of bogus source code during reprinting.
    node.value.loc = null;

    if (n.FunctionExpression.check(node.value)) {
      // FunctionExpression method values should be anonymous,
      // because their .id fields are ignored anyway.
      node.value.id = null;
    }
  } else if (node.type === "ImportDeclaration" && loc) {
    let start = loc.start;
    node.specifiers.forEach(function (specifier: any) {
      const specifierLoc = specifier.loc;
      if (
        (specifier.importKind === "type" ||
          specifier.importKind === "typeof") &&
        specifierLoc &&
        specifier.imported &&
        specifier.imported.loc &&
        comparePos(specifierLoc.start, specifier.imported.loc.start) === 0
      ) {
        // flow-parser starts ImportSpecifier locations at the imported
        // name, leaving out a leading `type`/`typeof` (Babel and
        // TypeScript include it). Move the start back to the keyword so
        // reusing the original source keeps it.
        const match = lines
          .sliceString(start, specifierLoc.start, {
            reuseWhitespace: false,
            useTabs: false,
            lineTerminator: "\n",
          })
          .match(/\b(type|typeof)(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*$/);
        if (match && match[1] === specifier.importKind) {
          const keywordStart = copyPos(specifierLoc.start);
          for (let i = match[0].length; i > 0; --i) {
            lines.prevPos(keywordStart);
          }
          specifierLoc.start = keywordStart;
        }
      }
      start = specifierLoc ? specifierLoc.end : start;
    });
  } else if (node.type === "ObjectTypeProperty") {
    // Some parsers accidentally include trailing commas in the .loc.end
    // information for ObjectTypeProperty nodes.
    excludeSeparator(loc, lines);
  } else if (node.type === "TSInterfaceBody") {
    // TypeScript parsers include the separator after a member in the .loc
    // of that member.
    node.body.forEach((member: any) => excludeSeparator(member.loc, lines));
  } else if (node.type === "TSTypeLiteral") {
    node.members.forEach((member: any) => excludeSeparator(member.loc, lines));
  } else if (node.type === "FunctionTypeAnnotation") {
    // Babel includes the token after a parameter without a name in its .loc,
    // such as the arrow in `A => B`. The `this` parameter has no name either,
    // but its .loc is correct.
    [...node.params, node.rest].forEach((param: any) => {
      const typeLoc = param?.typeAnnotation?.loc;
      if (param?.loc && typeLoc && !param.name) {
        param.loc.start = copyPos(typeLoc.start);
        param.loc.end = copyPos(typeLoc.end);
      }
    });
  }
}

function excludeSeparator(loc: any, lines: Lines) {
  if (!loc) {
    return;
  }

  const separator = copyPos(loc.end);
  if (lines.prevPos(separator) && /[,;]/.test(lines.charAt(separator))) {
    const end = lines.skipSpaces(separator, true);
    if (end) {
      // Keep the line break before a separator on its own line, because there
      // may be a line comment in front of it.
      loc.end = end.line === separator.line ? end : separator;
    }
  }
}

function fixForLoopHead(node: any, lines: Lines) {
  if (node.type !== "ForStatement") {
    return;
  }

  function fix(child: Printable | null) {
    const loc = child && child.loc;
    const start = loc && loc.start;
    const end = loc && copyPos(loc.end);

    while (start && end && comparePos(start, end) < 0) {
      lines.prevPos(end);
      if (lines.charAt(end) === ";") {
        // Update child.loc.end to *exclude* the ';' character.
        loc.end.line = end.line;
        loc.end.column = end.column;
      } else {
        break;
      }
    }
  }

  fix(node.init);
  fix(node.test);
  fix(node.update);
}

function fixTemplateLiteral(node: any, lines: Lines) {
  if (
    node.type !== "TemplateLiteral" &&
    node.type !== "TSTemplateLiteralType"
  ) {
    return;
  }

  if (node.quasis.length === 0) {
    // If there are no quasi elements, then there is nothing to fix.
    return;
  }

  // node.loc is not present when using export default with a template literal
  if (node.loc) {
    // First we need to exclude the opening ` from the .loc of the first
    // quasi element, in case the parser accidentally decided to include it.
    const afterLeftBackTickPos = copyPos(node.loc.start);
    invariant(lines.charAt(afterLeftBackTickPos) === "`");
    invariant(lines.nextPos(afterLeftBackTickPos));
    const firstQuasi = node.quasis[0];
    if (comparePos(firstQuasi.loc.start, afterLeftBackTickPos) < 0) {
      firstQuasi.loc.start = afterLeftBackTickPos;
    }

    // Next we need to exclude the closing ` from the .loc of the last quasi
    // element, in case the parser accidentally decided to include it.
    const rightBackTickPos = copyPos(node.loc.end);
    invariant(lines.prevPos(rightBackTickPos));
    invariant(lines.charAt(rightBackTickPos) === "`");
    const lastQuasi = node.quasis[node.quasis.length - 1];
    if (comparePos(rightBackTickPos, lastQuasi.loc.end) < 0) {
      lastQuasi.loc.end = rightBackTickPos;
    }
  }

  // Now we need to exclude ${ and } characters from the .loc's of all
  // quasi elements, since some parsers accidentally include them.
  const expressions =
    node.type === "TemplateLiteral" ? node.expressions : node.types;
  expressions.forEach(function (expr: Printable, i: number) {
    // Rewind from expr.loc.start over any whitespace and the ${ that
    // precedes the expression. The position of the $ should be the same
    // as the .loc.end of the preceding quasi element, but some parsers
    // accidentally include the ${ in the .loc of the quasi element.
    const dollarCurlyPos = lines.skipSpaces(expr.loc!.start, true, false)!;
    if (
      lines.prevPos(dollarCurlyPos) &&
      lines.charAt(dollarCurlyPos) === "{" &&
      lines.prevPos(dollarCurlyPos) &&
      lines.charAt(dollarCurlyPos) === "$"
    ) {
      const quasiBefore = node.quasis[i];
      if (comparePos(dollarCurlyPos, quasiBefore.loc.end) < 0) {
        quasiBefore.loc.end = dollarCurlyPos;
      }
    }

    // Likewise, some parsers accidentally include the } that follows
    // the expression in the .loc of the following quasi element.
    const rightCurlyPos = lines.skipSpaces(expr.loc!.end, false, false)!;
    if (lines.charAt(rightCurlyPos) === "}") {
      invariant(lines.nextPos(rightCurlyPos));
      // Now rightCurlyPos is technically the position just after the }.
      const quasiAfter = node.quasis[i + 1];
      if (comparePos(quasiAfter.loc.start, rightCurlyPos) < 0) {
        quasiAfter.loc.start = rightCurlyPos;
      }
    }
  });
}

// Babel 8 starts `(A) extends B ? C : D` at the A, leaving out the parentheses
// that the end of the type still needs.
function fixConditionalType(node: any, lines: Lines) {
  if (node.type !== "TSConditionalType" || !node.loc) {
    return;
  }

  // The offset of the outermost parenthesis around the check type.
  const parenStart = node.checkType.extra?.parenStart;
  if (typeof parenStart !== "number") {
    return;
  }

  // Conditional types can start too late themselves, so count back from the
  // first type that isn't one.
  let first = node.checkType;
  while (first.type === "TSConditionalType") {
    first = first.checkType;
  }

  // Measure the source as the parser saw it (see toParserInput).
  const { start } = first.loc;
  const options = { reuseWhitespace: false, useTabs: false };
  const distance = first.start - parenStart;
  let line = start.line + 1;
  let length: number;
  do {
    const lineStart = { line: --line, column: 0 };
    length = lines.sliceString(lineStart, start, options, true).length;
  } while (length < distance);
  node.loc.start = { line, column: length - distance };
}

// Babel leaves the parentheses of a Flow type cast out of its .loc, and marks
// them as extra instead. They are part of the syntax of the cast, which is
// always printed with them, so include them, as flow-parser does.
function fixTypeCast(node: any, lines: Lines) {
  if (node.type !== "TypeCastExpression" || !isCastWithoutParens(node)) {
    return;
  }

  const open = lines.skipSpaces(node.loc.start, true);
  const close = lines.skipSpaces(node.loc.end);
  if (
    open &&
    close &&
    lines.prevPos(open) &&
    lines.charAt(open) === "(" &&
    lines.charAt(close) === ")" &&
    lines.nextPos(close)
  ) {
    node.loc.start = open;
    node.loc.end = close;
  }
}

// Whether the .loc of a type cast from Babel leaves out its parentheses. It
// still does after fixTypeCast if a comment comes between them and the cast.
export function isCastWithoutParens(node: any): boolean {
  const { loc, typeAnnotation } = node;
  return (
    !!loc &&
    !!node.extra?.parenthesized &&
    !!typeAnnotation?.loc &&
    comparePos(loc.end, typeAnnotation.loc.end) === 0
  );
}

export function isExportDeclaration(node: Node | null | undefined) {
  if (node)
    switch (node.type) {
      case "ExportDeclaration":
      case "ExportDefaultDeclaration":
      case "ExportDefaultSpecifier":
      case "DeclareExportDeclaration":
      case "ExportNamedDeclaration":
      case "ExportAllDeclaration":
        return true;
    }

  return false;
}

export function getParentExportDeclaration(path: FastPathInstance) {
  const parentNode = path.getParentNode();
  if (path.getName() === "declaration" && isExportDeclaration(parentNode)) {
    return parentNode;
  }

  return null;
}

// Whether the path is the `x` of a variable declaration with a definite
// assignment assertion, as in `let x!: T`.
export function hasDefiniteAssertion(path: FastPathInstance) {
  const id = path.getValue();
  const parent = path.getParentNode();
  return (
    parent?.type === "VariableDeclarator" &&
    parent.id === id &&
    !!parent.definite &&
    !!id.typeAnnotation
  );
}

export function isCommentToken(token: Token | null | undefined) {
  // The babel, babel-ts, typescript and flow parsers include comments in
  // loc.tokens; esprima and acorn do not. Comment tokens carry a string type,
  // whereas syntactic tokens carry a token-type object.
  const type = token && token.type;
  return type === "CommentLine" || type === "CommentBlock";
}

// Comments are not syntax. Skip them so that a comment between a node and its
// opening parenthesis does not hide the parenthesis from hasParens.
export function indexOfTokenBefore(tokens: any[], index: number) {
  do {
    index--;
  } while (index > 0 && isCommentToken(tokens[index]));
  return index;
}

export function indexOfTokenAfter(tokens: any[], index: number) {
  do {
    index++;
  } while (isCommentToken(tokens[index]));
  return index;
}

// Whether the source of an identifier looks like `x!: T`.
export function hasDefiniteToken({ loc, typeAnnotation }: any): boolean {
  return (
    !!loc?.tokens &&
    !!typeAnnotation?.loc &&
    loc.tokens
      .slice(loc.start.token, typeAnnotation.loc.start.token)
      .some((token: Token) => token.value === "!" && !isCommentToken(token))
  );
}

export function isTrailingCommaEnabled(
  options: Pick<Options, "trailingComma">,
  context: keyof TrailingCommaOptions,
) {
  const trailingComma = options.trailingComma;
  if (trailingComma && typeof trailingComma === "object") {
    return !!trailingComma[context];
  }
  return !!trailingComma;
}

// Specifier names are identifiers or, since ES2022, string literals
// (export { "a" as "b" } from "m"), which have no name property.
function getModuleExportName(node: any): string | undefined {
  if (node.type === "Identifier") {
    return "identifier:" + node.name;
  }
  if (typeof node.value === "string") {
    return "string:" + node.value;
  }
  return undefined;
}

function isSameModuleExportName(a: any, b: any) {
  const name = getModuleExportName(a);
  return name !== undefined && name === getModuleExportName(b);
}

// Returns true if node is an import/export specifier whose alias the
// printer omits because both of its names are the same.
export function isShorthandSpecifier(node: any) {
  switch (node.type) {
    case "ImportSpecifier":
      return (
        !!node.imported &&
        (!node.local || isSameModuleExportName(node.local, node.imported))
      );
    case "ExportSpecifier":
      return (
        !!node.local &&
        (!node.exported || isSameModuleExportName(node.exported, node.local))
      );
    default:
      return false;
  }
}

// Returns true if the key of a shorthand property still matches its value.
// Codemods that rename one of them usually leave .shorthand alone.
export function isShorthandProperty(node: any) {
  if (
    !node.shorthand ||
    node.computed ||
    (node.type !== "Property" && node.type !== "ObjectProperty")
  ) {
    return false;
  }

  const { key, value } = node;
  const target = value.type === "AssignmentPattern" ? value.left : value;
  return key.name === target.name;
}

// Whether a Flow function type can be printed as `A => B` instead of
// `(A) => B`.
export function canOmitFunctionTypeParens(node: any) {
  const [param] = node.params;
  if (
    node.params.length !== 1 ||
    param.name ||
    node.this ||
    node.rest ||
    node.typeParameters
  ) {
    return false;
  }

  let { typeAnnotation } = param;
  if (typeAnnotation.type === "TypeofTypeAnnotation") {
    do {
      typeAnnotation = typeAnnotation.argument;
    } while (typeAnnotation.type === "TypeofTypeAnnotation");
    switch (typeAnnotation.type) {
      // `typeof (A[]) => B` means `typeof ((A[]) => B)`.
      case "ArrayTypeAnnotation":
      case "IndexedAccessType":
      case "OptionalIndexedAccessType":
        return false;
    }
  }

  switch (typeAnnotation.type) {
    // For example, `A | B => C` means `A | (B => C)`.
    case "FunctionTypeAnnotation":
    case "IntersectionTypeAnnotation":
    case "NullableTypeAnnotation":
    case "UnionTypeAnnotation":
      return false;
    default:
      return true;
  }
}

// The parts of a Flow enum are not Printable in ast-types, and it doesn't know
// the ones that only flow-parser has.
export function isEnumPart(node: any) {
  return /^Enum\w*(Body|Member)$/.test(node.type);
}

// Whether an arrow function can be printed as `a => a` instead of
// `(a) => a`.
export function canOmitArrowParens(node: any) {
  const [param] = node.params;
  return (
    node.params.length === 1 &&
    param.type === "Identifier" &&
    !param.optional &&
    !param.typeAnnotation &&
    !node.rest &&
    !node.typeParameters &&
    !node.returnType &&
    !node.predicate
  );
}
