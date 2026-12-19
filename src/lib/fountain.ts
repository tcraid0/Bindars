import { Lexer, rules } from "fountain-js";
import { MAX_WORKSPACE_BODY_CHARS } from "./workspace-limits";
import type { Token } from "fountain-js/dist.esm/token";
import type {
  ParsedSceneHeading,
  ScriptCharacterStats,
  ScriptSceneStats,
  ScriptStats,
} from "../types";
import type { SourcePoint } from "./source-lines";
import { sourcePointAtOffset } from "./source-lines";
import type { DocumentComplexityOptions } from "./document-complexity";
import { assertDocumentComplexity } from "./document-complexity";
import { countWords, isWhitespaceCodeUnit } from "./word-count";

export interface FountainToken {
  type: string;
  text?: string;
  scene_number?: string;
  dual?: string;
  is_title?: boolean;
  depth?: number;
}

export interface FountainScene {
  id: string;
  text: string;
  index: number;
  source: SourcePoint | null;
}

export interface FountainTitlePageEntry {
  key: string;
  value: string;
}

export interface ParsedFountain {
  titlePage: FountainTitlePageEntry[];
  tokens: FountainToken[];
  scenes: FountainScene[];
}

export interface FountainSourceMap {
  titlePage: WeakMap<FountainTitlePageEntry, SourcePoint>;
  tokens: Array<SourcePoint | null>;
}

const parsedFountainSources = new WeakMap<ParsedFountain, FountainSourceMap>();

export function getFountainSourceMap(parsed: ParsedFountain): FountainSourceMap | null {
  return parsedFountainSources.get(parsed) ?? null;
}

const WORDS_PER_SCREENPLAY_PAGE = 160;
const SPOKEN_WORDS_PER_MINUTE = 150;
const SCENE_HEADING_TEXT_RE = /^(?:INT\.?\/EXT\.?|INT\/EXT\.?|I\.?\/E\.?|INT\.?|EXT\.?|EST\.?)\s+\S/i;
const SCENE_HEADING_PREFIX_RE = /^(INT\.?\/EXT\.?|INT\/EXT\.?|I\.?\/E\.?|INT\.?|EXT\.?)\s+(.+)$/i;
const ESTABLISHING_PREFIX_RE = /^EST\.?\s+(.+)$/i;
const NON_SCREENPLAY_STATS_TOKEN_TYPES = new Set(["spaces", "page_break", "section", "synopsis", "note"]);

