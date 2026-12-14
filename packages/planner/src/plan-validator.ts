import { MAGI_AGENTS, type MAgIAgent, type PlanDocument, type PlanIssue, type PlanValidationResult, type PlannedTask } from "./types.ts";

const TASK_ID = /^TASK-[A-Z0-9][A-Z0-9-]{0,39}$/;
const MAX_TASKS = 200;
const MAX_FILES_PER_TASK = 100;
const MAX_FILE_COMPARISONS = 100_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function normalizeFilePattern(input: string): string | undefined {
  const value = input.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  if (!value || value.length > 300 || value.startsWith("/") || /^[A-Za-z]:/.test(value) || value.includes("\0")) return undefined;
  const parts = value.split("/");
  if (parts.some((part) => part === ".." || part === "." || !part)) return undefined;
  return value.toLowerCase();
}

type GlobToken = { kind: "literal"; value: string } | { kind: "one" } | { kind: "star"; slash: boolean } | { kind: "dirStart" } | { kind: "dirBody" };

function tokenizeGlob(pattern: string): GlobToken[] {
  const tokens: GlobToken[] = [];
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index]!;
    if (char === "*") {
      const double = pattern[index + 1] === "*";
      if (double && pattern[index + 2] === "/") {
        tokens.push({ kind: "dirStart" }, { kind: "dirBody" });
        index += 2;
      } else {
        if (double) index++;
        tokens.push({ kind: "star", slash: double });
      }
    } else if (char === "?") tokens.push({ kind: "one" });
    else tokens.push({ kind: "literal", value: char });
  }
  return tokens;
}

function epsilonClosure(tokens: GlobToken[], states: Set<number>): Set<number> {
  const closure = new Set(states);
  const queue = [...states];
  while (queue.length) {
    const state = queue.pop()!;
    const token = tokens[state];
    const destination = token?.kind === "dirStart" ? state + 2 : token?.kind === "star" ? state + 1 : -1;
    if (destination >= 0 && !closure.has(destination)) {
      closure.add(destination);
      queue.push(destination);
    }
  }
  return closure;
}

function nextStates(tokens: GlobToken[], states: Set<number>, char: string): Set<number> {
  const next = new Set<number>();
  for (const state of states) {
    const token = tokens[state];
    if (!token) continue;
    if (token.kind === "literal" && token.value === char) next.add(state + 1);
    else if (token.kind === "one" && char !== "/") next.add(state + 1);
    else if (token.kind === "star" && (token.slash || char !== "/")) next.add(state);
    else if (token.kind === "dirStart" && char !== "/") next.add(state + 1);
    else if (token.kind === "dirBody") next.add(char === "/" ? state - 1 : state);
  }
  return epsilonClosure(tokens, next);
}

/** Exact intersection check for the supported *, **, and ? glob operators. */
export function filePatternsOverlap(leftPattern: string, rightPattern: string): boolean {
  const left = tokenizeGlob(leftPattern);
  const right = tokenizeGlob(rightPattern);
  const alphabet = new Set(["/", "x"]);
  for (const token of [...left, ...right]) if (token.kind === "literal") alphabet.add(token.value);
  const initialLeft = epsilonClosure(left, new Set([0]));
  const initialRight = epsilonClosure(right, new Set([0]));
  const queue: Array<[Set<number>, Set<number>]> = [[initialLeft, initialRight]];
  const visited = new Set<string>();

  while (queue.length) {
    const [leftStates, rightStates] = queue.pop()!;
    if (leftStates.has(left.length) && rightStates.has(right.length)) return true;
    const key = `${[...leftStates].sort((a, b) => a - b).join(",")}|${[...rightStates].sort((a, b) => a - b).join(",")}`;
    if (visited.has(key)) continue;
    visited.add(key);
    for (const char of alphabet) {
      const nextLeft = nextStates(left, leftStates, char);
      const nextRight = nextStates(right, rightStates, char);
      if (nextLeft.size && nextRight.size) queue.push([nextLeft, nextRight]);
    }
  }
  return false;
}

function detectCycles(tasks: PlannedTask[], issues: PlanIssue[]): void {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const reported = new Set<string>();
  const visit = (id: string): void => {
    const current = state.get(id) ?? 0;
    if (current === 2) return;
    if (current === 1) {
      const start = stack.indexOf(id);
      const cycle = [...stack.slice(start), id];
      const signature = [...new Set(cycle)].sort().join("|");
      if (!reported.has(signature)) {
        reported.add(signature);
        issues.push({ code: "DEPENDENCY_CYCLE", message: `Dependency cycle detected: ${cycle.join(" -> ")}`, taskIds: cycle });
      }
      return;
    }
    state.set(id, 1);
    stack.push(id);
    for (const dep of byId.get(id)?.dependencies ?? []) if (byId.has(dep)) visit(dep);
    stack.pop();
    state.set(id, 2);
  };
  for (const task of tasks) visit(task.id);
}

