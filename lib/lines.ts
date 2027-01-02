import invariant from "tiny-invariant";
import sourceMap from "source-map-js";
import type { RawSourceMap } from "source-map-js";
import { normalize as normalizeOptions, Options } from "./options";
import { namedTypes } from "ast-types";
import { comparePos, getLineTerminator } from "./util";
import Mapping from "./mapping";

type Pos = namedTypes.Position;

// Goals:
// 1. Minimize new string creation.
// 2. Keep (de)identation O(lines) time.
// 3. Permit negative indentations.
// 4. Enforce immutability.
// 5. No newline characters.

type LineInfo = {
  readonly line: string;
  readonly indent: number;
  readonly locked: boolean;
  // Whether the whitespace at the start of this line is part of the value of a
  // literal in the original source. Other locked lines are often new code, such
  // as that in the expressions of a template literal.
  readonly verbatim?: boolean;
  // The original indentation remaining after a slice or a dedent, as used
  // for tab width conversion. The line itself is still used for printing.
  readonly tabIndent?: string;
  readonly sliceStart: number;
  readonly sliceEnd: number;
  // The U+2028 or U+2029 before this line, if it follows one.
  readonly separator?: string;
};

type MutableLineInfo = {
  -readonly [K in keyof LineInfo]: LineInfo[K];
};

export class Lines {
  public readonly length: number;
  public readonly name: string | null;
  private mappings: Mapping[] = [];
  private cachedTabWidth: number | void = void 0;
  private cachedUseTabs: boolean | void = void 0;
  // The later lines of the comments in the source, set by the parser.
  private commentLines: Set<number> | undefined;

  constructor(
    private infos: LineInfo[],
    sourceFileName: string | null = null,
    // The most common one of \n, \r\n and \r in the string that these lines
    // were created from, or null if it had none of them.
    public readonly lineTerminator: string | null = null,
    // The number of columns that a tab counts for in the indentation of these
    // lines, or null if they were not created from a string that may have tabs.
    public readonly tabWidth: number | null = null,
  ) {
    invariant(infos.length > 0);
    this.length = infos.length;
    this.name = sourceFileName || null;

    if (this.name) {
      this.mappings.push(
        new Mapping(this, {
          start: this.firstPos(),
          end: this.lastPos(),
        }),
      );
    }
  }

  toString(options?: Options) {
    return this.sliceString(this.firstPos(), this.lastPos(), options);
  }

  getSourceMap(
    sourceMapName: string | null | undefined,
    sourceRoot?: string | null,
    options?: Options,
  ): RawSourceMap | null {
    if (!sourceMapName) {
      // Although we could make up a name or generate an anonymous
      // source map, instead we assume that any consumer who does not
      // provide a name does not actually want a source map.
      return null;
    }

    const targetLines = this;

    const smg = new sourceMap.SourceMapGenerator({
      file: sourceMapName,
      sourceRoot: sourceRoot || undefined,
    });
    const sourcesToContents: Record<string, string> = {};
    const targetTextLines = targetLines
      .toString({ ...options, lineTerminator: "\n" })
      .split("\n");

    // A column of a Lines object counts a tab in the indentation as tabWidth
    // columns, but a column in a source map counts it as one character. The
    // rest of the line is the same, so measure from the end of the line.
    function getTextPos(lines: Lines, { line, column }: Pos, text: string) {
      if (line === 1) {
        // A byte order mark is not part of the code, so column 0 is after it.
        text = text.replace(/^\uFEFF/, "");
      }

      return {
        line,
        column: text.length - (lines.getLineLength(line) - column),
      };
    }

    targetLines.mappings.forEach(function (mapping) {
      const sourceCursor =
        mapping.sourceLines.skipSpaces(mapping.sourceLoc.start) ||
        mapping.sourceLines.lastPos();

      const targetCursor =
        targetLines.skipSpaces(mapping.targetLoc.start) ||
        targetLines.lastPos();

      while (
        comparePos(sourceCursor, mapping.sourceLoc.end) < 0 &&
        comparePos(targetCursor, mapping.targetLoc.end) < 0
      ) {
        const sourceChar = mapping.sourceLines.charAt(sourceCursor);
        const targetChar = targetLines.charAt(targetCursor);
        invariant(sourceChar === targetChar);

        const sourceName = mapping.sourceLines.name!;

        // Add mappings one character at a time for maximum resolution.
        smg.addMapping({
          source: sourceName,
          original: getTextPos(
            mapping.sourceLines,
            sourceCursor,
            mapping.sourceLines.infos[sourceCursor.line - 1].line,
          ),
          generated: getTextPos(
            targetLines,
            targetCursor,
            targetTextLines[targetCursor.line - 1],
          ),
        });

        if (!hasOwn.call(sourcesToContents, sourceName)) {
          // toString() would replace the tabs of a source that was parsed with
          // a tabWidth other than the default.
          const sourceContent = mapping.sourceLines.infos
            .map((info) => info.line)
            .join(getLineTerminator());
          smg.setSourceContent(sourceName, sourceContent);
          sourcesToContents[sourceName] = sourceContent;
        }

        targetLines.nextPos(targetCursor, true);
        mapping.sourceLines.nextPos(sourceCursor, true);
      }
    });

    return smg.toJSON();
  }