function slugify(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\w\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

function normalizeTitleKey(type: string): string {
  return type.replace(/_/g, " ").trim();
}

/**
 * fountain-js pairs dual dialogue through a static flag on its Lexer that is
 * only written when a dialogue block is lexed. Because it tokenizes in reverse,
 * the flag left behind is the caret state of the first dialogue block, and the
 * next parse of any text inherits it. The field is private in the library's
 * type declarations; tests/fountain-parser-robustness.test.cjs guards the name.
 */
const fountainLexerState = Lexer as unknown as { lastLineWasDualDialogue: boolean };

export function parseFountain(
  text: string,
  complexityOptions: DocumentComplexityOptions = {},
): ParsedFountain {
  assertDocumentComplexity(text, "fountain", complexityOptions);
  fountainLexerState.lastLineWasDualDialogue = false;
  // The reader renders tokens itself; Fountain.parse also builds unused HTML.
  const [titlePageTokens, scriptTokens] = Lexer.tokenize(text);
  const parsedTokens = [...titlePageTokens, ...scriptTokens];

  const titlePage: FountainTitlePageEntry[] = [];
  const tokens: FountainToken[] = [];
  const scenes: FountainScene[] = [];
  const alignedSources = mapFountainTokenSources(text, titlePageTokens, scriptTokens);
  const sceneSourceCandidates = alignedSources
    ? null
    : findFountainSceneSourceCandidates(text, parsedTokens);
  const slugCounts = new Map<string, number>();
  const titlePageSourceMap = new WeakMap<FountainTitlePageEntry, SourcePoint>();
  const tokenSources: Array<SourcePoint | null> = [];

  let sceneIndex = 0;

  for (let i = 0; i < titlePageTokens.length; i += 1) {
    const token = titlePageTokens[i];
    if (token.is_title && token.text) {
      const key = normalizeTitleKey(token.type);
      const value = token.text.trim();
      if (key && value) {
        const entry: FountainTitlePageEntry = { key, value };
        titlePage.push(entry);
        const source = alignedSources?.titlePage[i] ?? null;
        if (source) titlePageSourceMap.set(entry, source);
      }
    }
  }

  for (let i = 0; i < scriptTokens.length; i += 1) {
    const token = scriptTokens[i];
    const ft: FountainToken = {
      type: token.type,
      text: token.text,
      scene_number: token.scene_number,
      dual: token.dual as string | undefined,
      is_title: token.is_title,
      depth: token.depth,
    };
    const tokenSource = alignedSources?.tokens[i] ?? null;

    if (token.type === "scene_heading" && token.text) {
      const baseSlug = slugify(token.text) || "scene";
      const count = slugCounts.get(baseSlug) || 0;
      slugCounts.set(baseSlug, count + 1);
      const id = count === 0 ? baseSlug : `${baseSlug}-${count}`;

      const source = tokenSource ?? sceneSourceCandidates?.get(sceneIndex) ?? null;
      scenes.push({ id, text: token.text, index: sceneIndex, source });
      tokenSources.push(source);
      sceneIndex++;
    } else {
      tokenSources.push(tokenSource);
    }

    tokens.push(ft);
  }

  const parsed: ParsedFountain = { titlePage, tokens, scenes };
  parsedFountainSources.set(parsed, { titlePage: titlePageSourceMap, tokens: tokenSources });
  return parsed;
}

interface StrippedSegment {
  strippedStart: number;
  originalStart: number;
  length: number;
}

interface StrippedFountainSource {
  stripped: string;
  sourcePointAt: (strippedOffset: number) => SourcePoint;
}

const TITLE_PAGE_BLOCK_RE = /^\s*(?:[\w ]+(?<!\\)\:[^\S\n]*(?:(?:\n(?: {3}|\t))?[^\S\n]*\S[^\n]*)+(?:\n|$))+/;
const TITLE_PAGE_PAIR_RE = /^(?:\s*\w[\w ]*|\s* )(?<!\\)\:[^\S\n]*(?:(?:\n(?![\w ]+\:)(?: {3}|\t))?[^\S\n]*\S[^\n]*)+(?:\n|$)/;

function stripFountainBoneyardWithMap(text: string): StrippedFountainSource {
  const normalized = text.replace(/\r\n|\r/g, "\n");
  const lineStarts: number[] = [0];
  for (let index = 0; index < normalized.length; index += 1) {
    if (normalized[index] === "\n") lineStarts.push(index + 1);
  }

  const boneyardFlags = rules.boneyard.flags.includes("g")
    ? rules.boneyard.flags
    : `${rules.boneyard.flags}g`;
  const boneyardRule = new RegExp(rules.boneyard.source, boneyardFlags);
  const segments: StrippedSegment[] = [];
  let stripped = "";
  let cursor = 0;
  let match: RegExpExecArray | null;

  while ((match = boneyardRule.exec(normalized)) !== null) {
    if (match.index > cursor) {
      const length = match.index - cursor;
      segments.push({ strippedStart: stripped.length, originalStart: cursor, length });
      stripped += normalized.slice(cursor, match.index);
    }
    const replacement = Lexer.boneyardStripper(match[0]);
    if (replacement === match[0]) {
      segments.push({ strippedStart: stripped.length, originalStart: match.index, length: match[0].length });
    }
    stripped += replacement;
    cursor = match.index + match[0].length;
    if (match[0].length === 0) break;
  }

  if (cursor < normalized.length) {
    segments.push({
      strippedStart: stripped.length,
      originalStart: cursor,
      length: normalized.length - cursor,
    });
    stripped += normalized.slice(cursor);
  }

  const originalOffsetAt = (strippedOffset: number): number => {
    if (segments.length === 0) return 0;
    let left = 0;
    let right = segments.length - 1;
    let candidate = segments.length;
    while (left <= right) {
      const middle = (left + right) >> 1;
      const segment = segments[middle];
      if (strippedOffset < segment.strippedStart) {
        candidate = middle;
        right = middle - 1;
      } else if (strippedOffset >= segment.strippedStart + segment.length) {
        left = middle + 1;
      } else {
        return segment.originalStart + (strippedOffset - segment.strippedStart);
      }
    }
    return candidate < segments.length ? segments[candidate].originalStart : normalized.length;
  };

  const sourcePointAt = (strippedOffset: number): SourcePoint => {
    const originalOffset = Math.max(0, Math.min(originalOffsetAt(strippedOffset), normalized.length));
    let left = 0;
    let right = lineStarts.length - 1;
    let lineIndex = 0;
    while (left <= right) {
      const middle = (left + right) >> 1;
      if (lineStarts[middle] <= originalOffset) {
        lineIndex = middle;
        left = middle + 1;
      } else {
        right = middle - 1;
      }
    }
    return { line: lineIndex + 1, column: originalOffset - lineStarts[lineIndex] + 1 };
  };

  return { stripped, sourcePointAt };
}

function splitScriptBlocks(scriptSource: string, baseOffset: number): Array<{ text: string; strippedStart: number }> {
  if (scriptSource.length === 0) return [];
  const blankLineFlags = rules.blank_lines.flags.includes("g")
    ? rules.blank_lines.flags
    : `${rules.blank_lines.flags}g`;
  const blankLinesRule = new RegExp(rules.blank_lines.source, blankLineFlags);
  const blocks: Array<{ text: string; strippedStart: number }> = [];
  let startOffset = 0;
  let separator: RegExpExecArray | null;
  while ((separator = blankLinesRule.exec(scriptSource)) !== null) {
    if (separator.index > startOffset) {
      blocks.push({
        text: scriptSource.slice(startOffset, separator.index),
        strippedStart: baseOffset + startOffset,
      });
    }
    startOffset = separator.index + separator[0].length;
    if (separator[0].length === 0) break;
  }
  if (startOffset < scriptSource.length) {
    blocks.push({
      text: scriptSource.slice(startOffset),
      strippedStart: baseOffset + startOffset,
    });
  }
  return blocks;
}

function mapDialogueBlockSources(
  blockText: string,
  strippedStart: number,
  sourcePointAt: (strippedOffset: number) => SourcePoint,
): { character: SourcePoint; body: Array<{ type: "parenthetical" | "lyrics" | "dialogue"; source: SourcePoint }> } {
  const start = blockText.search(/\S/);
  const cueOffset = start >= 0 ? start : 0;
  const character = sourcePointAt(strippedStart + cueOffset);
  const newline = blockText.indexOf("\n", cueOffset);
  let bodyStart = -1;
  if (newline >= 0) {
    for (let index = newline; index < blockText.length && /\s/.test(blockText[index]); index += 1) {
      if (blockText[index] === "\n" && index + 1 < blockText.length && blockText[index + 1] !== "\n") {
        bodyStart = index + 1;
      }
    }
  }

  const body: Array<{ type: "parenthetical" | "lyrics" | "dialogue"; source: SourcePoint }> = [];
  if (bodyStart < 0) return { character, body };

  const parts = blockText.slice(bodyStart).split("\n");
  let offset = bodyStart;
  for (const part of parts) {
    const partOffset = offset;
    offset += part.length + 1;
    if (!part.length) continue;

    let text = part;
    if (rules.line_break.test(text)) text = "";
    text = text.trim();
    const leading = part.search(/\S/);
    const lineSource = sourcePointAt(strippedStart + partOffset + (leading >= 0 ? leading : 0));
    const previous = body[body.length - 1];

    if (rules.parenthetical.test(text)) {
      body.push({ type: "parenthetical", source: lineSource });
    } else if (rules.lyrics.test(text)) {
      if (previous?.type !== "lyrics") body.push({ type: "lyrics", source: lineSource });
    } else if (previous?.type !== "dialogue") {
      body.push({ type: "dialogue", source: lineSource });
    }
  }

  return { character, body };
}

function mapFountainTokenSources(
  text: string,
  titlePageTokens: Token[],
  scriptTokens: Token[],
): { titlePage: Array<SourcePoint | null>; tokens: Array<SourcePoint | null> } | null {
  const { stripped, sourcePointAt } = stripFountainBoneyardWithMap(text);
  const titlePageSources: Array<SourcePoint | null> = [];
  let scriptStartOffset = 0;

  if (titlePageTokens.length > 0 && rules.title_page.test(stripped)) {
    const blockMatch = stripped.match(TITLE_PAGE_BLOCK_RE);
    if (blockMatch) {
      let remaining = blockMatch[0];
      let scanPosition = 0;
      const limit = remaining.length;
      while (scanPosition < limit) {
        const pair = remaining.match(TITLE_PAGE_PAIR_RE);
        if (!pair) break;
        const firstNonSpace = pair[0].search(/\S/);
        titlePageSources.push(sourcePointAt(scanPosition + (firstNonSpace >= 0 ? firstNonSpace : 0)));
        remaining = remaining.substring(pair[0].length);
        scanPosition += pair[0].length;
      }
      scriptStartOffset = scanPosition;
    }
  }
  if (titlePageSources.length !== titlePageTokens.length) return null;

  const blocks = splitScriptBlocks(stripped.slice(scriptStartOffset), scriptStartOffset);
  const sceneRule = new RegExp(rules.scene_heading.source, rules.scene_heading.flags);
  const tokenSources: Array<SourcePoint | null> = new Array(scriptTokens.length).fill(null);
  let tokenIndex = 0;

  for (const block of blocks) {
    if (tokenIndex >= scriptTokens.length) return null;
    if (scriptTokens[tokenIndex].type === "dual_dialogue_begin") {
      tokenIndex += 1;
      if (tokenIndex >= scriptTokens.length) return null;
    }

    if (scriptTokens[tokenIndex].type === "dialogue_begin") {
      tokenIndex += 1;
      const mapped = mapDialogueBlockSources(block.text, block.strippedStart, sourcePointAt);
      if (scriptTokens[tokenIndex]?.type !== "character") return null;
      tokenSources[tokenIndex] = mapped.character;
      tokenIndex += 1;

      let bodyIndex = 0;
      while (tokenIndex < scriptTokens.length && scriptTokens[tokenIndex].type !== "dialogue_end") {
        const expected = mapped.body[bodyIndex];
        if (!expected || expected.type !== scriptTokens[tokenIndex].type) return null;
        tokenSources[tokenIndex] = expected.source;
        tokenIndex += 1;
        bodyIndex += 1;
      }
      if (bodyIndex !== mapped.body.length || scriptTokens[tokenIndex]?.type !== "dialogue_end") {
        return null;
      }
      tokenIndex += 1;
      if (scriptTokens[tokenIndex]?.type === "dual_dialogue_end") {
        tokenIndex += 1;
      }
      continue;
    }

    const token = scriptTokens[tokenIndex];
    if (token.type === "scene_heading") {
      const match = sceneRule.exec(block.text);
      const captured = match?.[1] || match?.[2];
      const offset = captured ? Math.max(0, block.text.indexOf(captured)) : Math.max(0, block.text.search(/\S/));
      tokenSources[tokenIndex] = sourcePointAt(block.strippedStart + offset);
    } else if (token.type !== "spaces") {
      const leading = block.text.search(/\S/);
      tokenSources[tokenIndex] = sourcePointAt(block.strippedStart + (leading >= 0 ? leading : 0));
    }
    tokenIndex += 1;
  }

  if (tokenIndex !== scriptTokens.length) return null;
  return { titlePage: titlePageSources, tokens: tokenSources };
}

interface FountainSourceBlock {
  text: string;
  source: SourcePoint;
}

function fountainSourceBlocks(content: string): FountainSourceBlock[] {
  const normalized = content
    // The library's stripper decides which comments are closed; blank those in
    // place so offsets survive, and keep unclosed ones as literal text.
    .replace(rules.boneyard, (match) => Lexer.boneyardStripper(match) === match ? match : match.replace(/[^\r\n]/g, " "))
    .replace(/\r\n|\r/g, "\n");
  // The blank-line rule matches zero characters at the start of an empty
  // string, which would leave exec() stuck at index 0 below.
  if (normalized.length === 0) return [];
  const blankLineFlags = rules.blank_lines.flags.includes("g")
    ? rules.blank_lines.flags
    : `${rules.blank_lines.flags}g`;
  const blankLinesRule = new RegExp(rules.blank_lines.source, blankLineFlags);
  const blocks: FountainSourceBlock[] = [];
  let startOffset = 0;
  let scannedOffset = 0;
  let sourceLine = 1;
  let sourceLineStart = 0;
  let separator: RegExpExecArray | null;

  const sourceAt = (offset: number): SourcePoint => {
    for (let index = scannedOffset; index < offset; index += 1) {
      if (normalized[index] === "\n") {
        sourceLine += 1;
        sourceLineStart = index + 1;
      }
    }
    scannedOffset = offset;
    return { line: sourceLine, column: offset - sourceLineStart + 1 };
  };

  while ((separator = blankLinesRule.exec(normalized)) !== null) {
    if (separator.index > startOffset) {
      blocks.push({
        text: normalized.slice(startOffset, separator.index),
        source: sourceAt(startOffset),
      });
    }
    startOffset = separator.index + separator[0].length;
  }
  if (startOffset < normalized.length) {
    blocks.push({ text: normalized.slice(startOffset), source: sourceAt(startOffset) });
  }
  return blocks;
}

function firstCandidateIndexAtOrAfter(indices: number[], minimum: number): number | null {
  let left = 0;
  let right = indices.length - 1;
  let match: number | null = null;
  while (left <= right) {
    const middle = (left + right) >> 1;
    if (indices[middle] >= minimum) {
      match = indices[middle];
      right = middle - 1;
    } else {
      left = middle + 1;
    }
  }
  return match;
}

function findFountainSceneSourceCandidates(
  content: string,
  parsedTokens: Token[],
): Map<number, SourcePoint> {
  const candidates: Array<{ text: string; source: SourcePoint }> = [];
  const sceneRule = new RegExp(rules.scene_heading.source, rules.scene_heading.flags);
  const sceneNumberRule = new RegExp(rules.scene_number.source, rules.scene_number.flags);

  for (const block of fountainSourceBlocks(content)) {
    const match = sceneRule.exec(block.text);
    if (!match) continue;
    const captured = match[1] || match[2];
    if (!captured) continue;
    const normalized = captured.trim().replace(sceneNumberRule, "");
    // The heading may follow whitespace-only lines inside its block.
    const withinBlock = sourcePointAtOffset(block.text, Math.max(0, block.text.indexOf(captured)));
    candidates.push({
      text: normalized,
      source: withinBlock.line === 1
        ? { line: block.source.line, column: block.source.column + withinBlock.column - 1 }
        : { line: block.source.line + withinBlock.line - 1, column: withinBlock.column },
    });
  }

  const parsedScenes = parsedTokens
    .filter((token) => !token.is_title && token.type === "scene_heading" && token.text)
    .map((token) => token.text as string);
  const aligned = new Map<number, SourcePoint>();
  const candidateIndicesByText = new Map<string, number[]>();
  for (let index = 0; index < candidates.length; index += 1) {
    const indices = candidateIndicesByText.get(candidates[index].text) ?? [];
    indices.push(index);
    candidateIndicesByText.set(candidates[index].text, indices);
  }
  let minimumCandidateIndex = 0;
  for (let sceneIndex = 0; sceneIndex < parsedScenes.length; sceneIndex += 1) {
    const text = parsedScenes[sceneIndex];
    const candidateIndex = firstCandidateIndexAtOrAfter(
      candidateIndicesByText.get(text) ?? [],
      minimumCandidateIndex,
    );
    if (candidateIndex === null) continue;
    const candidate = candidates[candidateIndex];
    aligned.set(sceneIndex, candidate.source);
    minimumCandidateIndex = candidateIndex + 1;
  }
  return aligned;
}

/**
 * Extensions such as (V.O.), (CONT'D) or (INTO PHONE) trail the cue. Strip
 * them by index: an unanchored regex rescans every group from each start.
 */
export function normalizeCharacterName(raw: string): string {
  let end = endBeforeWhitespace(raw, raw.length);
  while (raw[end - 1] === ")") {
    const open = raw.indexOf("(", raw.lastIndexOf(")", end - 2) + 1);
    if (open < 0 || open >= end - 1) break;
    end = endBeforeWhitespace(raw, open);
  }
  return raw.slice(0, end).trim().toUpperCase();
}

function endBeforeWhitespace(text: string, end: number): number {
  while (end > 0 && /\s/.test(text[end - 1])) end -= 1;
  return end;
}

export interface FountainInlineSegment {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

type InlineStyle = Pick<FountainInlineSegment, "bold" | "italic" | "underline">;

const PLAIN_INLINE_STYLE: InlineStyle = { bold: false, italic: false, underline: false };

/** The characters a backslash escapes; mirrors `rules.escape` in fountain-js. */
export const FOUNTAIN_ESCAPABLE_CHARACTERS = new Set("@#!*_$~`+=.><\\/");

/**
 * Split inline emphasis into styled segments. Markers are ***, **, * and _.
 * A marker opens only when followed by a non-space, closes only when preceded
 * by one, and never spans a line break; _ must also sit at a word boundary so
 * identifiers like snake_case stay literal. Unmatched markers are text.
 * Both the reader and the search index use this, so they cannot disagree.
 */
export function splitFountainInline(text: string): FountainInlineSegment[] {
  return splitInline(text, PLAIN_INLINE_STYLE, { remaining: lineLookaheadBudget(text, 0) });
}

/** Bound repeated lookahead per line; exhausted markers stay literal. */
function lineLookaheadBudget(text: string, lineStart: number): number {
  const newline = text.indexOf("\n", lineStart);
  return ((newline === -1 ? text.length : newline) - lineStart) * 4 + 1024;
}

export function fountainPlainText(text: string): string {
  return splitFountainInline(text).map((segment) => segment.text).join("");
}

function splitInline(text: string, style: InlineStyle, budget: { remaining: number }): FountainInlineSegment[] {
  const segments: FountainInlineSegment[] = [];
  let literal = "";
  const flush = () => {
    if (literal) segments.push({ text: literal, ...style });
    literal = "";
  };

  let index = 0;
  while (index < text.length) {
    if (isEscapeAt(text, index)) {
      literal += text[index + 1];
      index += 2;
      continue;
    }
    const marker = openingMarkerAt(text, index);
    const closeIndex = marker ? findClosingMarker(text, index + marker.length, marker, budget) : -1;
    if (marker && closeIndex !== -1) {
      flush();
      const inner = text.slice(index + marker.length, closeIndex);
      segments.push(...splitInline(inner, styleWithMarker(style, marker), budget));
      index = closeIndex + marker.length;
      continue;
    }
    literal += text[index];
    // A difficult line must not suppress valid emphasis on following lines.
    if (text[index] === "\n") budget.remaining = lineLookaheadBudget(text, index + 1);
    index += 1;
  }
  flush();
  return segments;
}

function isEscapeAt(text: string, index: number): boolean {
  return text[index] === "\\" && FOUNTAIN_ESCAPABLE_CHARACTERS.has(text[index + 1] ?? "");
}

function markerRunAt(text: string, index: number): string | null {
  if (text[index] === "_") return "_";
  if (text[index] !== "*") return null;
  let length = 1;
  while (length < 3 && text[index + length] === "*") length += 1;
  return "*".repeat(length);
}

function isWordCharacter(char: string | undefined): boolean {
  return char !== undefined && /\w/.test(char);
}

function openingMarkerAt(text: string, index: number): string | null {
  const marker = markerRunAt(text, index);
  if (!marker) return null;
  const next = text[index + marker.length];
  if (next === undefined || /\s/.test(next)) return null;
  if (marker === "_" && isWordCharacter(text[index - 1])) return null;
  return marker;
}

function findClosingMarker(text: string, from: number, marker: string, budget: { remaining: number }): number {
  let index = from;
  while (index < text.length) {
    if (--budget.remaining < 0) return -1;
    if (text[index] === "\n") return -1;
    if (isEscapeAt(text, index)) {
      index += 2;
      continue;
    }
    const run = markerRunAt(text, index);
    if (!run) {
      index += 1;
      continue;
    }
    const closes =
      run === marker
      && index > from
      && !/\s/.test(text[index - 1])
      && (marker !== "_" || !isWordCharacter(text[index + 1]));
    if (closes) return index;
    index += run.length;
  }
  return -1;
}

function styleWithMarker(style: InlineStyle, marker: string): InlineStyle {
  switch (marker) {
    case "***": return { ...style, bold: true, italic: true };
    case "**": return { ...style, bold: true };
    case "*": return { ...style, italic: true };
    default: return { ...style, underline: true };
  }
}

function countTokenWords(text?: string): number {
  if (!text) return 0;
  return countWords(text);
}

function shouldCountForScreenplayStats(tokenType: string): boolean {
  return !NON_SCREENPLAY_STATS_TOKEN_TYPES.has(tokenType);
}

function normalizeScenePrefix(prefix: string): ParsedSceneHeading["intExt"] {
  const normalized = prefix.replace(/\./g, "").toUpperCase();
  if (normalized === "I/E" || normalized === "INT/EXT") return "INT/EXT";
  if (normalized === "INT") return "INT";
  if (normalized === "EXT") return "EXT";
  return null;
}

/**
 * Whether a Markdown heading reads as a scene heading. Fountain files never
 * use this: their scenes come from the parser, which also drops the forced
 * leading dot, so only the INT/EXT/EST forms are recognized here.
 */
export function isMarkdownSceneHeadingText(text: string): boolean {
  return SCENE_HEADING_TEXT_RE.test(text.trim());
}

function splitSceneLocationAndTime(raw: string): Pick<ParsedSceneHeading, "location" | "timeOfDay"> {
  const trimmed = raw.trim();
  const dashIndex = trimmed.lastIndexOf(" - ");
  if (dashIndex === -1) {
    return { location: trimmed, timeOfDay: null };
  }

  return {
    location: trimmed.slice(0, dashIndex).trim(),
    timeOfDay: trimmed.slice(dashIndex + 3).trim().toUpperCase() || null,
  };
}

/** Parse a scene heading token's text; forced-heading dots are already gone. */
export function parseSceneHeading(text: string): ParsedSceneHeading {
  const trimmed = text.trim();
  const establishingMatch = ESTABLISHING_PREFIX_RE.exec(trimmed);
  if (establishingMatch) {
    const { location, timeOfDay } = splitSceneLocationAndTime(establishingMatch[1]);
    return {
      intExt: null,
      location,
      timeOfDay,
    };
  }

  const sceneMatch = SCENE_HEADING_PREFIX_RE.exec(trimmed);
  if (!sceneMatch) {
    const { location, timeOfDay } = splitSceneLocationAndTime(trimmed);
    return {
      intExt: null,
      location,
      timeOfDay,
    };
  }

  const intExt = normalizeScenePrefix(sceneMatch[1]);
  const { location, timeOfDay } = splitSceneLocationAndTime(sceneMatch[2]);

  return {
    intExt,
    location,
    timeOfDay,
  };
}

function roundToTenths(value: number): number {
  return Math.round(value * 10) / 10;
}

function toPageCount(wordCount: number): number {
  if (wordCount <= 0) return 0;
  return Math.max(1, Math.round(wordCount / WORDS_PER_SCREENPLAY_PAGE));
}

interface CharacterAccumulator {
  dialogueCount: number;
  dialogueWordCount: number;
  sceneIds: Set<string>;
  firstSceneId: string | null;
  lastSceneId: string | null;
}

interface SceneAccumulator {
  sceneId: string;
  heading: string;
  parsed: ParsedSceneHeading;
  wordCount: number;
  characterNames: Set<string>;
}

function finalizeScene(scene: SceneAccumulator | null): ScriptSceneStats | null {
  if (!scene) return null;
  return {
    sceneId: scene.sceneId,
    heading: scene.heading,
    parsed: scene.parsed,
    wordCount: scene.wordCount,
    pageEstimate: roundToTenths(scene.wordCount / WORDS_PER_SCREENPLAY_PAGE),
    characterNames: Array.from(scene.characterNames).sort(),
  };
}

function getOrCreateCharacter(
  map: Map<string, CharacterAccumulator>,
  name: string,
): CharacterAccumulator {
  const existing = map.get(name);
  if (existing) return existing;

  const created: CharacterAccumulator = {
    dialogueCount: 0,
    dialogueWordCount: 0,
    sceneIds: new Set<string>(),
    firstSceneId: null,
    lastSceneId: null,
  };
  map.set(name, created);
  return created;
}

export function computeScriptStats(parsed: ParsedFountain): ScriptStats {
  const characterMap = new Map<string, CharacterAccumulator>();
  const scenes: ScriptSceneStats[] = [];
  const locationKeys = new Set<string>();
  let currentScene: SceneAccumulator | null = null;
  let currentSpeaker: string | null = null;
  let currentSceneId: string | null = null;
  let sceneIdx = 0;
  let dialogueWords = 0;
  let actionWords = 0;
  let totalWords = 0;

  for (const token of parsed.tokens) {
    const tokenWordCount =
      shouldCountForScreenplayStats(token.type)
        ? countTokenWords(token.text)
        : 0;

    if (token.type === "scene_heading" && token.text) {
      const finalized = finalizeScene(currentScene);
      if (finalized) {
        scenes.push(finalized);
        if (finalized.parsed.location) {
          locationKeys.add(finalized.parsed.location.toUpperCase());
        }
      }

      const scene = parsed.scenes[sceneIdx];
      sceneIdx += 1;
      currentSceneId = scene?.id ?? null;
      currentSpeaker = null;
      currentScene = currentSceneId
        ? {
            sceneId: currentSceneId,
            heading: token.text,
            parsed: parseSceneHeading(token.text),
            wordCount: 0,
            characterNames: new Set<string>(),
          }
        : null;

      totalWords += tokenWordCount;
      continue;
    }

    if (tokenWordCount > 0) {
      totalWords += tokenWordCount;
      if (currentScene) {
        currentScene.wordCount += tokenWordCount;
      }
    }

    if (token.type === "character" && token.text) {
      const name = normalizeCharacterName(token.text);
      currentSpeaker = name || null;
      if (!name) {
        continue;
      }

      const character = getOrCreateCharacter(characterMap, name);
      character.dialogueCount += 1;

      if (currentSceneId) {
        character.sceneIds.add(currentSceneId);
        character.firstSceneId ??= currentSceneId;
        character.lastSceneId = currentSceneId;
        currentScene?.characterNames.add(name);
      }
      continue;
    }

    if ((token.type === "dialogue" || token.type === "parenthetical") && tokenWordCount > 0) {
      dialogueWords += tokenWordCount;
      if (currentSpeaker) {
        const character = getOrCreateCharacter(characterMap, currentSpeaker);
        character.dialogueWordCount += tokenWordCount;
      }
      continue;
    }

    if (token.type === "action" && tokenWordCount > 0) {
      actionWords += tokenWordCount;
    }
  }

  const finalized = finalizeScene(currentScene);
  if (finalized) {
    scenes.push(finalized);
    if (finalized.parsed.location) {
      locationKeys.add(finalized.parsed.location.toUpperCase());
    }
  }

  const characters: ScriptCharacterStats[] = Array.from(characterMap.entries())
    .map(([name, info]) => ({
      name,
      dialogueCount: info.dialogueCount,
      dialogueWordCount: info.dialogueWordCount,
      speakingTimeMinutes: roundToTenths(info.dialogueWordCount / SPOKEN_WORDS_PER_MINUTE),
      sceneCount: info.sceneIds.size,
      firstSceneId: info.firstSceneId,
      lastSceneId: info.lastSceneId,
    }))
    .sort((a, b) =>
      b.dialogueWordCount - a.dialogueWordCount ||
      b.dialogueCount - a.dialogueCount ||
      a.name.localeCompare(b.name),
    );

  const totalPages = toPageCount(totalWords);
  const totalContentWords = dialogueWords + actionWords;

  return {
    totalPages,
    estimatedRuntimeMinutes: totalPages,
    speakingCharacterCount: characters.filter((character) => character.dialogueWordCount > 0).length,
    uniqueLocationCount: locationKeys.size,
    dialoguePercentage: totalContentWords > 0
      ? Math.round((dialogueWords / totalContentWords) * 100)
      : 0,
    scenes,
    characters,
  };
}

export function fountainToSearchableText(parsed: ParsedFountain): string {
  const result: string[] = [];

  const append = (text: string) => {
    let blockStarted = false;
    let pendingSpace = false;
    for (let index = 0; index < text.length && result.length < MAX_WORKSPACE_BODY_CHARS; index += 1) {
      if (isWhitespaceCodeUnit(text.charCodeAt(index))) {
        pendingSpace = blockStarted;
        continue;
      }
      if (!blockStarted && result.length) result.push("\n");
      if (pendingSpace && result.length < MAX_WORKSPACE_BODY_CHARS) result.push(" ");
      pendingSpace = false;
      if (result.length < MAX_WORKSPACE_BODY_CHARS) result.push(text[index]);
      blockStarted = true;
    }
  };

  for (const entry of orderedFountainTitlePage(parsed.titlePage)) {
    append(fountainPlainText(entry.value));
    if (result.length >= MAX_WORKSPACE_BODY_CHARS) return result.join("");
  }

  for (const token of parsed.tokens) {
    if (token.text && token.type !== "spaces" && token.type !== "page_break") {
      append(fountainPlainText(token.text));
      if (result.length >= MAX_WORKSPACE_BODY_CHARS) break;
    }
  }

  return result.join("");
}

/** The displayed title-page order, keeping only the first primary-key entry. */
export function orderedFountainTitlePage(entries: FountainTitlePageEntry[]): FountainTitlePageEntry[] {
  const primaryKeys = ["title", "credit", "author", "draft date"];
  return [
    ...primaryKeys.flatMap(key => entries.find(entry => entry.key.toLowerCase() === key) ?? []),
    ...entries.filter(entry => !primaryKeys.includes(entry.key.toLowerCase())),
  ];
}
