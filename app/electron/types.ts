export type AgentId = 'BALTHASAR' | 'CASPER' | 'MELCHIOR';

export type QuotaState = 'NORMAL' | 'QUOTA_WARNING' | 'DEPLETED' | 'N/A' | 'AUTH' | 'STALE';

export interface BinaryStatus {
  agent: AgentId | 'TOOLCHAIN';
  name: string;
  found: boolean;
  path: string | null;
  version: string | null;
  mode: string;
  detail: string;
}

export interface ProjectRecord {
  id: string;
  name: string;
  rootPath: string;
  hubPath: string;
  createdAt: string;
  lastOpenedAt: string;
}

export interface PromptRecord {
  id: string;
  projectId: string;
  originalPrompt: string;
  improvedPrompt: string | null;
  status: 'DRAFT' | 'AWAITING_PLAN' | 'PLANNING' | 'PLANNED' | 'APPROVED' | 'RUNNING' | 'COMPLETED' | 'FAILED';
  createdAt: string;
}

export interface HubTask {
  id: string;
  title: string;
  description: string;
  assignedAgent: string;
  mode?: string;
  priority: string;
  dependencies: string[];
  requiredFiles: string[];
  acceptanceCriteria: string[];
  status: string;
  report?: string;
}

export interface HubMessage {
  id: string;
  timestamp: string;
  projectId: string;
  taskId: string;
  sender: string;
  recipient: string;
  type: string;
  summary: string;
  requestedAction: string | null;
  evidence: string[];
}

export interface HubReportSummary {
  agent: AgentId;
  fileName: string;
  fullPath: string;
  updatedAt: string;
  sizeBytes: number;
}

export interface GpuSample {
  name: string;
  kind: 'dgpu' | 'igpu' | 'unknown';
  utilPercent: number | null;
  vramTotalBytes: number | null;
  vramUsedBytes: number | null;
}

export interface SystemTelemetry {
  source: 'win32-helper' | 'node-fallback';
  timestamp: number;
  cpuPercent: number | null;
  logicalCpus: number;
  ramTotalBytes: number;
  ramUsedBytes: number;
  ramPercent: number;
  gpus: GpuSample[];
  helperAvailable: boolean;
  note: string;
}

export interface AgentUnitState {
  id: AgentId;
  codeName: string;
  rank: number;
  role: string;
  connection: 'READY' | 'HANDOFF_ONLY' | 'MISSING' | 'ERROR';
  quotaState: QuotaState;
  quotaDetail: string;
  activeTaskId: string | null;
  activeTaskTitle: string | null;
  activeTaskStatus: string | null;
  isExecuting: boolean;
  ramMb?: number | null;
  binary: BinaryStatus | null;
}

export interface GitStatusSummary {
  isGitRepo: boolean;
  currentBranch: string | null;
  worktreeCount: number;
  dirtyCount: number;
  changedFiles: string[];
  recentCommits: string[];
}

export interface CommandLogEntry {
  id: number;
  ts: string;
  projectId: string;
  taskId: string | null;
  agent: string;
  tool: string;
  command: string;
  status: 'RUNNING' | 'DONE' | 'ERROR' | 'APPROVED' | 'REJECTED';
  detail: string;
}

export interface ApprovalItem {
  id: string;
  projectId: string;
  taskId: string;
  agent: string;
  kind:
    | 'commandExecution'
    | 'fileChange'
    | 'gitMerge'
    | 'gitWorktree'
    | 'dependencyInstall'
    | 'destructiveAction'
    | 'planApproval'
    | 'openCodePermission';
  summary: string;
  commandPreview?: string | null;
  userFeedback?: string | null;
  status: 'PENDING' | 'APPROVED' | 'DECLINED' | 'FEEDBACK' | 'CANCELLED';
  createdAt: string;
  resolvedAt: string | null;
}

export interface AuditEntry {
  id: number;
  ts: string;
  actor: string;
  action: string;
  detail: string;
}

export type PipelineStage =
  | 'IDLE'
  | 'PLANNING'
  | 'AWAITING_PLAN_APPROVAL'
  | 'EXECUTING'
  | 'REVIEWING'
  | 'FIXING'
  | 'FINALIZING'
  | 'COMPLETED'
  | 'PAUSED_APPROVAL'
  | 'FAILED'
  | 'STOPPED';

export interface PipelineState {
  active: boolean;
  stage: PipelineStage;
  promptId: string | null;
  plannerUsed: 'BALTHASAR_AGY' | 'CASPER_PLAN' | 'MELCHIOR_PLAN' | null;
  currentTaskId: string | null;
  currentTaskTitle: string | null;
  currentAgent: AgentId | null;
  phaseActionLabel: string | null;
  completedTasks: number;
  totalTasks: number;
  reviewCycle: number;
  detail: string;
  finalReportPath: string | null;
  error: string | null;
}

export interface MagiSettings {
  bootSplashEnabled: boolean;
  telemetryIntervalMs: number;
  openCodeDefaultMode: 'plan' | 'build';
  openCodeCliOverride: string;
  codexCliOverride: string;
  agyCliOverride: string;
  antigravityMode: 'agy_cli' | 'handoff' | 'sdk';
  layoutMode: 'triangle' | 'anime';
  plannerPreference: 'auto' | 'agy' | 'casper' | 'melchior';
  autoApprovePlans: boolean;
  lowRamMode: boolean;
}

export interface MagiSnapshot {
  hubRoot: string;
  dbPath: string;
  projects: ProjectRecord[];
  activeProjectId: string | null;
  prompts: PromptRecord[];
  approvals: ApprovalItem[];
  auditLog: AuditEntry[];
  commandLog: CommandLogEntry[];
  settings: MagiSettings;
  tasks: HubTask[];
  messages: HubMessage[];
  reports: HubReportSummary[];
  agents: AgentUnitState[];
  toolchains: BinaryStatus[];
  telemetry: SystemTelemetry;
  git: GitStatusSummary;
  openCodeRunning: boolean;
  mcpHub: { running: boolean; url: string | null; port: number | null };
  pipeline: PipelineState;
  appRamMb: number;
  dbHealth: string;
  lastRefreshedAt: string;
}