  bootstrapCharAt(pos: Pos) {
    invariant(typeof pos === "object");
    invariant(typeof pos.line === "number");
    invariant(typeof pos.column === "number");

    const line = pos.line,
      column = pos.column,
      strings = this.toString().split(lineTerminatorSeqExp),
      string = strings[line - 1];

    if (typeof string === "undefined") return "";

    if (column === string.length && line < strings.length) return "\n";

    if (column >= string.length) return "";

    return string.charAt(column);
  }

  charAt(pos: Pos) {
    invariant(typeof pos === "object");
    invariant(typeof pos.line === "number");
    invariant(typeof pos.column === "number");

    let line = pos.line,
      column = pos.column,
      secret = this,
      infos = secret.infos,
      info = infos[line - 1],
      c = column;

    if (typeof info === "undefined" || c < 0) return "";

    const indent = this.getIndentAt(line);
    if (c < indent) return " ";

    c += info.sliceStart - indent;

    if (c === info.sliceEnd && line < this.length) return "\n";

    if (c >= info.sliceEnd) return "";

    return info.line.charAt(c);
  }

  stripMargin(width: number, skipFirstLine: boolean) {
    if (width === 0) return this;

    invariant(width > 0, "negative margin: " + width);

    if (skipFirstLine && this.length === 1) return this;

    const lines = new Lines(
      this.infos.map(function (info, i) {
        if (info.line && (i > 0 || !skipFirstLine)) {
          info = {
            ...info,
            indent: Math.max(0, info.indent - width),
          };
        }
        return info;
      }),
    );

    return this.reindentMappings(lines);
  }

  indent(by: number) {
    if (by === 0) {
      return this;
    }

    const lines = new Lines(
      this.infos.map(function (info) {
        if (info.line && !info.locked) {
          info = {
            ...info,
            indent: info.indent + by,
          };
        }
        return info;
      }),
    );

    return this.reindentMappings(lines);
  }

  indentTail(by: number) {
    if (by === 0) {
      return this;
    }

    if (this.length < 2) {
      return this;
    }

    const lines = new Lines(
      this.infos.map(function (info, i) {
        if (i > 0 && info.line && !info.locked) {
          info = {
            ...info,
            indent: info.indent + by,
          };
        }

        return info;
      }),
    );

    return this.reindentMappings(lines);
  }