function detectFileOverlaps(tasks: PlannedTask[], issues: PlanIssue[]): void {
  let comparisons = 0;
  for (let first = 0; first < tasks.length; first++) {
    for (let second = first + 1; second < tasks.length; second++) {
      const a = tasks[first]!;
      const b = tasks[second]!;
      if (a.assignedAgent !== b.assignedAgent) comparisons += a.requiredFiles.length * b.requiredFiles.length;
    }
  }
  if (comparisons > MAX_FILE_COMPARISONS) {
    issues.push({ code: "INVALID_PLAN", message: `Plan exceeds the safe file-scope comparison limit (${MAX_FILE_COMPARISONS}).` });
    return;
  }
  for (let first = 0; first < tasks.length; first++) {
    for (let second = first + 1; second < tasks.length; second++) {
      const a = tasks[first]!;
      const b = tasks[second]!;
      if (a.assignedAgent === b.assignedAgent) continue;
      for (const pathA of a.requiredFiles) {
        const normA = normalizeFilePattern(pathA);
        if (!normA) continue;
        for (const pathB of b.requiredFiles) {
          const normB = normalizeFilePattern(pathB);
          if (normB && filePatternsOverlap(normA, normB)) {
            issues.push({
              code: "OVERLAPPING_FILES",
              message: `Tasks ${a.id} (${a.assignedAgent}) and ${b.id} (${b.assignedAgent}) have overlapping file scopes.`,
              taskIds: [a.id, b.id], paths: [pathA, pathB],
            });
            if (issues.filter((issue) => issue.code === "OVERLAPPING_FILES").length >= 500) return;
          }
        }
      }
    }
  }
}

export function validatePlan(value: unknown): PlanValidationResult {
  const issues: PlanIssue[] = [];
  if (!isRecord(value) || typeof value.improvedPrompt !== "string" || !value.improvedPrompt.trim() || !Array.isArray(value.tasks)) {
    return { valid: false, issues: [{ code: "INVALID_PLAN", message: "Plan must include a non-empty improvedPrompt and a tasks array." }] };
  }
  if (value.tasks.length === 0 || value.tasks.length > MAX_TASKS) {
    return { valid: false, issues: [{ code: "INVALID_PLAN", message: `Plan must contain between 1 and ${MAX_TASKS} tasks.` }] };
  }

  const tasks: PlannedTask[] = [];
  const ids = new Set<string>();
  for (const rawTask of value.tasks) {
    if (!isRecord(rawTask)) {
      issues.push({ code: "INVALID_TASK", message: "Each task must be an object." });
      continue;
    }
    const id = rawTask.id;
    const title = rawTask.title;
    const assignedAgent = rawTask.assignedAgent;
    const dependencies = rawTask.dependencies;
    const requiredFiles = rawTask.requiredFiles;
    if (typeof id !== "string" || !TASK_ID.test(id) || typeof title !== "string" || !title.trim() || typeof assignedAgent !== "string" || !Array.isArray(dependencies) || !Array.isArray(requiredFiles)) {
      issues.push({ code: "INVALID_TASK", message: "Task requires a valid id, title, assignedAgent, dependencies array, and requiredFiles array." });
      continue;
    }
    if (!MAGI_AGENTS.includes(assignedAgent as MAgIAgent)) {
      issues.push({ code: "INVALID_AGENT", message: `Task ${id} has unsupported assignedAgent ${assignedAgent}.`, taskIds: [id] });
      continue;
    }
    if (ids.has(id)) {
      issues.push({ code: "DUPLICATE_TASK_ID", message: `Task ID ${id} appears more than once.`, taskIds: [id] });
      continue;
    }
    ids.add(id);
    if (dependencies.length > MAX_TASKS || dependencies.some((dep) => typeof dep !== "string" || !TASK_ID.test(dep))) {
      issues.push({ code: "INVALID_TASK", message: `Task ${id} has invalid dependencies.`, taskIds: [id] });
      continue;
    }
    if (requiredFiles.length > MAX_FILES_PER_TASK || requiredFiles.some((path) => typeof path !== "string" || !normalizeFilePattern(path))) {
      issues.push({ code: "INVALID_FILE_PATTERN", message: `Task ${id} has an unsafe or invalid requiredFiles pattern.`, taskIds: [id] });
      continue;
    }
    if (new Set(dependencies as string[]).size !== dependencies.length) {
      issues.push({ code: "INVALID_TASK", message: `Task ${id} repeats a dependency.`, taskIds: [id] });
    }
    tasks.push({
      id, title, assignedAgent: assignedAgent as MAgIAgent,
      ...(typeof rawTask.description === "string" ? { description: rawTask.description } : {}),
      dependencies: dependencies as string[], requiredFiles: requiredFiles as string[],
    });
  }

  const knownIds = new Set(tasks.map((task) => task.id));
  for (const task of tasks) {
    for (const dep of task.dependencies) {
      if (dep === task.id || !knownIds.has(dep)) issues.push({ code: "UNKNOWN_DEPENDENCY", message: `Task ${task.id} depends on missing or itself (${dep}).`, taskIds: [task.id, dep] });
    }
  }
  detectCycles(tasks, issues);
  detectFileOverlaps(tasks, issues);

  const plan: PlanDocument = { improvedPrompt: value.improvedPrompt, tasks };
  return { valid: issues.length === 0, plan, issues };
}

export function parseAndValidatePlan(input: string | unknown): PlanValidationResult {
  let value = input;
  if (typeof input === "string") {
    if (input.length > 1_000_000) return { valid: false, issues: [{ code: "INVALID_PLAN", message: "Plan JSON exceeds the 1 MB input limit." }] };
    try { value = JSON.parse(input) as unknown; }
    catch { return { valid: false, issues: [{ code: "INVALID_JSON", message: "BALTHASAR plan is not valid JSON." }] }; }
  }
  return validatePlan(value);
}
