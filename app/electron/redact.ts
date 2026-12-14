const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\b(?:sk-|sk_live_|sk_test_|gh[pousr]_|github_pat_|AIza|xox[baprs]-|ya29\.)[A-Za-z0-9_\-+=/.]{8,}\b/g,
  /\bBearer\s+[A-Za-z0-9\-._~+/]+=*/gi,
  /\b([A-Za-z0-9_]*(?:api_key|apikey|token|secret|password|passwd|private_key|auth)[A-Za-z0-9_]*)\s*(?::|=|->)\s*([^\s,;'"`]{4,})/gi
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (match, keyName?: string) => {
      if (typeof keyName === 'string' && keyName.length > 0 && /[:=]|->/.test(match)) {
        const sep = match.includes('->') ? '->' : match.includes('=') ? '=' : ':';
        return `${keyName}${sep}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  return out;
}
