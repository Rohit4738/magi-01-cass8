const SECRET_KEY = /(api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|passwd|secret|authorization|cookie|private[-_]?key)/i;
const REDACTED = "[REDACTED]";

export function redactText(input: string): string {
  return input
    .replace(/((?:api[-_]?key|access[-_]?token|refresh[-_]?token|password|passwd|secret|authorization|cookie|private[-_]?key)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi,
      (match, prefix: string, quotedOrBare: string) => /authorization/i.test(prefix) && /^Bearer$/i.test(quotedOrBare)
        ? `${prefix}${quotedOrBare}` : `${prefix}${REDACTED}`)
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, `Bearer ${REDACTED}`)
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, REDACTED);
}

export function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === "object") {
    const safe: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) safe[key] = SECRET_KEY.test(key) ? REDACTED : redactValue(entry);
    return safe;
  }
  return value;
}
