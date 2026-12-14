import { useEffect, useMemo, useState } from 'react';
import type { AgentId, HubTask, MagiSettings, MagiSnapshot } from '../electron/types';
import { NervBootSplash } from './components/NervBootSplash';
import { SettingsAndGuide } from './components/SettingsAndGuide';

declare global {
  interface Window {
    magiApi?: {
      getSnapshot: () => Promise<MagiSnapshot>;
      refresh: () => Promise<MagiSnapshot>;
      createProject: (name: string, rootPath: string) => Promise<MagiSnapshot>;
      selectProject: (projectId: string) => Promise<MagiSnapshot>;
      submitPrompt: (originalPrompt: string) => Promise<MagiSnapshot>;
      getBalthasarPacket: (promptId: string) => Promise<string>;
      applyBalthasarPlan: (
        promptId: string,
        rawJson: string
      ) => Promise<{ ok: boolean; errors: string[]; snapshot?: MagiSnapshot }>;
      resolveApproval: (approvalId: string, decision: 'APPROVED' | 'DECLINED') => Promise<MagiSnapshot>;
      requestTaskWorktree: (taskId: string, agent: 'melchior' | 'casper') => Promise<MagiSnapshot>;
      backupDatabase: () => Promise<{ path: string; snapshot: MagiSnapshot }>;
      clearProjectMemory: () => Promise<MagiSnapshot>;
      saveSettings: (settings: Partial<MagiSettings>) => Promise<MagiSnapshot>;
      readHubReport: (fullPath: string) => Promise<string>;
      updateHubTask: (taskId: string, patch: { status?: string; assignedAgent?: string }) => Promise<MagiSnapshot>;
      toggleOpenCodeServer: () => Promise<MagiSnapshot>;
      runOpenCodePrompt: (
        title: string,
        prompt: string,
        mode?: 'plan' | 'build'
      ) => Promise<{
        ok: boolean;
        sessionId?: string;
        status?: number;
        responseText?: string;
        reportPath?: string;
        error?: string;
        snapshot: MagiSnapshot;
      }>;
      runCodexPrompt: (
        title: string,
        prompt: string
      ) => Promise<{
        ok: boolean;
        outputText?: string;
        reportPath?: string;
        error?: string;
        snapshot: MagiSnapshot;
      }>;
      openAntigravity: (promptId?: string) => Promise<{ ok: boolean; note: string }>;
      toggleMcpHub: () => Promise<MagiSnapshot>;
      getTaskContextSlice: (taskId: string) => Promise<string>;
      verifySystem: () => Promise<{ ok: boolean; summary: string; snapshot: MagiSnapshot }>;
      onSnapshotUpdate: (cb: (snap: MagiSnapshot) => void) => () => void;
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
  const [planModalPromptId, setPlanModalPromptId] = useState<string | null>(null);
  const [handoffPacket, setHandoffPacket] = useState('');
  const [planJsonInput, setPlanJsonInput] = useState('');
  const [planErrors, setPlanErrors] = useState<string[]>([]);
  const [inspectedTask, setInspectedTask] = useState<HubTask | null>(null);
  const [togglingOpenCode, setTogglingOpenCode] = useState(false);
  const [runningCasperId, setRunningCasperId] = useState<string | null>(null);
  const [runningMelchiorId, setRunningMelchiorId] = useState<string | null>(null);
  const [reportModal, setReportModal] = useState<{ title: string; content: string } | null>(null);
  const [confirmClearMem, setConfirmClearMem] = useState(false);
  const [contextPreview, setContextPreview] = useState<string | null>(null);
  const [togglingMcp, setTogglingMcp] = useState(false);
  const [booting, setBooting] = useState(true);
  const [bootChecked, setBootChecked] = useState(false);
  const [activeView, setActiveView] = useState<'command' | 'settings'>('command');
  const [initError, setInitError] = useState<string | null>(null);

  useEffect(() => {
    const api = window.magiApi;
    if (!api) {
      setInitError('Electron preload API (window.magiApi) is not attached. Launch via Electron, not a plain browser.');
      return;
    }

    void api
      .getSnapshot()
      .then((snap) => {
        setSnapshot(snap);
        if (!bootChecked) {
          setBootChecked(true);
          if (!snap.settings.bootSplashEnabled) setBooting(false);
        }
        setInitError(null);
      })
      .catch((err) => {
        setInitError(err instanceof Error ? err.message : 'Failed to load MAGI snapshot');
      });
    const unsub = api.onSnapshotUpdate((snap) => setSnapshot(snap));
    const timer = window.setInterval(() => {
      void api.getSnapshot().then(setSnapshot).catch(() => {});
    }, 2000);
    return () => {
      unsub();
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowProjectModal(false);
        setPlanModalPromptId(null);
        setInspectedTask(null);
        setReportModal(null);
        setContextPreview(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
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

  async function handleOpenPlanModal(promptId: string) {
    if (!window.magiApi) return;
    const pkt = await window.magiApi.getBalthasarPacket(promptId);
    setHandoffPacket(pkt);
    setPlanJsonInput('');
    setPlanErrors([]);
    setPlanModalPromptId(promptId);
  }

  async function handleApplyPlan(e: React.FormEvent) {
    e.preventDefault();
    if (!window.magiApi || !planModalPromptId) return;
    const res = await window.magiApi.applyBalthasarPlan(planModalPromptId, planJsonInput);
    if (!res.ok) {
      setPlanErrors(res.errors);
      return;
    }
    if (res.snapshot) setSnapshot(res.snapshot);
    setPlanModalPromptId(null);
    setStatusBanner(`Approved plan for ${planModalPromptId} and published tasks to hub.`);
  }

  async function triggerCasperRun(id: string, prompt: string, mode: 'plan' | 'build' = 'plan') {
    if (!window.magiApi || runningCasperId) return;
    setRunningCasperId(id);
    setStatusBanner(`Running ${id} in CASPER (OpenCode ${mode} mode)...`);
    try {
      const res = await window.magiApi.runOpenCodePrompt(id, prompt, mode);
      setSnapshot(res.snapshot);
      if (res.ok) {
        setStatusBanner(`CASPER completed ${id} (session ${res.sessionId ?? ''}).`);
        if (res.responseText) {
          setReportModal({ title: `CASPER-3 Output // ${id}`, content: res.responseText });
        }
      } else {
        setStatusBanner(`CASPER run error: ${res.error ?? 'failed'}`);
      }
    } catch (err) {
      setStatusBanner(`CASPER error: ${err instanceof Error ? err.message : 'failed'}`);
    } finally {
      setRunningCasperId(null);
    }
  }

  async function triggerMelchiorRun(id: string, prompt: string) {
    if (!window.magiApi || runningMelchiorId) return;
    setRunningMelchiorId(id);
    setStatusBanner(`Running ${id} in MELCHIOR (Codex exec)...`);
    try {
      const res = await window.magiApi.runCodexPrompt(id, prompt);
      setSnapshot(res.snapshot);
      if (res.ok) {
        setStatusBanner(`MELCHIOR completed ${id}${res.reportPath ? ' · report saved to hub' : ''}.`);
        if (res.outputText) {
          setReportModal({ title: `MELCHIOR-1 Output // ${id}`, content: res.outputText });
        }
      } else {
        setStatusBanner(`MELCHIOR run error: ${res.error ?? 'failed'}`);
      }
    } catch (err) {
      setStatusBanner(`MELCHIOR error: ${err instanceof Error ? err.message : 'failed'}`);
    } finally {
      setRunningMelchiorId(null);
    }
  }

  async function handleToggleOpenCode() {
    if (!window.magiApi || togglingOpenCode) return;
    setTogglingOpenCode(true);
    try {
      setStatusBanner(snapshot?.openCodeRunning ? 'Stopping OpenCode server...' : 'Starting OpenCode serve...');
      const next = await window.magiApi.toggleOpenCodeServer();
      setSnapshot(next);
      setStatusBanner(next.openCodeRunning ? 'OpenCode serve active & quota polled.' : 'OpenCode serve stopped.');
    } catch (err) {
      setStatusBanner(`OpenCode toggle failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    } finally {
      setTogglingOpenCode(false);
    }
  }

  if (initError) {
    return (
      <div className="magi-shell" style={{ alignItems: 'center', justifyContent: 'center', gap: 12, padding: 24 }}>
        <div className="magi-logo" style={{ borderColor: 'var(--crimson-bright)', color: 'var(--crimson-bright)' }}>
          MAGI // CORE FAULT
        </div>
        <div className="mono-sm" style={{ color: 'var(--text-main)' }}>
          {initError}
        </div>
        <button
          type="button"
          onClick={() => {
            setInitError(null);
            void window.magiApi?.getSnapshot().then(setSnapshot).catch((e) => setInitError(String(e)));
          }}
        >
          Retry Initialization
        </button>
      </div>
    );
  }

  if (!snapshot) {
    return (
      <div className="magi-shell" style={{ alignItems: 'center', justifyContent: 'center' }}>
        {booting && <NervBootSplash onDone={() => setBooting(false)} />}
        <div className="magi-logo">MAGI // INITIALIZING CORE...</div>
      </div>
    );
  }

  return (
    <div className="magi-shell">
      {booting && <NervBootSplash onDone={() => setBooting(false)} />}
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
          <button
            type="button"
            className={activeView === 'command' ? 'filter-btn active' : ''}
            onClick={() => setActiveView('command')}
          >
            Command Center
          </button>
          <button
            type="button"
            className={activeView === 'settings' ? 'filter-btn active' : ''}
            onClick={() => setActiveView('settings')}
          >
            Settings &amp; Guide
          </button>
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
          <button
            type="button"
            onClick={() =>
              void window.magiApi
                ?.verifySystem()
                .then((res) => {
                  setSnapshot(res.snapshot);
                  setStatusBanner(`VERIFY: ${res.summary}`);
                })
            }
          >
            Verify System
          </button>
          <button
            type="button"
            onClick={() =>
              void window.magiApi
                ?.backupDatabase()
                .then((res) => {
                  setSnapshot(res.snapshot);
                  setStatusBanner(`SQLite backup saved: ${res.path}`);
                })
            }
          >
            Backup DB
          </button>
          <button type="button" disabled={togglingOpenCode} onClick={() => void handleToggleOpenCode()}>
            {snapshot.openCodeRunning ? 'Stop OpenCode' : 'Start OpenCode'}
          </button>
          <button
            type="button"
            disabled={togglingMcp}
            onClick={() => {
              if (!window.magiApi || togglingMcp) return;
              setTogglingMcp(true);
              void window.magiApi
                .toggleMcpHub()
                .then((next) => {
                  setSnapshot(next);
                  setStatusBanner(
                    next.mcpHub.running ? `MCP Hub active at ${next.mcpHub.url}` : 'MCP Hub stopped.'
                  );
                })
                .catch((err) => setStatusBanner(`MCP Hub error: ${err instanceof Error ? err.message : 'failed'}`))
                .finally(() => setTogglingMcp(false));
            }}
          >
            {snapshot.mcpHub.running ? `Stop MCP :${snapshot.mcpHub.port}` : 'Start MCP Hub'}
          </button>
          <button type="button" className="btn-danger" onClick={handleStopAll}>
            STOP ALL
          </button>
        </div>
      </header>

      {activeView === 'settings' ? (
        <SettingsAndGuide
          snapshot={snapshot}
          onSaveSettings={async (next) => {
            if (!window.magiApi) return;
            const updated = await window.magiApi.saveSettings(next);
            setSnapshot(updated);
            setStatusBanner('Settings saved and environment re-scanned.');
          }}
          onReplayBoot={() => setBooting(true)}
          onBackupDb={() =>
            void window.magiApi?.backupDatabase().then((res) => {
              setSnapshot(res.snapshot);
              setStatusBanner(`SQLite backup saved: ${res.path}`);
            })
          }
        />
      ) : (
        <>
          <main className="magi-grid">
            {/* Top Centerpiece: Exact Anime Evangelion MAGI Tri-Polygon Assembly */}
            <section className="anime-magi-frame">
              {(() => {
                const hasAlert = snapshot.agents.some(
                  (a) => a.quotaState === 'QUOTA_WARNING' || a.quotaState === 'DEPLETED'
                );
                const alertCls = hasAlert ? 'alert' : '';
                return (
                  <svg
                    className="anime-connectors"
                    viewBox="0 0 1000 364"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    {/* Lines extend into the beveled polygon centers (z-index: 1 behind z-index: 3 cards) so they stay 100% flush */}
                    <line x1="255" y1="245" x2="435" y2="115" className={`anime-link-bar ${alertCls}`} />
                    <line x1="745" y1="245" x2="565" y2="115" className={`anime-link-bar ${alertCls}`} />
                    <line x1="260" y1="268" x2="740" y2="268" className={`anime-link-bar ${alertCls}`} />
                  </svg>
                );
              })()}

              {/* Top-Left Anime Header & Telemetry (above CASPER • 3) */}
              <div className="anime-side-meta" style={{ gridColumn: '1 / 2', gridRow: '1 / 2' }}>
                <div className="anime-kanji-bar">
                  <span>質 問</span>
                  <span className="anime-kanji-sub">INQUIRY</span>
                </div>
                <div className="anime-code-readout">
                  <div className="anime-code-big">CODE: 707</div>
                  <div>FILE: MAGI_SYS</div>
                  <div>EXTENSION: 3023</div>
                  <div>EX_MODE: {snapshot.openCodeRunning ? 'LIVE' : 'STANDBY'}</div>
                  <div>PRIORITY: AAA</div>
                </div>
              </div>

              {/* Top-Right Anime Header & Info Badge (above MELCHIOR • 1) */}
              <div className="anime-side-meta" style={{ gridColumn: '3 / 4', gridRow: '1 / 2' }}>
                <div className="anime-kanji-bar">
                  <span className="anime-kanji-sub">RESOLUTION</span>
                  <span>解 決</span>
                </div>
                <div className="anime-info-box">
                  情 報 · {snapshot.agents.filter((a) => a.connection !== 'MISSING').length}/3
                </div>
              </div>

              {/* Center MAGI Readout inside the triangle gap */}
              <div className="anime-magi-center-label">
                <div className="anime-magi-word">MAGI</div>
                <div className="anime-magi-sub">
                  {snapshot.approvals.some((a) => a.status === 'PENDING')
                    ? 'APPROVAL REQUIRED'
                    : snapshot.agents.some((a) => a.isExecuting)
                      ? 'ACTIVE EXECUTION'
                      : 'CONSENSUS READY'}
                </div>
              </div>

              {/* The 3 Beveled Anime Blocks: BALTHASAR • 2 (Top), CASPER • 3 (Left), MELCHIOR • 1 (Right) */}
              {snapshot.agents.map((agent) => {
                const isWorking = agent.isExecuting;
                const quotaClass =
                  agent.quotaState === 'QUOTA_WARNING'
                    ? 'quota-warning'
                    : agent.quotaState === 'DEPLETED'
                      ? 'quota-depleted'
                      : isWorking
                        ? 'agent-running'
                        : '';
                const connBadge =
                  agent.connection === 'READY'
                    ? 'badge-ok'
                    : agent.connection === 'HANDOFF_ONLY'
                      ? 'badge-warn'
                      : 'badge-err';
                const polyClass =
                  agent.id === 'BALTHASAR'
                    ? 'magi-poly-balthasar'
                    : agent.id === 'CASPER'
                      ? 'magi-poly-casper'
                      : 'magi-poly-melchior';

                return (
                  <div key={agent.id} className={`magi-poly-wrap ${polyClass} ${quotaClass}`}>
                    <div className="magi-poly-inner">
                      <div className="agent-top poly-top-safe">
                        <span className="agent-name">
                          {agent.id} • {agent.id === 'BALTHASAR' ? '2' : agent.id === 'CASPER' ? '3' : '1'} (R
                          {agent.rank})
                        </span>
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                          {isWorking && <span className="badge badge-warn">ACTIVE</span>}
                          <span className={`badge ${connBadge}`}>{agent.connection}</span>
                          <span className="badge badge-na">{agent.quotaState}</span>
                        </div>
                      </div>
                      <div className="poly-top-safe" style={{ fontSize: 11, color: '#cfe9f7' }}>
                        {agent.role}
                      </div>
                      <div className="mono-sm" style={{ color: '#9fc5d8' }}>
                        TASK: {agent.activeTaskId ? `${agent.activeTaskId} — ${agent.activeTaskTitle}` : 'IDLE'}
                      </div>
                      <div className="mono-sm poly-bottom-safe" style={{ color: '#83adc2' }}>
                        BIN: {agent.binary?.version ?? (agent.binary?.found ? 'Installed' : 'Not resolved')} ·{' '}
                        {agent.quotaDetail}
                      </div>
                    </div>
                  </div>
                );
              })}
            </section>

            {/* Bottom Left: Prompts, Approvals & Task Board */}
            <section className="panel">
              <div className="panel-header">
                <span>Prompts, Approvals &amp; Task Queue</span>
                <span>{snapshot.tasks.length} TASKS</span>
              </div>
              <div className="panel-body">
                {snapshot.prompts.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span className="mono-sm" style={{ color: 'var(--amber)' }}>
                        OBJECTIVE PROMPTS ({snapshot.prompts.length})
                      </span>
                      {!confirmClearMem ? (
                        <button type="button" className="filter-btn" onClick={() => setConfirmClearMem(true)}>
                          Clear Memory
                        </button>
                      ) : (
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="filter-btn btn-danger"
                            onClick={() => {
                              setConfirmClearMem(false);
                              void window.magiApi?.clearProjectMemory().then((next) => {
                                setSnapshot(next);
                                setStatusBanner('Cleared project prompts & approvals.');
                              });
                            }}
                          >
                            Confirm Clear
                          </button>
                          <button type="button" className="filter-btn" onClick={() => setConfirmClearMem(false)}>
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                    {snapshot.prompts.slice(0, 3).map((p) => (
                      <div key={p.id} className="row-item">
                        <div className="row-head">
                          <span style={{ color: 'var(--amber)' }}>{p.id}</span>
                          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                            <span className="badge badge-warn">{p.status}</span>
                            {p.status === 'AWAITING_PLAN' && (
                              <button
                                type="button"
                                className="filter-btn"
                                onClick={() => void handleOpenPlanModal(p.id)}
                              >
                                Plan Handoff
                              </button>
                            )}
                            <button
                              type="button"
                              className="filter-btn"
                              title="Copy handoff packet and open Google Antigravity on active project"
                              onClick={() =>
                                void window.magiApi
                                  ?.openAntigravity(p.id)
                                  .then((res) => setStatusBanner(res.note))
                              }
                            >
                              Open Antigravity
                            </button>
                            <button
                              type="button"
                              className="filter-btn"
                              disabled={Boolean(runningCasperId)}
                              title="Run prompt in OpenCode CLI (auto-starts server if stopped)"
                              onClick={() => void triggerCasperRun(p.id, p.improvedPrompt ?? p.originalPrompt, 'plan')}
                            >
                              {runningCasperId === p.id ? 'CASPER Running...' : 'Run CASPER'}
                            </button>
                            <button
                              type="button"
                              className="filter-btn"
                              disabled={Boolean(runningMelchiorId)}
                              title="Run prompt in Codex CLI (workspace-write)"
                              onClick={() => void triggerMelchiorRun(p.id, p.improvedPrompt ?? p.originalPrompt)}
                            >
                              {runningMelchiorId === p.id ? 'MELCHIOR Running...' : 'Run MELCHIOR'}
                            </button>
                          </div>
                        </div>
                        <div style={{ fontSize: 12 }}>{p.originalPrompt}</div>
                        {p.improvedPrompt && (
                          <div className="mono-sm" style={{ color: 'var(--ok-green)' }}>
                            IMPROVED: {p.improvedPrompt}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

            {snapshot.approvals.some((a) => a.status === 'PENDING') && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div className="mono-sm" style={{ color: 'var(--crimson-bright)' }}>
                  PENDING APPROVAL GATE
                </div>
                {snapshot.approvals
                  .filter((a) => a.status === 'PENDING')
                  .map((apr) => (
                    <div key={apr.id} className="row-item" style={{ borderColor: 'var(--crimson-bright)' }}>
                      <div className="row-head">
                        <span>
                          {apr.agent} · {apr.kind} [{apr.taskId}]
                        </span>
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="filter-btn"
                            onClick={() =>
                              void window.magiApi?.resolveApproval(apr.id, 'APPROVED').then(setSnapshot)
                            }
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            className="filter-btn btn-danger"
                            onClick={() =>
                              void window.magiApi?.resolveApproval(apr.id, 'DECLINED').then(setSnapshot)
                            }
                          >
                            Decline
                          </button>
                        </div>
                      </div>
                      <div style={{ fontSize: 12 }}>{apr.summary}</div>
                    </div>
                  ))}
              </div>
            )}

            <div className="mono-sm" style={{ color: 'var(--amber)', marginTop: 4 }}>
              HUB TASK QUEUE (CLICK TO INSPECT)
            </div>
            {snapshot.tasks.map((task) => (
              <div
                key={task.id}
                className="row-item"
                style={{ cursor: 'pointer' }}
                onClick={() => setInspectedTask(task)}
              >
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
              <div className="meter-track">
                <div
                  className={`meter-fill ${(snapshot.telemetry.cpuPercent ?? 0) > 85 ? 'high' : ''}`}
                  style={{ width: `${Math.min(100, snapshot.telemetry.cpuPercent ?? 0)}%` }}
                />
              </div>

              <div className="row-head">
                <span>LOCAL RAM</span>
                <span style={{ color: 'var(--amber)' }}>
                  {formatGiB(snapshot.telemetry.ramUsedBytes)} / {formatGiB(snapshot.telemetry.ramTotalBytes)} (
                  {snapshot.telemetry.ramPercent}%)
                </span>
              </div>
              <div className="meter-track">
                <div
                  className={`meter-fill ${snapshot.telemetry.ramPercent > 85 ? 'high' : ''}`}
                  style={{ width: `${Math.min(100, snapshot.telemetry.ramPercent)}%` }}
                />
              </div>

              <div className="row-head">
                <span>GPU / VRAM</span>
                <span className={`badge ${snapshot.telemetry.gpus.length > 0 ? 'badge-ok' : 'badge-na'}`}>
                  {snapshot.telemetry.gpus.length > 0
                    ? `${snapshot.telemetry.gpus.length} ADAPTERS`
                    : 'N/A (AWAITING HELPER)'}
                </span>
              </div>
              {snapshot.telemetry.gpus.map((gpu) => (
                <div key={gpu.name} className="mono-sm">
                  {gpu.kind.toUpperCase()} · {gpu.name}: {gpu.utilPercent !== null ? `${gpu.utilPercent}%` : 'N/A'} ·{' '}
                  {gpu.vramUsedBytes !== null ? formatGiB(gpu.vramUsedBytes) : 'N/A'} /{' '}
                  {gpu.vramTotalBytes !== null ? formatGiB(gpu.vramTotalBytes) : 'N/A'}
                </div>
              ))}
              <div className="row-head" style={{ marginTop: 4 }}>
                <span>GIT ISOLATION</span>
                <span className={`badge ${snapshot.git.isGitRepo ? 'badge-ok' : 'badge-warn'}`}>
                  {snapshot.git.isGitRepo
                    ? `${snapshot.git.currentBranch ?? 'HEAD'} · ${snapshot.git.worktreeCount} WT · ${snapshot.git.dirtyCount} MOD`
                    : 'NOT INITIALIZED'}
                </span>
              </div>
              {snapshot.git.recentCommits.length > 0 && (
                <div className="mono-sm" style={{ marginTop: 2 }}>
                  LAST COMMIT: {snapshot.git.recentCommits[0]}
                </div>
              )}
              {snapshot.git.changedFiles.length > 0 && (
                <div className="mono-sm">
                  CHANGED ({snapshot.git.changedFiles.length}): {snapshot.git.changedFiles.slice(0, 4).join(', ')}
                </div>
              )}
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
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button
                      type="button"
                      className="filter-btn"
                      onClick={() =>
                        void window.magiApi
                          ?.readHubReport(rep.fullPath)
                          .then((content) => setReportModal({ title: `${rep.agent} // ${rep.fileName}`, content }))
                      }
                    >
                      Read
                    </button>
                    <button
                      type="button"
                      className="filter-btn"
                      onClick={() => void window.magiApi?.openPath(rep.fullPath)}
                    >
                      Open
                    </button>
                  </div>
                </div>
                <div className="mono-sm">{(rep.sizeBytes / 1024).toFixed(1)} KB</div>
              </div>
            ))}

            <div className="mono-sm" style={{ color: 'var(--amber)' }}>
              AUDIT LOG ({snapshot.auditLog.length})
            </div>
            {snapshot.auditLog.slice(0, 6).map((entry) => (
              <div key={entry.id} className="row-item">
                <div className="row-head">
                  <span style={{ color: 'var(--amber)' }}>
                    {entry.actor} · {entry.action}
                  </span>
                  <span className="mono-sm">{new Date(entry.ts).toLocaleTimeString()}</span>
                </div>
                <div className="mono-sm">{entry.detail}</div>
              </div>
            ))}
          </div>
        </section>
      </main>

      {/* Bottom Subtle & Spacious Prompt Console Bar */}
      <form className="anime-prompt-dock" onSubmit={handleSubmitPrompt}>
        <div className="anime-dock-row" style={{ alignItems: 'center' }}>
          <span className="anime-dock-label" style={{ paddingTop: 0 }}>
            access code:
          </span>
          <span className="mono-sm" style={{ color: 'rgba(255, 154, 31, 0.72)' }}>
            **************** · HUB: {snapshot.hubRoot} · SQLITE/WAL: {snapshot.dbHealth.toUpperCase()} · Enter to submit
            (Shift+Enter for new line)
          </span>
        </div>
        <div className="anime-dock-row">
          <label htmlFor="magi-question-input" className="anime-dock-label">
            question:
          </label>
          <textarea
            id="magi-question-input"
            rows={2}
            className="anime-dock-input"
            placeholder="Describe what you want to build or change..."
            value={promptInput}
            onChange={(e) => setPromptInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && promptInput.trim()) {
                e.preventDefault();
                void handleSubmitPrompt(e as unknown as React.FormEvent);
              }
            }}
          />
          <button type="submit" style={{ alignSelf: 'stretch', minWidth: 132 }} disabled={!promptInput.trim()}>
            Submit Objective
          </button>
        </div>
      </form>
      </>
      )}

      <footer className="status-bar">
        <span>STATUS: {statusBanner}</span>
        <span>
          DB: {snapshot.dbHealth.toUpperCase()} · MCP: {snapshot.mcpHub.running ? snapshot.mcpHub.url : 'OFFLINE'} · CODE: 707
        </span>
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

      {planModalPromptId && (
        <div className="modal-backdrop">
          <form className="modal-card" style={{ width: 640 }} onSubmit={handleApplyPlan}>
            <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--amber)', fontWeight: 700 }}>
              BALTHASAR PLAN HANDOFF // {planModalPromptId}
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className="mono-sm">1. Copy this packet to Antigravity (BALTHASAR):</span>
              <button
                type="button"
                className="filter-btn"
                onClick={() => {
                  void navigator.clipboard?.writeText(handoffPacket);
                  setStatusBanner('Copied BALTHASAR planning packet to clipboard.');
                }}
              >
                Copy Packet
              </button>
            </div>
            <textarea readOnly value={handoffPacket} style={{ minHeight: 120 }} />
            <div className="mono-sm">2. Paste BALTHASAR&apos;s JSON plan below to validate &amp; publish tasks:</div>
            <textarea
              placeholder='{"improvedPrompt":"...","tasks":[...]}'
              value={planJsonInput}
              onChange={(e) => setPlanJsonInput(e.target.value)}
              style={{ minHeight: 130 }}
              required
            />
            {planErrors.length > 0 && (
              <div className="mono-sm" style={{ color: 'var(--crimson-bright)' }}>
                {planErrors.join(' | ')}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={() => setPlanModalPromptId(null)}>
                Close
              </button>
              <button type="submit">Validate &amp; Approve Plan</button>
            </div>
          </form>
        </div>
      )}
      {inspectedTask && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ width: 560 }}>
            <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--amber)', fontWeight: 700 }}>
              {inspectedTask.id} // {inspectedTask.assignedAgent} ({inspectedTask.status})
            </div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>{inspectedTask.title}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{inspectedTask.description}</div>
            <div className="mono-sm">
              DEPENDENCIES: {inspectedTask.dependencies.length ? inspectedTask.dependencies.join(', ') : 'None'}
            </div>
            <div className="mono-sm">
              REQUIRED FILES: {inspectedTask.requiredFiles.length ? inspectedTask.requiredFiles.join(', ') : 'None'}
            </div>
            <div className="mono-sm">ACCEPTANCE CRITERIA:</div>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
              {inspectedTask.acceptanceCriteria.map((c, i) => (
                <li key={i}>{c}</li>
              ))}
            </ul>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 4 }}>
              <span className="mono-sm">ASSIGN:</span>
              <select
                value={inspectedTask.assignedAgent}
                onChange={(e) => {
                  const assignedAgent = e.target.value;
                  void window.magiApi?.updateHubTask(inspectedTask.id, { assignedAgent }).then((next) => {
                    setSnapshot(next);
                    setInspectedTask({ ...inspectedTask, assignedAgent });
                  });
                }}
              >
                <option value="BALTHASAR">BALTHASAR</option>
                <option value="CASPER">CASPER</option>
                <option value="MELCHIOR">MELCHIOR</option>
              </select>
              <span className="mono-sm">STATUS:</span>
              <select
                value={inspectedTask.status}
                onChange={(e) => {
                  const status = e.target.value;
                  void window.magiApi?.updateHubTask(inspectedTask.id, { status }).then((next) => {
                    setSnapshot(next);
                    setInspectedTask({ ...inspectedTask, status });
                  });
                }}
              >
                <option value="Pending">Pending</option>
                <option value="Ready">Ready</option>
                <option value="Assigned">Assigned</option>
                <option value="Running">Running</option>
                <option value="ReviewRequired">ReviewRequired</option>
                <option value="Completed">Completed</option>
                <option value="Failed">Failed</option>
              </select>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ display: 'flex', gap: 6 }}>
                {inspectedTask.assignedAgent === 'CASPER' && (
                  <button
                    type="button"
                    disabled={Boolean(runningCasperId)}
                    onClick={() =>
                      void triggerCasperRun(
                        inspectedTask.id,
                        `${inspectedTask.title}\n\n${inspectedTask.description}`,
                        'build'
                      )
                    }
                  >
                    {runningCasperId === inspectedTask.id ? 'Running CASPER...' : 'Run CASPER'}
                  </button>
                )}
                {inspectedTask.assignedAgent === 'MELCHIOR' && (
                  <button
                    type="button"
                    disabled={Boolean(runningMelchiorId)}
                    onClick={() =>
                      void triggerMelchiorRun(
                        inspectedTask.id,
                        `${inspectedTask.title}\n\n${inspectedTask.description}`
                      )
                    }
                  >
                    {runningMelchiorId === inspectedTask.id ? 'Running MELCHIOR...' : 'Run MELCHIOR'}
                  </button>
                )}
                {inspectedTask.assignedAgent === 'BALTHASAR' && (
                  <button
                    type="button"
                    onClick={() =>
                      void window.magiApi?.openAntigravity().then((res) => setStatusBanner(res.note))
                    }
                  >
                    Open Antigravity
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    void window.magiApi
                      ?.getTaskContextSlice(inspectedTask.id)
                      .then((slice) => setContextPreview(slice))
                  }
                >
                  Context Slice
                </button>
                {snapshot.git.isGitRepo &&
                (inspectedTask.assignedAgent === 'MELCHIOR' || inspectedTask.assignedAgent === 'CASPER') && (
                  <button
                    type="button"
                    onClick={() => {
                      const agent = inspectedTask.assignedAgent === 'CASPER' ? 'casper' : 'melchior';
                      void window.magiApi?.requestTaskWorktree(inspectedTask.id, agent).then((next) => {
                        setSnapshot(next);
                        setInspectedTask(null);
                        setStatusBanner(`Worktree request queued in Approval Gate for ${inspectedTask.id}.`);
                      });
                    }}
                  >
                    Request Worktree
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => {
                  setInspectedTask(null);
                  setContextPreview(null);
                }}
              >
                Close
              </button>
            </div>
            {contextPreview && (
              <textarea readOnly value={contextPreview} style={{ minHeight: 110, fontSize: 11, marginTop: 6 }} />
            )}
          </div>
        </div>
      )}

      {reportModal && (
        <div className="modal-backdrop">
          <div className="modal-card" style={{ width: 720, maxHeight: '82vh' }}>
            <div style={{ fontFamily: 'var(--font-mono)', color: 'var(--amber)', fontWeight: 700 }}>
              {reportModal.title}
            </div>
            <textarea
              readOnly
              value={reportModal.content}
              style={{ minHeight: 380, flex: 1, fontSize: 12, lineHeight: 1.45 }}
            />
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setReportModal(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
