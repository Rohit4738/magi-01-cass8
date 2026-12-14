import type { ContextSlice, ContextSliceOptions, ContextSnippet, ContextSource } from "./types.ts";

const DEFAULT_CHARS = 16_000;
const DEFAULT_TOKENS = 4_000;
const DEFAULT_CHARS_PER_TOKEN = 4;
const MAX_SOURCE_CHARS = 1_000_000;
const MAX_SNIPPET_CHARS = 2_000;

interface Candidate extends ContextSnippet { priority: number }

function splitLongText(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text.trim()].filter(Boolean);
  const parts: string[] = [];
  let current = "";
  for (const paragraph of text.split(/\n\s*\n/)) {
    const next = current ? `${current}\n\n${paragraph}` : paragraph;
    if (next.length <= maxChars) current = next;
    else {
      if (current.trim()) parts.push(current.trim());
      if (paragraph.length <= maxChars) current = paragraph;
      else {
        for (let offset = 0; offset < paragraph.length; offset += maxChars) parts.push(paragraph.slice(offset, offset + maxChars).trim());
        current = "";
      }
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function extractMarkdownSections(source: ContextSource): Array<{ heading: string; text: string }> {
  const matches = [...source.text.matchAll(/^#{1,6}\s+(.+)$/gm)];
  if (!matches.length) {
    return splitLongText(source.text, MAX_SNIPPET_CHARS).map((text, index) => ({ heading: `${source.kind} excerpt ${index + 1}`, text }));
  }
  const sections: Array<{ heading: string; text: string }> = [];
  const preamble = source.text.slice(0, matches[0]!.index).trim();
  if (preamble) sections.push(...splitLongText(preamble, MAX_SNIPPET_CHARS).map((text, index) => ({ heading: `Introduction ${index + 1}`, text })));
  for (let index = 0; index < matches.length; index++) {
    const match = matches[index]!;
    const start = match.index!;
    const end = index + 1 < matches.length ? matches[index + 1]!.index! : source.text.length;
    const section = source.text.slice(start, end).trim();
    const heading = match[1]!.trim();
    const pieces = splitLongText(section, MAX_SNIPPET_CHARS);
    pieces.forEach((text, part) => sections.push({ heading: pieces.length > 1 ? `${heading} (${part + 1})` : heading, text }));
  }
  return sections;
}

function extractTaskJson(source: ContextSource): Array<{ heading: string; text: string }> | undefined {
  try {
    const value: unknown = JSON.parse(source.text);
    if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
    const fields = Object.entries(value as Record<string, unknown>);
    return fields.flatMap(([key, field]) => splitLongText(JSON.stringify(field, null, 2), MAX_SNIPPET_CHARS).map((text, index) => ({ heading: `${key}${index ? ` (${index + 1})` : ""}`, text })));
  } catch { return undefined; }
}

function terms(query: string): string[] {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) ?? [])];
}

function scoreSnippet(source: ContextSource, heading: string, text: string, queryTerms: string[], taskId?: string): number {
  const haystack = `${source.path}\n${heading}\n${text}`.toLowerCase();
  let score = source.kind === "task" ? 5 : source.kind === "architecture" ? 3 : 2;
  if (taskId && `${source.path} ${heading}`.toLowerCase().includes(taskId.toLowerCase())) score += 8;
  for (const term of queryTerms) {
    if (haystack.includes(term)) score += Math.min(5, haystack.split(term).length - 1);
  }
  return score;
}

/** Selects ranked sections only; it never concatenates source documents wholesale. */
export function buildSelectiveContextSlice(sources: ContextSource[], options: ContextSliceOptions = {}): ContextSlice {
  const charsPerToken = options.charsPerToken ?? DEFAULT_CHARS_PER_TOKEN;
  const maxTokens = options.maxTokens ?? DEFAULT_TOKENS;
  const maxChars = Math.min(options.maxChars ?? DEFAULT_CHARS, Math.floor(maxTokens * charsPerToken));
  const maxSnippets = options.maxSnippets ?? 24;
  if (!Number.isFinite(charsPerToken) || charsPerToken < 1 || !Number.isInteger(maxTokens) || maxTokens < 1 || !Number.isInteger(maxChars) || maxChars < 1 || !Number.isInteger(maxSnippets) || maxSnippets < 1) {
    throw new Error("Context budgets must be positive finite values.");
  }
  if (!(options.query?.trim()) && !(options.taskId?.trim())) throw new Error("Provide a query or taskId to select relevant context.");
  const queryTerms = terms(`${options.query ?? ""} ${options.taskId ?? ""}`);
  const candidates: Candidate[] = [];
  for (const source of sources) {
    if (!source.path || source.text.length > MAX_SOURCE_CHARS) continue;
    const chunks = source.kind === "task" ? extractTaskJson(source) ?? extractMarkdownSections(source) : extractMarkdownSections(source);
    for (const chunk of chunks) {
      candidates.push({ path: source.path, kind: source.kind, heading: chunk.heading, text: chunk.text, score: scoreSnippet(source, chunk.heading, chunk.text, queryTerms, options.taskId), priority: 0 });
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.path.localeCompare(b.path) || a.heading.localeCompare(b.heading));

  const selected: ContextSnippet[] = [];
  const blocks: string[] = [];
  let usedChars = 0;
  const seen = new Set<string>();
  const sourceCounts = new Map<string, number>();
  for (const candidate of candidates) {
    if (selected.length >= maxSnippets) break;
    const sourceCount = sourceCounts.get(candidate.path) ?? 0;
    if (sourceCount >= 3) continue;
    const kindBase = candidate.kind === "task" ? 5 : candidate.kind === "architecture" ? 3 : 2;
    if (queryTerms.length && candidate.score <= kindBase) continue;
    const identity = `${candidate.path}\0${candidate.heading}`;
    if (seen.has(identity)) continue;
    const header = `## ${candidate.heading} — ${candidate.path}\n`;
    const separator = blocks.length ? "\n\n" : "";
    const remaining = maxChars - usedChars - separator.length - header.length;
    if (remaining <= 0) break;
    const excerpt = candidate.text.length > remaining ? `${candidate.text.slice(0, Math.max(0, remaining - 1)).trimEnd()}…` : candidate.text;
    if (!excerpt) continue;
    const block = `${separator}${header}${excerpt}`;
    if (Math.ceil((usedChars + block.length) / charsPerToken) > maxTokens) continue;
    blocks.push(block);
    usedChars += block.length;
    seen.add(identity);
    sourceCounts.set(candidate.path, sourceCount + 1);
    selected.push({ path: candidate.path, kind: candidate.kind, heading: candidate.heading, text: excerpt, score: candidate.score });
  }
  const text = blocks.join("");
  return { snippets: selected, text, chars: text.length, estimatedTokens: Math.ceil(text.length / charsPerToken), limits: { maxChars, maxTokens } };
}