  // Returns the same lines with an indentation that counts a tab as `to`
  // columns, if that of these lines counts a tab as `from` columns.
  changeTabWidth(from: number, to: number) {
    if (from === to) {
      return this;
    }

    const lines = new Lines(
      this.infos.map((info) => {
        const before = info.line.slice(0, info.sliceStart);
        const whitespace =
          info.tabIndent ?? (isOnlyWhitespace(before) ? before : "");
        const originalIndent = countSpaces(whitespace, from);
        // Dedenting cuts into the source whitespace before its tabs are
        // converted. Any additional shift comes from moving this line.
        const removed = Math.min(
          originalIndent,
          Math.max(0, originalIndent - info.indent),
        );
        const remaining = removed
          ? trimIndent(whitespace, removed, from)
          : whitespace;
        const shift = info.indent - originalIndent + removed;
        const tabs = Math.trunc(shift / from);

        return {
          ...info,
          tabIndent: removed ? remaining : info.tabIndent,
          indent:
            countSpaces(remaining, to) + tabs * to + (shift - tabs * from),
        };
      }),
    );

    return this.reindentMappings(lines);
  }

  // Copies this.mappings into the given reindented Lines, shifting each
  // mapping by however far its own lines actually moved.
  private reindentMappings(lines: Lines) {
    invariant(lines.mappings.length === 0);
    this.mappings.forEach((mapping) =>
      lines.mappings.push(mapping.reindent(this, lines)),
    );
    return lines;
  }

  lockIndentTail() {
    if (this.length < 2) {
      return this;
    }

    const lines = new Lines(
      this.infos.map((info, i) => ({
        ...info,
        locked: i > 0,
      })),
    );
    lines.mappings = this.mappings.slice();
    return lines;
  }

  // Marks lines firstLine..lastLine (1-based, inclusive) so that indent and
  // indentTail never change them. Lines objects are otherwise immutable, so
  // this is only for use by the parser, before the Lines are shared.
  lockIndentation(firstLine: number, lastLine: number) {
    for (let line = firstLine; line <= lastLine; ++line) {
      this.infos[line - 1] = {
        ...this.infos[line - 1],
        locked: true,
        verbatim: true,
      };
    }
  }

  // Marks lines firstLine..lastLine (1-based, inclusive) as the later lines
  // of a comment, which guessTabWidth leaves out. Like lockIndentation, this
  // is only for use by the parser, before the Lines are shared.
  markCommentLines(firstLine: number, lastLine: number) {
    const commentLines = (this.commentLines ||= new Set());
    for (let line = firstLine; line <= lastLine; ++line) {
      commentLines.add(line);
    }
  }

  // The whitespace that line (1-based) starts with in the source, where a tab
  // is still a tab.
  getLeadingWhitespace(line: number) {
    const info = this.infos[line - 1];
    return info.line.slice(0, info.sliceStart);
  }

  getIndentAt(line: number) {
    invariant(line >= 1, "no line " + line + " (line numbers start from 1)");
    return Math.max(this.infos[line - 1].indent, 0);
  }

  guessTabWidth() {
    if (typeof this.cachedTabWidth === "number") {
      return this.cachedTabWidth;
    }

    const counts: number[] = []; // Sparse array.
    let lastIndent = 0;

    for (let line = 1, last = this.length; line <= last; ++line) {
      const info = this.infos[line - 1];
      const sliced = info.line.slice(info.sliceStart, info.sliceEnd);

      // Whitespace-only lines don't tell us much about the likely tab
      // width of this code.
      if (isOnlyWhitespace(sliced)) {
        continue;
      }

      // Neither do the later lines of a comment, which are often indented
      // by one more space than the line that opens it, as in JSDoc comments.
      if (this.commentLines?.has(line)) {
        continue;
      }

      const diff = Math.abs(info.indent - lastIndent);
      counts[diff] = ~~counts[diff] + 1;
      lastIndent = info.indent;
    }

    let maxCount = -1;
    let result = 2;

    for (let tabWidth = 1; tabWidth < counts.length; tabWidth += 1) {
      if (hasOwn.call(counts, tabWidth) && counts[tabWidth] > maxCount) {
        maxCount = counts[tabWidth];
        result = tabWidth;
      }
    }

    return (this.cachedTabWidth = result);
  }

