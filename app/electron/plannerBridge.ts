import type { AgentId } from './types';

export interface PlannedTaskInput {
  id: string;
  title: string;
  description: string;
  assignedAgent: AgentId;
  mode?: 'plan' | 'build' | 'lead';
  priority?: 'low' | 'medium' | 'high';
  dependencies: string[];
  requiredFiles: string[];
  acceptanceCriteria: string[];
}

export interface BalthasarPlanPayload {
  improvedPrompt: string;
  architectureNotes?: string;
  tasks: PlannedTaskInput[];
}

export interface PlanValidationResult {
  valid: boolean;
  errors: string[];
  plan: BalthasarPlanPayload | null;
}

const VALID_AGENTS = new Set<AgentId>(['BALTHASAR', 'CASPER', 'MELCHIOR']);

export function buildBalthasarHandoffPacket(
  projectName: string,
  rootPath: string,
  originalPrompt: string
): string {
  return [
    `# BALTHASAR PLANNING PACKET`,
    `Project: ${projectName}`,
    `Root: ${rootPath}`,
    ``,
    `## Original User Prompt (Preserve Verbatim)`,
    originalPrompt,
    ``,
    `## Required JSON Output`,
    `Return ONLY valid JSON matching:`,
    `{`,
    `  "improvedPrompt": "<expanded technical prompt preserving original intent>",`,
    `  "architectureNotes": "<concise module boundaries>",`,
    `  "tasks": [`,
    `    {`,
    `      "id": "TASK-101",`,
    `      "title": "...",`,
    `      "description": "...",`,
    `      "assignedAgent": "MELCHIOR | CASPER | BALTHASAR",`,
    `      "mode": "build | plan | lead",`,
    `      "priority": "high | medium | low",`,
    `      "dependencies": [],`,
    `      "requiredFiles": ["src/..."],`,
    `      "acceptanceCriteria": ["..."]`,
    `    }`,
    `  ]`,
    `}`
  ].join('\n');
}

export function validateBalthasarPlan(rawJson: string): PlanValidationResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    return {
      valid: false,
      errors: [`Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`],
      plan: null
    };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { valid: false, errors: ['Plan must be a JSON object'], plan: null };
  }

  const obj = parsed as Partial<BalthasarPlanPayload>;
  const errors: string[] = [];

  if (typeof obj.improvedPrompt !== 'string' || !obj.improvedPrompt.trim()) {
    errors.push('improvedPrompt must be a non-empty string');
  }
  if (!Array.isArray(obj.tasks) || obj.tasks.length === 0) {
    errors.push('tasks must be a non-empty array');
    return { valid: false, errors, plan: null };
  }

  const ids = new Set<string>();
  const fileOwners = new Map<string, { taskId: string; agent: AgentId }>();

  for (const t of obj.tasks) {
    if (!t || typeof t !== 'object') {
      errors.push('Each task must be an object');
      continue;
    }
    if (!t.id || typeof t.id !== 'string') {
      errors.push('Task missing string id');
      continue;
    }
    if (ids.has(t.id)) {
      errors.push(`Duplicate task id: ${t.id}`);
    }
    ids.add(t.id);

    if (!VALID_AGENTS.has(t.assignedAgent)) {
      errors.push(`Task ${t.id} has invalid assignedAgent: ${String(t.assignedAgent)}`);
    }
    if (!Array.isArray(t.requiredFiles)) {
      errors.push(`Task ${t.id} must include requiredFiles array`);
    } else {
      for (const file of t.requiredFiles) {
        const norm = file.replace(/\\/g, '/').toLowerCase();
        const prev = fileOwners.get(norm);
        if (prev && prev.agent !== t.assignedAgent) {
          errors.push(
            `File conflict on "${file}": assigned to both ${prev.agent} (${prev.taskId}) and ${t.assignedAgent} (${t.id})`
          );
        } else {
          fileOwners.set(norm, { taskId: t.id, agent: t.assignedAgent });
        }
      }
    }
  }

  // Cycle detection via DFS
  const depsMap = new Map<string, string[]>();
  for (const t of obj.tasks) {
    if (t?.id) depsMap.set(t.id, Array.isArray(t.dependencies) ? t.dependencies : []);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();

  const hasCycle = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (visited.has(id)) return false;
    visiting.add(id);
    for (const dep of depsMap.get(id) ?? []) {
      if (!ids.has(dep)) {
        errors.push(`Task ${id} depends on unknown task ${dep}`);
      } else if (hasCycle(dep)) {
        return true;
      }
    }
    visiting.delete(id);
    visited.add(id);
    return false;
  };

  for (const id of ids) {
    if (hasCycle(id)) {
      errors.push(`Dependency cycle detected involving ${id}`);
      break;
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    plan: errors.length === 0 ? (obj as BalthasarPlanPayload) : null
  };
}
