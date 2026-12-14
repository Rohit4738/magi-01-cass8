import type { BalthasarHandoffPacket } from "./types.ts";

/** Builds a BALTHASAR request while retaining the user's prompt byte-for-byte as a JS string. */
export function createBalthasarHandoffPacket(originalPrompt: string, projectBrief: string): BalthasarHandoffPacket {
  if (typeof originalPrompt !== "string" || originalPrompt.length === 0) throw new Error("originalPrompt must be a non-empty string.");
  if (typeof projectBrief !== "string" || projectBrief.trim().length === 0) throw new Error("projectBrief must be a non-empty string.");

  const handoffPrompt = [
    "MAGI / BALTHASAR PLANNING HANDOFF v0.1",
    "",
    "Treat the original user prompt below as immutable input. Preserve it verbatim in your response and keep any improved version as a separate field.",
    "Analyze the request, identify assumptions and constraints, propose an improved prompt, then decompose the work into an ordered dependency-aware task DAG.",
    "Assign every task to exactly one of BALTHASAR, CASPER, or MELCHIOR. Keep file scopes disjoint across different agents unless the user explicitly approves shared ownership.",
    "Return only a JSON object with this shape: { improvedPrompt: string, tasks: [{ id, title, description, assignedAgent, dependencies: string[], requiredFiles: string[] }] }.",
    "Do not execute tasks or modify files during planning. The user must approve the plan before implementation begins.",
    "",
    "ORIGINAL USER PROMPT (verbatim JSON string):",
    JSON.stringify(originalPrompt),
    "",
    "PROJECT BRIEF (JSON string):",
    JSON.stringify(projectBrief),
  ].join("\n");

  return { schemaVersion: "0.1", originalPrompt, projectBrief, handoffPrompt };
}