  // Whether more lines are indented with tabs than with spaces.
  guessUseTabs() {
    if (typeof this.cachedUseTabs === "boolean") {
      return this.cachedUseTabs;
    }

    let balance = 0;

    this.infos.forEach(({ line, locked, sliceStart, sliceEnd }, i) => {
      // The whitespace in a template literal or a continued string is not
      // indentation, and whitespace-only lines are often left over. The later
      // lines of a comment can be indented in another way than the code.
      if (
        locked ||
        isOnlyWhitespace(line.slice(sliceStart, sliceEnd)) ||
        this.commentLines?.has(i + 1)
      ) {
        return;
      }

      if (line[0] === "\t") {
        ++balance;
      } else if (line.startsWith("  ")) {
        // A single space is most likely the one before the * of a comment.
        --balance;
      }
    });

    return (this.cachedUseTabs = balance > 0);
  }

  // Determine if the list of lines has a first line that starts with a //
  // or /* comment. If this is the case, the code may need to be wrapped in
  // parens to avoid ASI issues.
  startsWithComment() {
    if (this.infos.length === 0) {
      return false;
    }
    const firstLineInfo = this.infos[0],
      sliceStart = firstLineInfo.sliceStart,
      sliceEnd = firstLineInfo.sliceEnd,
      firstLine = firstLineInfo.line.slice(sliceStart, sliceEnd).trim();
    return (
      firstLine.length === 0 ||
      firstLine.slice(0, 2) === "//" ||
      firstLine.slice(0, 2) === "/*"
    );
  }

  isOnlyWhitespace() {
    return isOnlyWhitespace(this.toString());
  }

  isPrecededOnlyByWhitespace(pos: Pos) {
    const info = this.infos[pos.line - 1];
    const indent = Math.max(info.indent, 0);

    const diff = pos.column - indent;
    if (diff <= 0) {
      // If pos.column does not exceed the indentation amount, then
      // there must be only whitespace before it.
      return true;
    }

    const start = info.sliceStart;
    const end = Math.min(start + diff, info.sliceEnd);
    const prefix = info.line.slice(start, end);

    return isOnlyWhitespace(prefix);
  }

  getLineLength(line: number) {
    const info = this.infos[line - 1];
    return this.getIndentAt(line) + info.sliceEnd - info.sliceStart;
  }

  nextPos(pos: Pos, skipSpaces: boolean = false) {
    const l = Math.max(pos.line, 0),
      c = Math.max(pos.column, 0);

    if (c < this.getLineLength(l)) {
      pos.column += 1;

      return skipSpaces ? !!this.skipSpaces(pos, false, true) : true;
    }

    if (l < this.length) {
      pos.line += 1;
      pos.column = 0;

      return skipSpaces ? !!this.skipSpaces(pos, false, true) : true;
    }

    return false;
  }

  prevPos(pos: Pos, skipSpaces: boolean = false) {
    let l = pos.line,
      c = pos.column;

    if (c < 1) {
      l -= 1;

      if (l < 1) return false;

      c = this.getLineLength(l);
    } else {
      c = Math.min(c - 1, this.getLineLength(l));
    }

    pos.line = l;
    pos.column = c;

    return skipSpaces ? !!this.skipSpaces(pos, true, true) : true;
  }

  firstPos() {
    // Trivial, but provided for completeness.
    return { line: 1, column: 0 };
  }

  lastPos() {
    return {
      line: this.length,
      column: this.getLineLength(this.length),
    };
  }

  skipSpaces(
    pos: Pos,
    backward: boolean = false,
    modifyInPlace: boolean = false,
  ) {
    if (pos) {
      pos = modifyInPlace
        ? pos
        : {
            line: pos.line,
            column: pos.column,
          };
    } else if (backward) {
      pos = this.lastPos();
    } else {
      pos = this.firstPos();
    }

    if (backward) {
      while (this.prevPos(pos)) {
        if (!isOnlyWhitespace(this.charAt(pos)) && this.nextPos(pos)) {
          return pos;
        }
      }

      return null;
    } else {
      while (isOnlyWhitespace(this.charAt(pos))) {
        if (!this.nextPos(pos)) {
          return null;
        }
      }

      return pos;
    }
  }

  trimLeft() {
    const pos = this.skipSpaces(this.firstPos(), false, true);
    return pos ? this.slice(pos) : emptyLines;
  }

