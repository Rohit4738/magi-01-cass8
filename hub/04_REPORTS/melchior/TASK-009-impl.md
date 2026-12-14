# TASK-009 — planner package implementation report

Status: Implemented strictly within packages/planner/. The hub did not contain 02_TASKS/items/TASK-009.json at inspection time, so this implementation follows the assignment text in the user message.

## Delivered

- Strict TypeScript package with no runtime dependencies; uses the Node built-in test runner.
- BALTHASAR handoff packet generator returns the original prompt as an unchanged string, retains the project brief separately, and produces a structured planning/decomposition prompt with a JSON response shape.
- Plan parser/validator checks improvedPrompt, unique task IDs, supported agent names, dependency references, required-file patterns, and cycles in the dependency DAG.
- Cross-agent requiredFiles overlap detection supports exact paths and *, **, and ? globs. It rejects plans with overlapping scopes and imposes a comparison limit for bounded validation work.
- Selective context builder extracts Markdown sections or task JSON fields, ranks snippets against a query/task ID, and enforces configurable character, estimated-token, and snippet-count budgets. It requires a query or task ID instead of dumping supplied sources wholesale.

## Verification

- Strict typecheck passed: node app\node_modules\typescript\bin\tsc --noEmit -p packages\planner\tsconfig.json.
- Node tests passed: node --test packages\planner\tests\*.test.ts — 7 passed, 0 failed.
- Coverage includes verbatim prompt preservation, valid task plans, dependency cycles, cross-agent overlapping file patterns, invalid agent values, and selective context budgets.

