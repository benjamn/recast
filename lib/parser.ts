import invariant from "tiny-invariant";
import * as types from "ast-types";
const b = types.builders;
const n = types.namedTypes;
const isObject = types.builtInTypes.object;
const isArray = types.builtInTypes.array;
import { normalize as normalizeOptions } from "./options";
import { fromString, Lines } from "./lines";
import { attach as attachComments } from "./comments";
import * as util from "./util";
import { Options } from "./options";

export function parse(source: string, options?: Partial<Options>) {
  options = normalizeOptions(options);

  const lines = fromString(source, options);

  const sourceWithoutTabs = lines.toParserInput({
    tabWidth: options.tabWidth,
    reuseWhitespace: false,
    useTabs: false,
  });

  let comments: types.namedTypes.Comment[] = [];
  const collectedTokens: util.Token[] = [];
  const ast = options.parser.parse(sourceWithoutTabs, {
    jsx: true,
    loc: true,
    locations: true,
    range: options.range,
    comment: true,
    onComment: comments,
    onToken: collectedTokens,
    tolerant: util.getOption(options, "tolerant", true),
    ecmaVersion: util.getOption(options, "ecmaVersion", 2020),
    sourceType: util.getOption(options, "sourceType", "module"),
  });

  // Use ast.tokens if possible, then the tokens the parser reported through
  // onToken (as Acorn does), and otherwise fall back to the Esprima tokenizer,
  // which rejects syntax that Esprima does not know. All the preconfigured
  // ../parsers/* expose ast.tokens automatically, but custom parsers might
  // need additional configuration to avoid this fallback.
  let tokens: util.Token[];
  if (Array.isArray(ast.tokens)) {
    tokens = ast.tokens;
  } else if (collectedTokens[0]?.loc) {
    tokens = collectedTokens;
  } else {
    tokens = require("esprima").tokenize(sourceWithoutTabs, {
      loc: true,
    });
  }

  // We will reattach the tokens array to the file object below.
  delete ast.tokens;

  // Make sure every token has a token.value string.
  tokens.forEach(function (token) {
    if (typeof token.value !== "string") {
      token.value = lines.sliceString(token.loc.start, token.loc.end);
    }
  });

  if (Array.isArray(ast.comments)) {
    comments = ast.comments;
    delete ast.comments;
  }

  // The later lines of a comment don't follow the indentation of the code,
  // so guessTabWidth should not count them.
  comments.forEach(function (comment) {
    const loc = comment.loc;
    if (loc && loc.end.line > loc.start.line) {
      lines.markCommentLines(loc.start.line + 1, loc.end.line);
    }
  });

  if (ast.loc) {
    // If the source was empty, some parsers give loc.{start,end}.line
    // values of 0, instead of the minimum of 1.
    util.fixFaultyLocations(ast, lines);
  } else {
    ast.loc = {
      start: lines.firstPos(),
      end: lines.lastPos(),
    };
  }

  ast.loc.lines = lines;
  ast.loc.indent = 0;

  let file;
  let program;
  if (ast.type === "Program") {
    program = ast;
    // In order to ensure we reprint leading and trailing program
    // comments, wrap the original Program node with a File node. Only
    // ESTree parsers (Acorn and Esprima) return a Program as the root AST
    // node. Most other (Babylon-like) parsers return a File.
    file = b.file(ast, options.sourceFileName || null);
    file.loc = {
      start: lines.firstPos(),
      end: lines.lastPos(),
      lines: lines,
      indent: 0,
    } as any;
  } else if (ast.type === "File") {
    file = ast;
    program = file.program;
  }

  // Expose file.tokens unless the caller passed false for options.tokens.
  if (options.tokens) {
    file.tokens = tokens;
  }

  // Expand the Program's .loc to include all comments (not just those
  // attached to the Program node, as its children may have comments as
  // well), since sometimes program.loc.{start,end} will coincide with the
  // .loc.{start,end} of the first and last *statements*, mistakenly
  // excluding comments that fall outside that region.
  const trueProgramLoc = util.getTrueLoc(
    {
      type: program.type,
      loc: program.loc,
      body: [],
      comments,
    },
    lines,
  );
  program.loc.start = trueProgramLoc!.start;
  program.loc.end = trueProgramLoc!.end;

  // Passing file.program here instead of just file means that initial
  // comments will be attached to program.body[0] instead of program.
  attachComments(comments, program.body.length ? file.program : file, lines);

  // Return a copy of the original AST so that any changes made may be
  // compared to the original.
  const copier = new TreeCopier(lines, tokens);
  if (source !== sourceWithoutTabs) {
    copier.fixOffsets = restoreOffsets(source, sourceWithoutTabs);
  }
  const copy = copier.copy(file);
  if (copier.fixOffsets) {
    // Comments can also appear in the token list.
    for (const token of tokens) {
      if (!copier.seen.has(token)) copier.fixOffsets(token);
    }
  }
  return copy;
}