  trimRight() {
    const pos = this.skipSpaces(this.lastPos(), true, true);
    return pos ? this.slice(this.firstPos(), pos) : emptyLines;
  }

  trim() {
    const start = this.skipSpaces(this.firstPos(), false, true);
    if (start === null) {
      return emptyLines;
    }

    const end = this.skipSpaces(this.lastPos(), true, true);
    if (end === null) {
      return emptyLines;
    }

    return this.slice(start, end);
  }

  eachPos(
    callback: (pos: Pos) => void,
    startPos: Pos = this.firstPos(),
    skipSpaces: boolean = false,
  ) {
    const pos = this.firstPos();

    if (startPos) {
      ((pos.line = startPos.line), (pos.column = startPos.column));
    }

    if (skipSpaces && !this.skipSpaces(pos, false, true)) {
      return; // Encountered nothing but spaces.
    }

    do callback.call(this, pos);
    while (this.nextPos(pos, skipSpaces));
  }

  bootstrapSlice(start: Pos, end: Pos) {
    const strings = this.toString()
      .split(lineTerminatorSeqExp)
      .slice(start.line - 1, end.line);

    if (strings.length > 0) {
      strings.push(strings.pop()!.slice(0, end.column));
      strings[0] = strings[0].slice(start.column);
    }

    return fromString(strings.join("\n"));
  }

  slice(start?: Pos, end?: Pos) {
    if (!end) {
      if (!start) {
        // The client seems to want a copy of this Lines object, but
        // Lines objects are immutable, so it's perfectly adequate to
        // return the same object.
        return this;
      }

      // Slice to the end if no end position was provided.
      end = this.lastPos();
    }

    if (!start) {
      throw new Error("cannot slice with end but not start");
    }

    const sliced = this.infos.slice(start.line - 1, end.line);

    if (start.line === end.line) {
      sliced[0] = sliceInfo(sliced[0], start.column, end.column);
    } else {
      invariant(start.line < end.line);
      sliced[0] = sliceInfo(sliced[0], start.column);
      sliced.push(sliceInfo(sliced.pop()!, 0, end.column));
    }

    const lines = new Lines(sliced);

    if (this.mappings.length > 0) {
      const newMappings = lines.mappings;
      invariant(newMappings.length === 0);
      this.mappings.forEach(function (this: Lines, mapping) {
        const sliced = mapping.slice(this, start, end);
        if (sliced) {
          newMappings.push(sliced);
        }
      }, this);
    }

    return lines;
  }

  bootstrapSliceString(start: Pos, end: Pos, options?: Options) {
    return this.slice(start, end).toString(options);
  }

  // Like toString, but keeps every U+2028 and U+2029. A parser needs them,
  // since a string literal may contain them, but not other line terminators.
  // The exception is one after a backslash: Babel does not count it as a line
  // terminator, and the value is the same with another one.
  toParserInput(options?: Options) {
    return this.sliceString(this.firstPos(), this.lastPos(), options, true);
  }

  sliceString(
    start: Pos = this.firstPos(),
    end: Pos = this.lastPos(),
    options?: Options,
    keepSeparators = false,
  ) {
    const { tabWidth, useTabs, reuseWhitespace, lineTerminator } = options
      ? normalizeOptions(options)
      : defaultOptions;

    const parts: string[] = [];

    for (let line = start.line; line <= end.line; ++line) {
      let info = this.infos[line - 1];

      if (line > start.line) {
        // A locked line is part of a string or template literal, where
        // another line terminator would change the value.
        const keepSeparator = keepSeparators
          ? !endsWithBackslashEscape(parts[parts.length - 1])
          : info.locked;
        parts.push((keepSeparator && info.separator) || lineTerminator);
      }

      if (line === start.line) {
        if (line === end.line) {
          info = sliceInfo(info, start.column, end.column);
        } else {
          info = sliceInfo(info, start.column);
        }
      } else if (line === end.line) {
        info = sliceInfo(info, 0, end.column);
      }

      const indent = Math.max(info.indent, 0);

      const before = info.line.slice(0, info.sliceStart);
      if (
        isOnlyWhitespace(before) &&
        (info.verbatim ||
          (reuseWhitespace && countSpaces(before, tabWidth) === indent))
      ) {
        // Reuse original spaces if the indentation is correct.
        parts.push(info.line.slice(0, info.sliceEnd));
        continue;
      }

      let tabs = 0;
      let spaces = indent;

      if (useTabs) {
        tabs = Math.floor(indent / tabWidth);
        spaces -= tabs * tabWidth;
      }

      let result = "";

      if (tabs > 0) {
        result += new Array(tabs + 1).join("\t");
      }

      if (spaces > 0) {
        result += new Array(spaces + 1).join(" ");
      }

      result += info.line.slice(info.sliceStart, info.sliceEnd);

      parts.push(result);
    }

    return parts.join("");
  }

