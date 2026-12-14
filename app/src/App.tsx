import { useEffect, useMemo, useState } from 'react';
import type { AgentId, MagiSnapshot } from '../electron/types';

declare global {
  interface Window {
    magiApi?: {
      getSnapshot: () => Promise<MagiSnapshot>;
      refresh: () => Promise<MagiSnapshot>;
      createProject: (name: string, rootPath: string) => Promise<MagiSnapshot>;
      selectProject: (projectId: string) => Promise<MagiSnapshot>;
      submitPrompt: (originalPrompt: string) => Promise<MagiSnapshot>;
      openPath: (targetPath: string) => Promise<void>;
      emergencyStopAll: () => Promise<{ stopped: number; note: string }>;
    };
  }
}

function formatGiB(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
}

export default function App() {
  const [snapshot, setSnapshot] = useState<MagiSnapshot | null>(null);
  const [promptInput, setPromptInput] = useState('');
  const [feedFilter, setFeedFilter] = useState<'ALL' | AgentId>('ALL');
  const [statusBanner, setStatusBanner] = useState<string>('MAGI SYSTEM STANDBY');
  const [showProjectModal, setShowProjectModal] = useState(false);
  const [newProjectName, setNewProjectName] = useState('');
  const [newProjectRoot, setNewProjectRoot] = useState('');

  useEffect(() => {
    const api = window.magiApi;
    if (!api) return;

    void api.getSnapshot().then(setSnapshot);
    const timer = window.setInterval(() => {
      void api.getSnapshot().then(setSnapshot);
    }, 2000);
    return () => window.clearInterval(timer);
  }, []);

  const filteredMessages = useMemo(() => {
    if (!snapshot) return [];
    if (feedFilter === 'ALL') return snapshot.messages;
    return snapshot.messages.filter(
      (m) => m.sender === feedFilter || m.recipient === feedFilter || m.recipient === 'ALL'
    );
  }, [snapshot, feedFilter]);

  async function handleSubmitPrompt(e: React.FormEvent) {
    e.preventDefault();
    if (!window.magiApi || !promptInput.trim()) return;
    const next = await window.magiApi.submitPrompt(promptInput.trim());
    setSnapshot(next);
    setPromptInput('');
    setStatusBanner('Prompt stored in SQLite (AWAITING_PLAN for BALTHASAR).');
  }

  async function handleRefresh() {
    if (!window.magiApi) return;
    setStatusBanner('Probing local agent binaries & hub state...');
    const next = await window.magiApi.refresh();
    setSnapshot(next);
    setStatusBanner(`Environment refreshed at ${new Date(next.lastRefreshedAt).toLocaleTimeString()}`);
  }

  async function handleStopAll() {
    if (!window.magiApi) return;
    const res = await window.magiApi.emergencyStopAll();
    setStatusBanner(`STOP ALL: ${res.note}`);
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    if (!window.magiApi || !newProjectName.trim() || !newProjectRoot.trim()) return;
    const next = await window.magiApi.createProject(newProjectName.trim(), newProjectRoot.trim());
    setSnapshot(next);
    setShowProjectModal(false);
    setNewProjectName('');
    setNewProjectRoot('');
    setStatusBanner(`Project attached: ${next.projects[0]?.name ?? ''}`);
  }

  if (!snapshot) {
    return (
      <div className="magi-shell" style={{ alignItems: 'center', justifyContent: 'center' }}>
        <div className="magi-logo">MAGI // INITIALIZING CORE...</div>
      </div>
    );
  }

  return (
    <div className="magi-shell">
      <header className="magi-header">
        <div className="magi-brand">
          <div className="magi-logo">MAGI-01</div>
          <div>
            <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.08em' }}>
              MULTI-AGENT GENERATIVE INTELLIGENCE
            </div>
            <div className="magi-subtitle">
              HUB: {snapshot.hubRoot} · DB: SQLITE WAL
            </div>
          </div>
        </div>

        <div className="header-controls">
          <select
            aria-label="Active Project"
            value={snapshot.activeProjectId ?? ''}
            onChange={(e) => {
              if (window.magiApi) {
                void window.magiApi.selectProject(e.target.value).then(setSnapshot);
              }
            }}
          >
            {snapshot.projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button type="button" onClick={() => setShowProjectModal(true)}>
            + Attach Project
          </button>
          <button type="button" onClick={handleRefresh}>
            Scan Agents
          </button>
          <button type="button" className="btn-danger" onClick={handleStopAll}>
            STOP ALL
          </button>
        </div>
      </header>

      <main className="magi-grid">
        {/* Top Row: Evangelion MAGI Connecting Triangle Topology */}
        <section className="tri-stage">
          <svg className="tri-svg" viewBox="0 0 1000 270" preserveAspectRatio="none" aria-hidden="true">
            <polygon
              points="500,56 175,212 825,212"
              className={`tri-edge ${
                snapshot.agents.some((a) => a.quotaState === 'QUOTA_WARNING' || a.quotaState === 'DEPLETED')
                  ? 'tri-edge-alert'
                  : ''
              }`}
            />
            <line x1="500" y1="56" x2="500" y2="154" className="tri-edge-inner" />
            <line x1="175" y1="212" x2="500" y2="154" className="tri-edge-inner" />
            <line x1="825" y1="212" x2="500" y2="154" className="tri-edge-inner" />
            <circle cx="500" cy="56" r="5" fill="#ff9a1f" />
            <circle cx="175" cy="212" r="5" fill="#ff9a1f" />
            <circle cx="825" cy="212" r="5" fill="#ff9a1f" />
          </svg>

          <div className="tri-core">
            <div className="tri-core-title">MAGI // CONSENSUS</div>
            <div className="tri-core-sub">
              {snapshot.agents.filter((a) => a.connection !== 'MISSING').length}/3 ONLINE · CODE 707
            </div>
          </div>

          {snapshot.agents.map((agent) => {
            const quotaClass =
              agent.quotaState === 'QUOTA_WARNING'
                ? 'quota-warning'
                : agent.quotaState === 'DEPLETED'
                  ? 'quota-depleted'
                  : '';
            const connBadge =
              agent.connection === 'READY'
                ? 'badge-ok'
                : agent.connection === 'HANDOFF_ONLY'
                  ? 'badge-warn'
                  : 'badge-err';
            const posClass =
              agent.id === 'BALTHASAR' ? 'pos-top' : agent.id === 'CASPER' ? 'pos-left' : 'pos-right';

            return (
              <div key={agent.id} className={`agent-card ${posClass} ${quotaClass}`}>
                <div className="agent-top">
                  <span className="agent-name">
                    {agent.codeName} · R{agent.rank}
                  </span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <span className={`badge ${connBadge}`}>{agent.connection}</span>
                    <span className="badge badge-na">QUOTA: {agent.quotaState}</span>
                  </div>
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-main)' }}>{agent.role}</div>
                <div className="mono-sm">
                  TASK: {agent.activeTaskId ? `${agent.activeTaskId} — ${agent.activeTaskTitle}` : 'IDLE'}
                </div>
                <div className="mono-sm">
                  BIN: {agent.binary?.path ?? 'Not resolved'}{' '}
                  {agent.binary?.version ? `(${agent.binary.version})` : ''}
                </div>
              </div>
            );
          })}
        </section>

        {/* Bottom Left: Central Command & Task Board */}
        <section className="panel">
          <div className="panel-header">
            <span>Central Command &amp; Task Board</span>
            <span>{snapshot.tasks.length} HUB TASKS</span>
          </div>
          <div className="panel-body">
            <form className="prompt-form" onSubmit={handleSubmitPrompt}>
              <textarea
                placeholder="Enter a project objective in plain language (saved verbatim to SQLite for BALTHASAR planning)..."
                value={promptInput}
                onChange={(e) => setPromptInput(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="mono-sm">Original prompts are preserved verbatim.</span>
                <button type="submit" disabled={!promptInput.trim()}>
                  Submit Objective
                </button>
              </div>
            </form>

            {snapshot.prompts.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="mono-sm" style={{ color: 'var(--amber)' }}>
                  RECENT PROMPTS ({snapshot.prompts.length})
                </div>
                {snapshot.prompts.slice(0, 3).map((p) => (
                  <div key={p.id} className="row-item">
                    <div className="row-head">
                      <span style={{ color: 'var(--amber)' }}>{p.id}</span>
                      <span className="badge badge-warn">{p.status}</span>
                    </div>
                    <div style={{ fontSize: 12 }}>{p.originalPrompt}</div>
                  </div>
                ))}
              </div>
            )}

            <div className="mono-sm" style={{ color: 'var(--amber)', marginTop: 4 }}>
              HUB TASK QUEUE
            </div>
            {snapshot.tasks.map((task) => (
              <div key={task.id} className="row-item">
                <div className="row-head">
                  <span>
                    <strong style={{ color: 'var(--amber)' }}>{task.id}</strong> · {task.assignedAgent}
                    {task.mode ? ` (${task.mode})` : ''}
                  </span>
                  <span
                    className={`badge ${
                      task.status === 'Completed'
                        ? 'badge-ok'
                        : task.status === 'Running' || task.status === 'Assigned'
                          ? 'badge-warn'
                          : 'badge-na'
                    }`}
                  >
                    {task.status}
                  </span>
                </div>
                <div style={{ fontSize: 12 }}>{task.title}</div>
              </div>
            ))}
          </div>
        </section>

        {/* Bottom Center: Live Hub Communication Feed */}
        <section className="panel">
          <div className="panel-header">
            <span>MAGI Message Bus</span>
            <div className="filter-bar">
              {(['ALL', 'BALTHASAR', 'CASPER', 'MELCHIOR'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  className={`filter-btn ${feedFilter === f ? 'active' : ''}`}
                  onClick={() => setFeedFilter(f)}
                >
                  {f}
                </button>
              ))}
            </div>
          </div>
          <div className="panel-body">
            {filteredMessages.map((msg, idx) => (
              <div key={`${msg.id}-${msg.sender}-${idx}`} className="row-item">
                <div className="row-head">
                  <span style={{ color: 'var(--amber)' }}>
                    {msg.sender} → {msg.recipient} [{msg.taskId}]
                  </span>
                  <span className="badge badge-na">{msg.type}</span>
                </div>
                <div style={{ fontSize: 12 }}>{msg.summary}</div>
                {msg.requestedAction && (
                  <div className="mono-sm">ACTION: {msg.requestedAction}</div>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* Bottom Right: Hardware Telemetry, Toolchains & Reports */}
        <section className="panel">
          <div className="panel-header">
            <span>System Monitor &amp; Hub Reports</span>
            <span>{snapshot.telemetry.source}</span>
          </div>
          <div className="panel-body">
            <div className="row-item">
              <div className="row-head">
                <span>LOCAL CPU ({snapshot.telemetry.logicalCpus} LOGICAL)</span>
                <span style={{ color: 'var(--amber)' }}>
                  {snapshot.telemetry.cpuPercent !== null ? `${snapshot.telemetry.cpuPercent}%` : 'CALIBRATING...'}
                </span>
              </div>
              <div className="row-head">
                <span>LOCAL RAM</span>
                <span style={{ color: 'var(--amber)' }}>
                  {formatGiB(snapshot.telemetry.ramUsedBytes)} / {formatGiB(snapshot.telemetry.ramTotalBytes)} (
                  {snapshot.telemetry.ramPercent}%)
                </span>
              </div>
              <div className="row-head">
                <span>GPU / VRAM</span>
                <span className="badge badge-na">
                  {snapshot.telemetry.gpus.length > 0 ? 'LIVE' : 'N/A (AWAITING TASK-005)'}
                </span>
              </div>
              <div className="row-head">
                <span>GIT ISOLATION</span>
                <span className={`badge ${snapshot.git.isGitRepo ? 'badge-ok' : 'badge-warn'}`}>
                  {snapshot.git.isGitRepo
                    ? `${snapshot.git.currentBranch ?? 'HEAD'} · ${snapshot.git.worktreeCount} WT`
                    : 'NOT INITIALIZED'}
                </span>
              </div>
              <div className="mono-sm">{snapshot.telemetry.note}</div>
            </div>

            <div className="mono-sm" style={{ color: 'var(--amber)' }}>
              LOCAL TOOLCHAINS
            </div>
            {snapshot.toolchains.map((tc) => (
              <div key={tc.name} className="row-item">
                <div className="row-head">
                  <span>{tc.name}</span>
                  <span className={`badge ${tc.found ? 'badge-ok' : 'badge-err'}`}>
                    {tc.found ? 'OK' : 'PENDING'}
                  </span>
                </div>
                <div className="mono-sm">{tc.detail}</div>
              </div>
            ))}

            <div className="mono-sm" style={{ color: 'var(--amber)' }}>
              HUB REPORTS ({snapshot.reports.length})
            </div>
            {snapshot.reports.map((rep) => (
              <div key={rep.fullPath} className="row-item">
                <div className="row-head">
                  <span>
                    {rep.agent} · {rep.fileName}
                  </span>
                  <button
                    type="button"
                    className="filter-btn"
                    onClick={() => void window.magiApi?.openPath(rep.fullPath)}
                  >
                    Open
                  </button>
                </div>
                <div className="mono-sm">{(rep.sizeBytes / 1024).toFixed(1)} KB</div>
              </div>
            ))}
          </div>
        </section>
      </main>

      <footer className="status-bar">
        <span>STATUS: {statusBanner}</span>
        <span>CODE: 707 // PHASE 1 FOUNDATION</span>
      </footer>

      {showProjectModal && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleCreateProject}>
            <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--amber)', fontWeight: 700 }}>
              ATTACH / REGISTER PROJECT
            </div>
            <input
              placeholder="Project Name (e.g. Window Manager)"
              value={newProjectName}
              onChange={(e) => setNewProjectName(e.target.value)}
              required
            />
            <input
              placeholder="Root Folder Path (e.g. D:\Projects\MyApp)"
              value={newProjectRoot}
              onChange={(e) => setNewProjectRoot(e.target.value)}
              required
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={() => setShowProjectModal(false)}>
                Cancel
              </button>
              <button type="submit">Register</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
