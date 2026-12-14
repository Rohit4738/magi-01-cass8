import { timingSafeEqual } from "node:crypto";
import { isAbsolute, resolve, sep } from "node:path";

export const AGENTS = ["BALTHASAR", "CASPER", "MELCHIOR"] as const;
export type Agent = typeof AGENTS[number];
export class HubValidationError extends Error { override name = "HubValidationError"; }

export function parseAgent(value: string): Agent | undefined {
  return AGENTS.find((agent) => agent === value.toUpperCase());
}

export function authenticateBearer(header: string | undefined, tokens: Record<Agent, string>): Agent | undefined {
  if (!header || !/^Bearer\s+\S+$/i.test(header)) return undefined;
  const token = header.replace(/^Bearer\s+/i, "");
  const candidate = Buffer.from(token, "utf8");
  let matched: Agent | undefined;
  for (const agent of AGENTS) {
    const expected = Buffer.from(tokens[agent], "utf8");
    const sameLength = candidate.length === expected.length;
    const comparable = sameLength ? candidate : Buffer.alloc(expected.length);
    const equal = timingSafeEqual(comparable, expected) && sameLength;
    if (equal) matched = agent;
  }
  return matched;
}

export function assertAgentScope(input: Record<string, unknown>, caller: Agent): void {
  for (const field of ["agent", "sender", "as"]) {
    const requested = input[field];
    if (requested !== undefined && (typeof requested !== "string" || parseAgent(requested) !== caller)) {
      throw new HubValidationError("Cross-agent identity override is not permitted.");
    }
  }
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function safeRelativePath(root: string, relativePath: string): string {
  relativePath = relativePath.normalize("NFKC");
  if (!relativePath || /[\u0000-\u001F\u007F]/.test(relativePath) || isAbsolute(relativePath) || /^[a-z]:/i.test(relativePath)) {
    throw new HubValidationError("Path must be a non-empty relative path.");
  }
  const parts = relativePath.replaceAll("\\", "/").split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.endsWith(".") || part.endsWith(" ") || WINDOWS_RESERVED.test(part) || part.includes(":"))) {
    throw new HubValidationError("Path contains an unsafe component.");
  }
  const base = resolve(root);
  const target = resolve(base, ...parts);
  if (target !== base && !target.toLowerCase().startsWith(`${base}${sep}`.toLowerCase())) {
    throw new HubValidationError("Path escapes the allowed root.");
  }
  return target;
}

export function assertTaskId(taskId: unknown): asserts taskId is string {
  if (typeof taskId !== "string" || !/^TASK-[A-Z0-9][A-Z0-9-]{0,39}$/i.test(taskId)) {
    throw new HubValidationError("A valid taskId is required.");
  }
}