  // The U+2028 or U+2029 before the given line, if it follows one.
  getSeparator(line: number) {
    return this.infos[line - 1].separator;
  }

  isEmpty() {
    return this.length < 2 && this.getLineLength(1) < 1;
  }

  join(elements: (string | Lines)[]) {
    const separator = this;
    const infos: LineInfo[] = [];
    const mappings: Mapping[] = [];
    let prevInfo: MutableLineInfo | undefined;

    function appendLines(linesOrNull: Lines | null) {
      if (linesOrNull === null) {
        return;
      }

      if (prevInfo) {
        const info = linesOrNull.infos[0];
        const indent = info.indent > 0 ? " ".repeat(info.indent) : "";
        const prevLine = infos.length;
        const prevColumn =
          Math.max(prevInfo.indent, 0) +
          prevInfo.sliceEnd -
          prevInfo.sliceStart;

        const isLineEmpty = prevInfo.indent === 0 && prevInfo.sliceEnd === 0;
        const isPieceBlank = info.sliceStart === info.sliceEnd;

        if (isLineEmpty && !isPieceBlank && !prevInfo.locked && !info.locked) {
          // Nothing comes before this piece on its line, so its indentation
          // is the indentation of the line. As literal spaces, it could not
          // be converted to tabs later.
          prevInfo.line = info.line.slice(info.sliceStart, info.sliceEnd);
          prevInfo.indent = info.indent;
          prevInfo.tabIndent = info.tabIndent;
          prevInfo.sliceStart = 0;
        } else {
          prevInfo.line =
            prevInfo.line.slice(0, prevInfo.sliceEnd) +
            indent +
            info.line.slice(info.sliceStart, info.sliceEnd);
        }

        // Whether a line can be reindented depends on what starts it, so a
        // locked piece only locks the line when nothing comes before it.
        prevInfo.locked =
          prevInfo.locked ||
          (info.locked && prevInfo.sliceStart === prevInfo.sliceEnd);

        prevInfo.sliceEnd = prevInfo.line.length;

        if (linesOrNull.mappings.length > 0) {
          linesOrNull.mappings.forEach(function (mapping) {
            mappings.push(mapping.add(prevLine, prevColumn));
          });
        }
      } else if (linesOrNull.mappings.length > 0) {
        mappings.push.apply(mappings, linesOrNull.mappings);
      }

      linesOrNull.infos.forEach(function (info, i) {
        if (!prevInfo || i > 0) {
          prevInfo = { ...info };
          infos.push(prevInfo);
        }
      });
    }

    function appendWithSeparator(linesOrNull: Lines | null, i: number) {
      if (i > 0) appendLines(separator);
      appendLines(linesOrNull);
    }

    elements
      .map(function (elem) {
        const lines = fromString(elem);
        if (lines.isEmpty()) return null;
        return lines;
      })
      .forEach((linesOrNull, i) => {
        if (separator.isEmpty()) {
          appendLines(linesOrNull);
        } else {
          appendWithSeparator(linesOrNull, i);
        }
      });

    if (infos.length < 1) return emptyLines;

    const lines = new Lines(infos);

    lines.mappings = mappings;

    return lines;
  }