// Only the leading whitespace and line endings change in the parser
// input. Count back from each line end to recover string offsets without
// changing the visual columns that Recast uses to print the tree.
function restoreOffsets(source: string, input: string) {
  function lineEnds(text: string) {
    const ends = Array.from(
      text.matchAll(/\r\n|[\r\n\u2028\u2029]/g),
      (m) => m.index,
    );
    ends.push(text.length);
    return ends;
  }

  const original = lineEnds(source);
  const parsed = lineEnds(input);

  function lineAt(index: number, line: number) {
    if (index <= parsed[line] && (line === 0 || index > parsed[line - 1])) {
      return line;
    }

    // Recast may already have moved or removed a node's location.
    let low = 0;
    let high = parsed.length - 1;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (parsed[mid] < index) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  function offset(
    index: number,
    pos?: types.namedTypes.Position & { index?: number },
  ) {
    if (index === 0) return 0;
    const line = lineAt(index, pos ? pos.line - 1 : -1);
    const result = index + original[line] - parsed[line];
    // Babel can share positions between nodes and tokens.
    if (pos?.index === index) pos.index = result;
    return result;
  }

  return function (node: any) {
    const loc = node.loc;
    if (typeof node.start === "number") {
      node.start = offset(node.start, loc?.start);
    }
    if (typeof node.end === "number") {
      node.end = offset(node.end, loc?.end);
    }
    if (Array.isArray(node.range)) {
      node.range = [
        offset(node.range[0], loc?.start),
        offset(node.range[1], loc?.end),
      ];
    }
  };
}

const stringTypes = [
  "Literal",
  "StringLiteral",
  "DirectiveLiteral",
  "StringLiteralTypeAnnotation",
];

// Whether a string literal spans several lines, which takes a line continuation
// or, since ES2019, an unescaped U+2028 or U+2029.
function isMultilineString(node: any) {
  if (!stringTypes.includes(node.type)) {
    return false;
  }
  const raw = node.extra?.raw ?? node.raw;
  return typeof raw === "string" && /\\[\r\n]|[\u2028\u2029]/.test(raw);
}

// A line break with the spaces after it, an escape sequence, or other text.
const literalTextExp =
  /(\\?(?:\r?\n|[\u2028\u2029]))( *)|\\(?:u\{([\da-fA-F]*)\}|u.{4}|x..|[0-3][0-7]{0,2}|[4-7][0-7]?|[^])|[^\\\r\n\u2028\u2029]+/g;

// The parser saw a source without tabs (see sourceWithoutTabs), but whitespace
// at the start of a line in a string or template literal is part of its value,
// so put back what the real source has there. The new cooked value is null if
// there was none, or if it does not follow from the raw one, as for a JSX
// attribute with an HTML entity.
function restoreLiteralWhitespace(
  raw: string,
  cooked: unknown,
  line: number,
  lines: Lines,
) {
  let cookedPos = 0;
  let newCooked = typeof cooked === "string" ? "" : null;

  const newRaw = raw.replace(
    literalTextExp,
    (text: string, lineBreak?: string, spaces?: string, codePoint?: string) => {
      let cookedLength = text.length;
      let whitespace = "";
      let separator: string | undefined;
      if (lineBreak) {
        // A backslash before the line break removes it from the cooked value.
        cookedLength = lineBreak[0] === "\\" ? 0 : 1;
        whitespace = lines.getLeadingWhitespace(++line);
        separator = lines.getSeparator(line);
      } else if (text[0] === "\\") {
        cookedLength = parseInt(codePoint!, 16) > 0xffff ? 2 : 1;
      }

      if (newCooked !== null) {
        const part = (cooked as string).slice(
          cookedPos,
          cookedPos + cookedLength,
        );
        const isPlainText = !lineBreak && text[0] !== "\\";
        newCooked =
          isPlainText && part !== text ? null : newCooked + part + whitespace;
        cookedPos += cookedLength + (spaces ? spaces.length : 0);
      }

      if (!lineBreak) return text;
      // After a backslash, the parser saw another line terminator in place of a U+2028 or U+2029
      // (see toParserInput).
      return (
        (separator ? lineBreak.replace(/\r?\n/, separator) : lineBreak) +
        whitespace
      );
    },
  );

  if (newCooked !== null && cookedPos !== (cooked as string).length) {
    newCooked = null;
  }
  return { raw: newRaw, cooked: newCooked };
}

function restoreTemplateWhitespace(node: any, lines: Lines) {
  // The cooked value is null if a tagged template has an invalid escape.
  const { raw, cooked } = node.value;
  const restored = restoreLiteralWhitespace(
    raw,
    cooked,
    node.loc.start.line,
    lines,
  );
  node.value.raw = restored.raw;
  if (restored.cooked !== null) {
    node.value.cooked = restored.cooked;
  }
}

function restoreStringWhitespace(node: any, lines: Lines) {
  const { extra } = node;
  const raw = extra?.raw ?? node.raw;
  // The value of a DirectiveLiteral is its raw text without the quotes.
  const isDirective = node.type === "DirectiveLiteral";
  const restored = restoreLiteralWhitespace(
    raw.slice(1, -1),
    isDirective ? extra?.expressionValue : node.value,
    node.loc.start.line,
    lines,
  );

  const newRaw = raw[0] + restored.raw + raw[raw.length - 1];
  const value = isDirective ? restored.raw : restored.cooked;
  if (value !== null) {
    node.value = value;
  }
  if (extra) {
    extra.raw = newRaw;
    if (value !== null && "rawValue" in extra) {
      extra.rawValue = value;
    }
    if (isDirective && restored.cooked !== null) {
      extra.expressionValue = restored.cooked;
    }
  } else {
    node.raw = newRaw;
  }
}

interface TreeCopierType {
  fixOffsets?: (node: any) => void;
  lines: Lines;
  tokens: util.Token[];
  startTokenIndex: number;
  endTokenIndex: number;
  indent: number;
  seen: Map<object, any>;
  copy(node: any): any;
  findTokenRange(loc: util.TokenizedLoc): void;
}

interface TreeCopierConstructor {
  new (lines: Lines, tokens: util.Token[]): TreeCopierType;
}

const TreeCopier = function TreeCopier(
  this: TreeCopierType,
  lines: Lines,
  tokens: util.Token[],
) {
  invariant(this instanceof TreeCopier);
  this.lines = lines;
  this.tokens = tokens;
  this.startTokenIndex = 0;
  this.endTokenIndex = tokens.length;
  this.indent = 0;
  this.seen = new Map();
} as unknown as TreeCopierConstructor;

const TCp: TreeCopierType = TreeCopier.prototype;

const originalProperty: PropertyDescriptor = {
  configurable: false,
  enumerable: false,
  writable: true,
};

// Whether the node is a method, getter or setter with its function in .value.
function isMethodWithValue(node: any) {
  return (
    (n.FunctionExpression.check(node.value) ||
      node.value?.type === "TSEmptyBodyFunctionExpression") &&
    (n.MethodDefinition.check(node) ||
      (n.Property.check(node) &&
        (node.method || node.kind === "get" || node.kind === "set")))
  );
}

TCp.copy = function (node) {
  if (typeof node !== "object") {
    return node;
  }

  // Some parsers (e.g. esprima and acorn) reuse one Identifier object for
  // both names of an unaliased specifier or shorthand property. Copy each
  // occurrence separately so renaming one name doesn't rename the other.
  const seenCopy = this.seen.get(node);
  if (seenCopy && node.type !== "Identifier") {
    return seenCopy;
  }

  if (isArray.check(node)) {
    const copy = node.slice();
    this.seen.set(node, copy);
    node.forEach(function (this: TreeCopierType, item, i) {
      copy[i] = this.copy(item);
    }, this);
    return copy;
  }

  if (!isObject.check(node)) {
    return node;
  }

  if (!seenCopy && node.type) this.fixOffsets?.(node);
  util.fixFaultyLocations(node, this.lines);

  const copy: any = Object.create(Object.getPrototypeOf(node));
  // Provide a link from the copy to the original.
  Object.defineProperty(copy, "original", originalProperty);
  copy.original = node;

  this.seen.set(node, copy);

  const loc = node.loc;
  const oldIndent = this.indent;
  let newIndent = oldIndent;

  const type = node.type;
  if (loc) {
    // When node is a comment, we set node.loc.indent to
    // node.loc.start.column so that, when/if we print the comment by
    // itself, we can strip that much whitespace from the left margin of
    // the comment. This only really matters for multiline Block comments,
    // but it doesn't hurt for Line comments.
    if (
      type === "Block" ||
      type === "Line" ||
      type === "CommentBlock" ||
      type === "CommentLine" ||
      this.lines.isPrecededOnlyByWhitespace(loc.start)
    ) {
      newIndent = this.indent = loc.start.column;
    }

    // Every node.loc has a reference to the original source lines as well
    // as a complete list of source tokens.
    loc.lines = this.lines;
    loc.tokens = this.tokens;
    loc.indent = newIndent;

    // Set loc.start.token and loc.end.token such that
    // loc.tokens.slice(loc.start.token, loc.end.token) returns a list of
    // all the tokens that make up this node.
    this.findTokenRange(loc);

    // The text after a newline in a template literal, or on the later lines
    // of a string literal, is part of the string's value, so
    // reusing this source must never reindent those lines.
    if (
      (type === "TemplateElement" || isMultilineString(node)) &&
      loc.end.line > loc.start.line
    ) {
      this.lines.lockIndentation(loc.start.line + 1, loc.end.line);
      if (type === "TemplateElement") {
        restoreTemplateWhitespace(node, this.lines);
      } else {
        restoreStringWhitespace(node, this.lines);
      }
    }
  }

  const oldStartTokenIndex = this.startTokenIndex;
  const oldEndTokenIndex = this.endTokenIndex;

  const keys = Object.keys(node);
  const keyCount = keys.length;
  for (let i = 0; i < keyCount; ++i) {
    const key = keys[i];
    if (key === "loc") {
      // The originals of exported declarations have no .loc, so that they are
      // never reprinted alone, see fixFaultyLocations.
      copy.loc = loc || util.exportedLocs.get(node) || null;
    } else if (key === "tokens" && type === "File") {
      // Preserve file.tokens (uncopied) in case client code cares about
      // it, even though Recast ignores it when reprinting.
      copy.tokens = node.tokens;
    } else {
      const value = node[key];
      copy[key] =
        typeof value === "object" && value !== null ? this.copy(value) : value;
    }
  }

  if (isMethodWithValue(node)) {
    // `(a) {}` in `foo(a) {}` is the source of a function, but it can't be reused
    // as a function expression or replaced with one. Without the .loc of the
    // original, the patcher reprints the whole method instead. This can't be part
    // of fixFaultyLocations, because comments are attached by the same .loc.
    node.value.loc = null;
  }

  this.indent = oldIndent;
  this.startTokenIndex = oldStartTokenIndex;
  this.endTokenIndex = oldEndTokenIndex;

  return copy;
};

// If we didn't have any idea where in loc.tokens to look for tokens
// contained by this loc, a binary search would be appropriate, but
// because we maintain this.startTokenIndex and this.endTokenIndex as we
// traverse the AST, we only need to make small (linear) adjustments to
// those indexes with each recursive iteration.
TCp.findTokenRange = function (loc) {
  // In the unlikely event that loc.tokens[this.startTokenIndex] starts
  // *after* loc.start, we need to rewind this.startTokenIndex first.
  while (this.startTokenIndex > 0) {
    const token = loc.tokens[this.startTokenIndex];
    // There is no token at this index after a comment at the end of the file,
    // which starts after the last token.
    if (!token || util.comparePos(loc.start, token.loc.start) < 0) {
      --this.startTokenIndex;
    } else break;
  }

  // In the unlikely event that loc.tokens[this.endTokenIndex - 1] ends
  // *before* loc.end, we need to fast-forward this.endTokenIndex first.
  while (this.endTokenIndex < loc.tokens.length) {
    const token = loc.tokens[this.endTokenIndex];
    if (util.comparePos(token.loc.end, loc.end) <= 0) {
      ++this.endTokenIndex;
    } else break;
  }

  // Increment this.startTokenIndex until we've found the first token
  // contained by this node.
  while (this.startTokenIndex < this.endTokenIndex) {
    const token = loc.tokens[this.startTokenIndex];
    if (util.comparePos(token.loc.start, loc.start) < 0) {
      ++this.startTokenIndex;
    } else break;
  }

  // Index into loc.tokens of the first token within this node.
  loc.start.token = this.startTokenIndex;

  // Decrement this.endTokenIndex until we've found the first token after
  // this node (not contained by the node).
  while (this.endTokenIndex > this.startTokenIndex) {
    const token = loc.tokens[this.endTokenIndex - 1];
    if (util.comparePos(loc.end, token.loc.end) < 0) {
      --this.endTokenIndex;
    } else break;
  }

  // Index into loc.tokens of the first token *after* this node.
  // If loc.start.token === loc.end.token, the node contains no tokens,
  // and the index is that of the next token following this node.
  loc.end.token = this.endTokenIndex;
};
