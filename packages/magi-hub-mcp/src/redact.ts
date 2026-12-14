const SECRET_KEY = /(api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|passwd|secret|authorization|cookie|private[-_]?key)/i;
const MASK = "[REDACTED]";

export function redactText(value: string): string {
  return value
    .replace(/((?:api[-_]?key|access[-_]?token|refresh[-_]?token|token|password|passwd|secret|authorization|cookie|private[-_]?key)\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, (_match, prefix: string, valuePart: string) =>
      /authorization/i.test(prefix) && /^Bearer$/i.test(valuePart) ? `${prefix}${valuePart}` : `${prefix}${MASK}`)
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, `Bearer ${MASK}`)
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, MASK);
}

export function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) result[key] = SECRET_KEY.test(key) ? MASK : redactValue(entry);
    return result;
  }
  return value;
}