  concat(...args: (string | Lines)[]) {
    const list: typeof args = [this];
    list.push.apply(list, args);
    invariant(list.length === args.length + 1);
    return emptyLines.join(list);
  }
}

// Many small strings are converted and sliced without any options.
const defaultOptions = normalizeOptions();

const fromStringCache: Record<string, Lines> = {};
const hasOwn = fromStringCache.hasOwnProperty;
const maxCacheKeyLen = 10;

export function countSpaces(spaces: string, tabWidth?: number) {
  return countSpaceColumns(spaces, tabWidth, 0);
}

function countSpaceColumns(
  spaces: string,
  tabWidth: number | undefined,
  count: number,
) {
  const len = spaces.length;

  for (let i = 0; i < len; ++i) {
    switch (spaces.charCodeAt(i)) {
      case 9: {
        // '\t'
        invariant(typeof tabWidth === "number");
        invariant(tabWidth > 0);

        const next = Math.ceil(count / tabWidth) * tabWidth;
        count = next === count ? count + tabWidth : next;
        break;
      }

      case 11: // '\v'
      case 12: // '\f'
      case 13: // '\r'
      case 0xfeff: // zero-width non-breaking space
        // These characters contribute nothing to indentation.
        break;

      default:
        // Treat all other whitespace like ' '.
        count += 1;
        break;
    }
  }

  return count;
}

function trimIndent(whitespace: string, margin: number, tabWidth: number) {
  let index = 0;
  let column = 0;

  // Keep the remaining tabs aligned to a tab stop. Any columns between the
  // cut and that stop become spaces after counting the remaining tabs.
  while (
    index < whitespace.length &&
    (column < margin || column % tabWidth !== 0)
  ) {
    column = countSpaceColumns(whitespace[index++], tabWidth, column);
  }

  return whitespace.slice(index) + " ".repeat(column - margin);
}

// Any other whitespace, such as a non-breaking space, is not used to indent
// code, but can be part of the text of a JSX element or a template literal.
const leadingSpaceExp = /^[\t\v\f\r \ufeff]*/;

// As specified here: http://www.ecma-international.org/ecma-262/6.0/#sec-line-terminators
const lineTerminatorSeqExp =
  /\u000D\u000A|\u000D(?!\u000A)|\u000A|\u2028|\u2029/;

// Whether the last character is a backslash that is not itself escaped.
function endsWithBackslashEscape(string: string) {
  let count = 0;
  while (count < string.length && string[string.length - 1 - count] === "\\") {
    ++count;
  }
  return count % 2 === 1;
}

// The U+2028 or U+2029 before each line of the given string. Most strings have
// none, and then the result is empty.
function findSeparators(string: string): (string | undefined)[] {
  if (!/[\u2028\u2029]/.test(string)) return [];
  const terminators = string.match(new RegExp(lineTerminatorSeqExp, "g"))!;
  return [
    undefined,
    ...terminators.map((t) => (/[\r\n]/.test(t) ? undefined : t)),
  ];
}

// U+2028 and U+2029 do not count. Unlike \r\n and \r, they are not the same as
// \n in a template literal, so using them could change the value of one.
function guessLineTerminator(string: string) {
  const counts = new Map<string, number>();
  let maxCount = 0;
  let result: string | null = null;

  for (const [terminator] of string.matchAll(/\r\n?|\n/g)) {
    const count = (counts.get(terminator) || 0) + 1;
    counts.set(terminator, count);

    if (count > maxCount) {
      maxCount = count;
      result = terminator;
    }
  }

  return result;
}

/**
 * @param {Object} options - Options object that configures printing.
 */
export function fromString(string: string | Lines, options?: Options): Lines {
  if (string instanceof Lines) return string;

  string += "";

  const tabWidth = options && options.tabWidth;
  const tabless = string.indexOf("\t") < 0;
  const cacheable = !options && tabless && string.length <= maxCacheKeyLen;

  invariant(
    tabWidth || tabless,
    "No tab width specified but encountered tabs in string\n" + string,
  );

  if (cacheable && hasOwn.call(fromStringCache, string))
    return fromStringCache[string];

  const separators = findSeparators(string);
  const strings = string.split(lineTerminatorSeqExp);
  const lines = new Lines(
    strings.map(function (line, i) {
      // TODO: handle null exec result
      const spaces = leadingSpaceExp.exec(line)![0];
      return {
        line: line,
        indent: countSpaces(spaces, tabWidth),
        // Boolean indicating whether this line can be reindented.
        locked: false,
        sliceStart: spaces.length,
        sliceEnd: line.length,
        separator: separators[i],
      };
    }),
    options?.sourceFileName,
    strings.length > 1 ? guessLineTerminator(string) : null,
    tabWidth,
  );

  if (cacheable) fromStringCache[string] = lines;

  return lines;
}

// Like fromString, but for the text of a JSX element, where only spaces and
// tabs can be indentation. Any other whitespace is part of the text.
export function fromJSXText(string: string, options: Options): Lines {
  // U+2028 and U+2029 are part of the text in JSX, not the end of a line.
  const text = string.replace(
    /[\u2028\u2029]/g,
    (char) => `&#${char.charCodeAt(0)};`,
  );
  return new Lines(
    text.split(lineTerminatorSeqExp).map((line) => {
      const spaces = /^[ \t]*/.exec(line)![0];
      return {
        line: line,
        indent: countSpaces(spaces, options.tabWidth),
        locked: false,
        sliceStart: spaces.length,
        sliceEnd: line.length,
      };
    }),
  );
}

// Like fromString, but for text that must be printed exactly as it is, such as
// that of a template literal: leading whitespace is not indentation here, so
// no option may change it.
export function fromVerbatimString(string: string): Lines {
  const separators = findSeparators(string);
  return new Lines(
    string.split(lineTerminatorSeqExp).map((line, i) => ({
      line: line,
      indent: 0,
      locked: false,
      sliceStart: 0,
      sliceEnd: line.length,
      separator: separators[i],
    })),
  ).lockIndentTail();
}

function isOnlyWhitespace(string: string) {
  return !/\S/.test(string);
}

function sliceInfo(info: LineInfo, startCol: number, endCol?: number) {
  const keepsLineStart = startCol <= 0;
  let sliceStart = info.sliceStart;
  let sliceEnd = info.sliceEnd;
  let indent = Math.max(info.indent, 0);
  let lineLength = indent + sliceEnd - sliceStart;
  let verbatim = keepsLineStart && info.verbatim;

  if (typeof endCol === "undefined") {
    endCol = lineLength;
  }

  startCol = Math.max(startCol, 0);
  endCol = Math.min(endCol, lineLength);
  endCol = Math.max(endCol, startCol);

  if (endCol < indent) {
    indent = endCol;
    sliceEnd = sliceStart;
    // Only a part of the whitespace is left.
    verbatim = false;
  } else {
    sliceEnd -= lineLength - endCol;
  }

  lineLength = endCol;
  lineLength -= startCol;

  if (startCol < indent) {
    indent -= startCol;
  } else {
    startCol -= indent;
    indent = 0;
    sliceStart += startCol;
  }

  invariant(indent >= 0);
  invariant(sliceStart <= sliceEnd);
  invariant(lineLength === indent + sliceEnd - sliceStart);

  if (
    info.indent === indent &&
    info.sliceStart === sliceStart &&
    info.sliceEnd === sliceEnd
  ) {
    return info;
  }

  return {
    line: info.line,
    indent: indent,
    // Cutting into the start of a line unlocks its indentation, but
    // trimming only the end of the line does not.
    locked: keepsLineStart && info.locked,
    verbatim: verbatim,
    tabIndent: !keepsLineStart && indent === 0 ? "" : info.tabIndent,
    sliceStart: sliceStart,
    sliceEnd: sliceEnd,
    separator: info.separator,
  };
}

export function concat(elements: (string | Lines)[]) {
  return emptyLines.join(elements);
}

// The emptyLines object needs to be created all the way down here so that
// Lines.prototype will be fully populated.
const emptyLines = fromString("");
