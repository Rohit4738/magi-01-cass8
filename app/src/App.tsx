import { useEffect, useMemo, useState } from 'react';
import type { AgentId, HubTask, MagiSettings, MagiSnapshot } from '../electron/types';
import { NervBootSplash } from './components/NervBootSplash';
import { ApprovalActionCard, RequestsAndCommandsPanel } from './components/RequestsAndCommandsPanel';
import { SettingsAndGuide } from './components/SettingsAndGuide';

declare global {
  interface Window {
    magiApi?: {
      getSnapshot: () => Promise<MagiSnapshot>;
      refresh: () => Promise<MagiSnapshot>;
      createProject: (name: string, rootPath: string) => Promise<MagiSnapshot>;
      selectProject: (projectId: string) => Promise<MagiSnapshot>;
      submitPrompt: (originalPrompt: string) => Promise<MagiSnapshot>;
      planPrompt: (promptId: string) => Promise<MagiSnapshot>;
      approveAndRunPlan: (promptId: string) => Promise<MagiSnapshot>;
      submitFeedback: (promptId: string, feedback: string, taskId?: string | null) => Promise<MagiSnapshot>;
      freeIdleRam: () => Promise<MagiSnapshot>;
      getBalthasarPacket: (promptId: string) => Promise<string>;
      applyBalthasarPlan: (
        promptId: string,
        rawJson: string
      ) => Promise<{ ok: boolean; errors: string[]; snapshot?: MagiSnapshot }>;
      resolveApproval: (
        approvalId: string,
        decision: 'APPROVED' | 'DECLINED' | 'FEEDBACK',
        feedback?: string
      ) => Promise<MagiSnapshot>;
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
      runBalthasarPrompt: (
        title: string,
        prompt: string,
        mode?: 'plan' | 'auto' | 'accept-edits'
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
  const [runningBalthasarId, setRunningBalthasarId] = useState<string | null>(null);
  const [rightTab, setRightTab] = useState<'commands' | 'telemetry' | 'reports' | 'tools'>('commands');
  const [centerTab, setCenterTab] = useState<'comms' | 'requests'>('comms');
  const [showPipelineFeedback, setShowPipelineFeedback] = useState(false);
  const [pipelineFeedbackInput, setPipelineFeedbackInput] = useState('');
  const [lastAutoOpenedReport, setLastAutoOpenedReport] = useState<string | null>(null);
  const [reportModal, setReportModal] = useState<{ title: string; content: string } | null>(null);
  const [confirmClearMem, setConfirmClearMem] = useState(false);
  const [contextPreview, setContextPreview] = useState<string | null>(null);
  const [togglingMcp, setTogglingMcp] = useState(false);
  const [booting, setBooting] = useState(true);
  const [bootChecked, setBootChecked] = useState(false);
  const [activeView, setActiveView] = useState<'command' | 'requests' | 'settings'>('command');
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

  useEffect(() => {
    const finalPath = snapshot?.pipeline?.finalReportPath;
    if (
      snapshot?.pipeline?.stage === 'COMPLETED' &&
      finalPath &&
      finalPath !== lastAutoOpenedReport &&
      window.magiApi
    ) {
      setLastAutoOpenedReport(finalPath);
      void window.magiApi.readHubReport(finalPath).then((content) => {
        setReportModal({ title: `MAGI FINAL REPORT // ${snapshot.pipeline.promptId ?? ''}`, content });
      });
    }
  }, [snapshot?.pipeline?.stage, snapshot?.pipeline?.finalReportPath]);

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
    const text = promptInput.trim();
    setPromptInput('');
    setStatusBanner('Prompt saved to SQLite — BALTHASAR auto-planning started...');
    const next = await window.magiApi.submitPrompt(text);
    setSnapshot(next);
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

  async function triggerBalthasarRun(id: string, prompt: string, mode: 'plan' | 'auto' = 'plan') {
    if (!window.magiApi || runningBalthasarId) return;
    setRunningBalthasarId(id);
    setStatusBanner(`Running ${id} in BALTHASAR (agy ${mode} mode)...`);
    try {
      const res = await window.magiApi.runBalthasarPrompt(id, prompt, mode);
      setSnapshot(res.snapshot);
      if (res.ok) {
        setStatusBanner(`BALTHASAR completed ${id}${res.reportPath ? ' · report saved to hub' : ''}.`);
        if (res.outputText) {
          setReportModal({ title: `BALTHASAR-2 Output // ${id}`, content: res.outputText });
        }
      } else {
        setStatusBanner(`BALTHASAR run error: ${res.error ?? 'failed'}`);
      }
    } catch (err) {
      setStatusBanner(`BALTHASAR error: ${err instanceof Error ? err.message : 'failed'}`);
    } finally {
      setRunningBalthasarId(null);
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
            <div style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.06em' }}>
              MULTI-AGENT GENERATIVE INTELLIGENCE
            </div>
            <div className="magi-subtitle">
              HUB: {snapshot.hubRoot} · RAM: {snapshot.appRamMb} MB · SQLITE WAL
            </div>
          </div>
        </div>

        <div className="header-controls">
          <button
            type="button"
            className={`btn-nav ${activeView === 'command' ? 'active' : ''}`}
            onClick={() => setActiveView('command')}
          >
            Command
          </button>
          <button
            type="button"
            className={`btn-nav ${activeView === 'requests' ? 'active' : ''}`}
            onClick={() => setActiveView('requests')}
          >
            Requests &amp; Commands
            {snapshot.approvals.some((a) => a.status === 'PENDING')
              ? ` (${snapshot.approvals.filter((a) => a.status === 'PENDING').length})`
              : ''}
          </button>
          <button
            type="button"
            className={`btn-nav ${activeView === 'settings' ? 'active' : ''}`}
            onClick={() => setActiveView('settings')}
          >
            Settings &amp; Guide
          </button>
          <div className="header-divider" />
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
            + Attach
          </button>
          <div className="header-divider" />
          <button type="button" onClick={handleRefresh} title="Scan binaries and refresh quota">
            Scan
          </button>
          <button type="button" disabled={togglingOpenCode} onClick={() => void handleToggleOpenCode()}>
            {snapshot.openCodeRunning ? 'Stop CASPER' : 'Start CASPER'}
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
            {snapshot.mcpHub.running ? `MCP :${snapshot.mcpHub.port}` : 'Start MCP'}
          </button>
          <button
            type="button"
            title="Unload idle OpenCode & CLI workers to free ~1 GB RAM"
            onClick={() =>
              void window.magiApi?.freeIdleRam().then((next) => {
                setSnapshot(next);
                setStatusBanner(`Idle agents unloaded — MAGI app RAM: ${next.appRamMb} MB`);
              })
            }
          >
            Free RAM
          </button>
          <button type="button" className="btn-danger" onClick={handleStopAll}>
            STOP ALL
          </button>
        </div>
      </header>

      {activeView === 'requests' ? (
        <RequestsAndCommandsPanel
          snapshot={snapshot}
          onResolveApproval={(approvalId, decision, feedback) =>
            void window.magiApi
              ?.resolveApproval(approvalId, decision, feedback)
              .then((next) => {
                setSnapshot(next);
                setStatusBanner(`Request ${approvalId} -> ${decision}`);
              })
          }
          onSubmitFeedback={(promptId, feedback) => {
            setStatusBanner(`Sending direction to BALTHASAR for ${promptId}...`);
            void window.magiApi?.submitFeedback(promptId, feedback).then(setSnapshot);
          }}
        />
      ) : activeView === 'settings' ? (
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
            {/* Top Centerpiece: Clean Unclipped MAGI Triangle (default) or Optional Anime Polygon Mode */}
            <section
              className={`anime-magi-frame ${
                snapshot.settings.layoutMode === 'anime' ? 'mode-anime' : 'mode-triangle'
              }`}
            >
              {(() => {
                const hasAlert = snapshot.agents.some(
                  (a) => a.quotaState === 'QUOTA_WARNING' || a.quotaState === 'DEPLETED'
                );
                const busActive = snapshot.pipeline?.active || snapshot.agents.some((a) => a.isExecuting);
                const linkCls = hasAlert ? 'alert' : busActive ? 'active-bus' : '';
                return (
                  <svg
                    className="anime-connectors"
                    viewBox="0 0 1000 300"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                  >
                    <line x1="220" y1="205" x2="430" y2="85" className={`anime-link-bar ${linkCls}`} />
                    <line x1="780" y1="205" x2="570" y2="85" className={`anime-link-bar ${linkCls}`} />
                    <line x1="220" y1="225" x2="780" y2="225" className={`anime-link-bar ${linkCls}`} />
                  </svg>
                );
              })()}

              {/* Top-Left Header & Telemetry (above CASPER • 3) */}
              <div className="anime-side-meta" style={{ gridColumn: '1 / 2', gridRow: '1 / 2' }}>
                <div className="anime-kanji-bar">
                  <span>質 問</span>
                  <span className="anime-kanji-sub">INQUIRY</span>
                </div>
                <div className="anime-code-readout">
                  <div className="anime-code-big">CODE: 707</div>
                  <div>FILE: MAGI_SYS · MODE: {snapshot.pipeline?.stage ?? 'IDLE'}</div>
                  <div>EX_MODE: {snapshot.openCodeRunning || snapshot.pipeline?.active ? 'LIVE' : 'STANDBY'} · PRIORITY: AAA</div>
                </div>
              </div>

              {/* Top-Right Header & Info + Layout Toggle (above MELCHIOR • 1) */}
              <div className="anime-side-meta" style={{ gridColumn: '3 / 4', gridRow: '1 / 2' }}>
                <div className="anime-kanji-bar">
                  <span className="anime-kanji-sub">RESOLUTION</span>
                  <span>解 決</span>
                </div>
                <div className="anime-info-box">
                  <span>情 報 · {snapshot.agents.filter((a) => a.connection !== 'MISSING').length}/3</span>
                  <button
                    type="button"
                    className="filter-btn"
                    title="Switch between Clean Triangle and Anime Polygon cards"
                    onClick={() => {
                      const nextMode = snapshot.settings.layoutMode === 'anime' ? 'triangle' : 'anime';
                      void window.magiApi
                        ?.saveSettings({ layoutMode: nextMode })
                        .then((snap) => setSnapshot(snap));
                    }}
                  >
                    {snapshot.settings.layoutMode === 'anime' ? 'ANIME' : 'TRIANGLE'}
                  </button>
                </div>
              </div>

              {/* Center MAGI Readout inside the triangle gap */}
              <div className="anime-magi-center-label">
                <div className="anime-magi-word">MAGI</div>
                <div className="anime-magi-sub">
                  {snapshot.approvals.some((a) => a.status === 'PENDING')
                    ? 'APPROVAL REQUIRED'
                    : snapshot.pipeline?.active
                      ? snapshot.pipeline.stage
                      : snapshot.agents.some((a) => a.isExecuting)
                        ? 'ACTIVE EXECUTION'
                        : 'CONSENSUS READY'}
                </div>
              </div>

              {/* The 3 MAGI Units: BALTHASAR • 2 (Top), CASPER • 3 (Left), MELCHIOR • 1 (Right) */}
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
                      <div className="poly-top-safe unit-meta-line" style={{ fontSize: 11, color: '#cfe9f7' }} title={agent.role}>
                        {agent.role}
                      </div>
                      <div
                        className="mono-sm unit-meta-line"
                        style={{ color: '#9fc5d8' }}
                        title={agent.activeTaskTitle ?? 'IDLE'}
                      >
                        TASK: {agent.activeTaskId ? `${agent.activeTaskId} — ${agent.activeTaskTitle}` : 'IDLE'}
                      </div>
                      <div
                        className="mono-sm poly-bottom-safe unit-meta-line"
                        style={{ color: '#83adc2' }}
                        title={`${agent.binary?.version ?? ''} · ${agent.quotaDetail}`}
                      >
                        BIN: {agent.binary?.version ?? (agent.binary?.found ? 'Installed' : 'Not resolved')} ·{' '}
                        {agent.quotaDetail}
                      </div>
                    </div>
                  </div>
                );
              })}
            </section>

            {/* Autonomous Orchestration Status & One-Click Approval Strip */}
            {(() => {
              const pipe = snapshot.pipeline;
              const plannedPrompt = snapshot.prompts.find((p) => p.status === 'PLANNED');
              const actionPromptId = pipe?.promptId ?? plannedPrompt?.id ?? null;
              const canApprove =
                (pipe?.stage === 'AWAITING_PLAN_APPROVAL' || Boolean(plannedPrompt)) && !pipe?.active && actionPromptId;

              return (
                <section
                  className={`magi-pipeline-strip ${
                    pipe?.active
                      ? 'active'
                      : pipe?.stage === 'COMPLETED'
                        ? 'completed'
                        : pipe?.stage === 'FAILED'
                          ? 'failed'
                          : ''
                  }`}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', minWidth: 0, flex: 1 }}>
                    <span className={`badge ${pipe?.stage === 'COMPLETED' ? 'badge-ok' : pipe?.stage === 'FAILED' ? 'badge-err' : 'badge-warn'}`}>
                      PIPELINE: {pipe?.stage ?? 'IDLE'}
                    </span>
                    {pipe?.plannerUsed && <span className="badge badge-na">{pipe.plannerUsed}</span>}
                    {pipe && pipe.totalTasks > 0 && (
                      <span className="mono-sm" style={{ color: 'var(--amber)' }}>
                        TASKS {pipe.completedTasks}/{pipe.totalTasks}
                        {pipe.reviewCycle > 0 ? ` · REVIEW CYCLE ${pipe.reviewCycle}` : ''}
                      </span>
                    )}
                    <span className="mono-sm unit-meta-line" style={{ color: 'var(--text-main)' }} title={pipe?.detail}>
                      {pipe?.detail ?? 'Submit a prompt below — MAGI auto-plans and coordinates MELCHIOR & CASPER.'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexShrink: 0 }}>
                      {canApprove && (
                        <button
                          type="button"
                          className="btn-primary-cta"
                          onClick={() => {
                            setStatusBanner(`Approved ${actionPromptId} — running MELCHIOR & CASPER to completion...`);
                            void window.magiApi?.approveAndRunPlan(actionPromptId).then(setSnapshot);
                          }}
                        >
                          ✓ Accept &amp; Auto-Finish ({actionPromptId})
                        </button>
                      )}
                      {actionPromptId && !pipe?.active && (
                        <button
                          type="button"
                          onClick={() => setShowPipelineFeedback((v) => !v)}
                        >
                          ✎ {showPipelineFeedback ? 'Close Note' : 'Say Something Else'}
                        </button>
                      )}
                      {pipe?.finalReportPath && (
                        <button
                          type="button"
                          onClick={() =>
                            void window.magiApi
                              ?.readHubReport(pipe.finalReportPath!)
                              .then((content) =>
                                setReportModal({ title: `MAGI FINAL REPORT // ${pipe.promptId ?? ''}`, content })
                              )
                          }
                        >
                          ★ Final Report
                        </button>
                      )}
                      {pipe?.active && (
                        <button type="button" className="btn-danger" onClick={handleStopAll}>
                          ■ Stop Pipeline
                        </button>
                      )}
                    </div>
                    {showPipelineFeedback && actionPromptId && !pipe?.active && (
                      <form
                        style={{ display: 'flex', gap: 8, width: '100%', paddingTop: 4 }}
                        onSubmit={(e) => {
                          e.preventDefault();
                          if (!pipelineFeedbackInput.trim()) return;
                          const msg = pipelineFeedbackInput.trim();
                          setPipelineFeedbackInput('');
                          setShowPipelineFeedback(false);
                          setStatusBanner(`Redirecting ${actionPromptId} with your instructions...`);
                          void window.magiApi?.submitFeedback(actionPromptId, msg).then(setSnapshot);
                        }}
                      >
                        <input
                          style={{ flex: 1 }}
                          placeholder="Tell BALTHASAR what to change, reject, or do differently..."
                          value={pipelineFeedbackInput}
                          onChange={(e) => setPipelineFeedbackInput(e.target.value)}
                        />
                        <button type="submit" className="btn-amber-cta" disabled={!pipelineFeedbackInput.trim()}>
                          Send Feedback
                        </button>
                      </form>
                    )}
                  </section>
              );
            })()}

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
                          <div style={{ display: 'flex', gap: 5, alignItems: 'center', flexWrap: 'wrap' }}>
                            <span
                              className={`badge ${
                                p.status === 'COMPLETED'
                                  ? 'badge-ok'
                                  : p.status === 'FAILED'
                                    ? 'badge-err'
                                    : 'badge-warn'
                              }`}
                            >
                              {p.status}
                            </span>
                            {p.status === 'PLANNED' && !snapshot.pipeline?.active && (
                              <button
                                type="button"
                                className="filter-btn btn-primary-cta"
                                onClick={() => {
                                  setStatusBanner(`Starting autonomous execution for ${p.id}...`);
                                  void window.magiApi?.approveAndRunPlan(p.id).then(setSnapshot);
                                }}
                              >
                                ✓ Approve &amp; Auto-Finish
                              </button>
                            )}
                            {(p.status === 'AWAITING_PLAN' ||
                              p.status === 'PLANNING' ||
                              p.status === 'PLANNED' ||
                              p.status === 'FAILED') &&
                              !snapshot.pipeline?.active && (
                                <button
                                  type="button"
                                  className="filter-btn"
                                  onClick={() => {
                                    setStatusBanner(`Auto-planning ${p.id} with BALTHASAR...`);
                                    void window.magiApi?.planPrompt(p.id).then(setSnapshot);
                                  }}
                                >
                                  {p.status === 'PLANNED' ? 'Re-Plan' : 'Auto-Plan'}
                                </button>
                              )}
                            {p.status !== 'COMPLETED' && (
                              <button
                                type="button"
                                className="filter-btn"
                                onClick={() => void handleOpenPlanModal(p.id)}
                              >
                                Plan JSON
                              </button>
                            )}
                            <button
                              type="button"
                              className="filter-btn"
                              disabled={Boolean(runningBalthasarId) || Boolean(snapshot.pipeline?.active)}
                              title="Run prompt directly in BALTHASAR (agy CLI)"
                              onClick={() => void triggerBalthasarRun(p.id, p.improvedPrompt ?? p.originalPrompt, 'plan')}
                            >
                              {runningBalthasarId === p.id ? 'AGY Running...' : 'Run AGY'}
                            </button>
                            <button
                              type="button"
                              className="filter-btn"
                              disabled={Boolean(runningCasperId) || Boolean(snapshot.pipeline?.active)}
                              title="Run prompt in OpenCode CLI"
                              onClick={() => void triggerCasperRun(p.id, p.improvedPrompt ?? p.originalPrompt, 'plan')}
                            >
                              {runningCasperId === p.id ? 'CASPER...' : 'CASPER'}
                            </button>
                            <button
                              type="button"
                              className="filter-btn"
                              disabled={Boolean(runningMelchiorId) || Boolean(snapshot.pipeline?.active)}
                              title="Run prompt in Codex CLI"
                              onClick={() => void triggerMelchiorRun(p.id, p.improvedPrompt ?? p.originalPrompt)}
                            >
                              {runningMelchiorId === p.id ? 'MELCHIOR...' : 'MELCHIOR'}
                            </button>
                            <button
                              type="button"
                              className="filter-btn"
                              title="Copy handoff packet and open Google Antigravity window"
                              onClick={() =>
                                void window.magiApi
                                  ?.openAntigravity(p.id)
                                  .then((res) => setStatusBanner(res.note))
                              }
                            >
                              Open App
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
                <div className="mono-sm" style={{ color: 'var(--amber)' }}>
                  PENDING REQUESTS ({snapshot.approvals.filter((a) => a.status === 'PENDING').length})
                </div>
                {snapshot.approvals
                  .filter((a) => a.status === 'PENDING')
                  .map((apr) => (
                    <ApprovalActionCard
                      key={apr.id}
                      apr={apr}
                      disabled={Boolean(snapshot.pipeline?.active)}
                      onResolve={(approvalId, decision, feedback) =>
                        void window.magiApi
                          ?.resolveApproval(approvalId, decision, feedback)
                          .then((next) => {
                            setSnapshot(next);
                            setStatusBanner(`Request ${approvalId} -> ${decision}`);
                          })
                      }
                    />
                  ))}
              </div>
            )}

            <div className="mono-sm" style={{ color: 'var(--nerv-cyan)', marginTop: 4 }}>
              TASK QUEUE BY OWNER (CLICK TO INSPECT)
            </div>
            {snapshot.tasks.map((task) => {
              const isCurrent = snapshot.pipeline?.currentTaskId === task.id;
              const ownerCls =
                task.assignedAgent === 'BALTHASAR'
                  ? 'agent-balthasar'
                  : task.assignedAgent === 'CASPER'
                    ? 'agent-casper'
                    : 'agent-melchior';
              return (
                <div
                  key={task.id}
                  className={`row-item ${ownerCls} ${isCurrent ? 'pending-gate' : ''}`}
                  style={{ cursor: 'pointer' }}
                  onClick={() => setInspectedTask(task)}
                >
                  <div className="row-head">
                    <span style={{ fontWeight: 700 }}>
                      <span className="mono-sm" style={{ color: 'var(--amber)' }}>
                        {task.id}
                      </span>{' '}
                      · {task.assignedAgent}
                      {task.mode ? <span className="mono-sm"> ({task.mode})</span> : ''}
                    </span>
                    <span
                      className={`badge ${
                        isCurrent
                          ? 'badge-warn'
                          : task.status === 'Completed'
                            ? 'badge-ok'
                            : task.status === 'Failed'
                              ? 'badge-err'
                              : task.status === 'ReviewRequired'
                                ? 'badge-cyan'
                                : 'badge-na'
                      }`}
                    >
                      {isCurrent ? snapshot.pipeline?.phaseActionLabel ?? task.status : task.status}
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5 }}>{task.title}</div>
                </div>
              );
            })}
          </div>
        </section>

        {/* Bottom Center: Inter-Agent Message Bus & Request Gate */}
        <section className="panel">
          <div className="panel-header">
            <div className="filter-bar">
              <button
                type="button"
                className={`filter-btn ${centerTab === 'comms' ? 'active' : ''}`}
                onClick={() => setCenterTab('comms')}
              >
                Comms Bus
              </button>
              <button
                type="button"
                className={`filter-btn ${centerTab === 'requests' ? 'active' : ''}`}
                onClick={() => setCenterTab('requests')}
              >
                Requests ({snapshot.approvals.filter((a) => a.status === 'PENDING').length})
              </button>
            </div>
            {centerTab === 'comms' && (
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
            )}
          </div>
          <div className="panel-body">
            {centerTab === 'comms' ? (
              filteredMessages.map((msg, idx) => (
                <div
                  key={`${msg.id}-${msg.sender}-${idx}`}
                  className={`row-item ${
                    msg.sender === 'BALTHASAR'
                      ? 'agent-balthasar'
                      : msg.sender === 'CASPER'
                        ? 'agent-casper'
                        : 'agent-melchior'
                  }`}
                >
                  <div className="row-head">
                    <span className="mono-sm" style={{ color: 'var(--amber)', fontWeight: 700 }}>
                      {msg.sender} → {msg.recipient} [{msg.taskId}]
                    </span>
                    <span className="badge badge-na">{msg.type}</span>
                  </div>
                  <div style={{ fontSize: 12.5 }}>{msg.summary}</div>
                  {msg.requestedAction && <div className="mono-sm">ACTION: {msg.requestedAction}</div>}
                </div>
              ))
            ) : snapshot.approvals.length === 0 ? (
              <div className="mono-sm">
                No agent permission or feedback requests yet. Use the Requests &amp; Commands tab anytime to inspect
                commands or send revision instructions.
              </div>
            ) : (
              snapshot.approvals.slice(0, 10).map((apr) => (
                <ApprovalActionCard
                  key={apr.id}
                  apr={apr}
                  disabled={Boolean(snapshot.pipeline?.active)}
                  onResolve={(approvalId, decision, feedback) =>
                    void window.magiApi
                      ?.resolveApproval(approvalId, decision, feedback)
                      .then((next) => {
                        setSnapshot(next);
                        setStatusBanner(`Request ${approvalId} -> ${decision}`);
                      })
                  }
                />
              ))
            )}
          </div>
        </section>

        {/* Bottom Right: Commands Feed, Telemetry, Reports & Toolchains */}
        <section className="panel">
          <div className="panel-header">
            <div className="filter-bar">
              <button
                type="button"
                className={`filter-btn ${rightTab === 'commands' ? 'active' : ''}`}
                onClick={() => setRightTab('commands')}
              >
                COMMANDS ({snapshot.commandLog.length})
              </button>
              <button
                type="button"
                className={`filter-btn ${rightTab === 'telemetry' ? 'active' : ''}`}
                onClick={() => setRightTab('telemetry')}
              >
                SYS ({snapshot.appRamMb}MB)
              </button>
              <button
                type="button"
                className={`filter-btn ${rightTab === 'reports' ? 'active' : ''}`}
                onClick={() => setRightTab('reports')}
              >
                REPORTS ({snapshot.reports.length})
              </button>
              <button
                type="button"
                className={`filter-btn ${rightTab === 'tools' ? 'active' : ''}`}
                onClick={() => setRightTab('tools')}
              >
                TOOLS
              </button>
            </div>
          </div>
          <div className="panel-body">
            {rightTab === 'commands' &&
              (snapshot.commandLog.length === 0 ? (
                <div className="mono-sm">
                  No CLI shell commands or file actions logged yet. Run a plan or task to watch real commands stream in.
                </div>
              ) : (
                snapshot.commandLog.slice(0, 25).map((cmd) => (
                  <div
                    key={cmd.id}
                    className={`row-item ${
                      cmd.agent === 'BALTHASAR'
                        ? 'agent-balthasar'
                        : cmd.agent === 'CASPER'
                          ? 'agent-casper'
                          : cmd.agent === 'MELCHIOR'
                            ? 'agent-melchior'
                            : ''
                    }`}
                  >
                    <div className="row-head">
                      <span className="mono-sm" style={{ fontWeight: 700, color: 'var(--nerv-cyan)' }}>
                        {cmd.agent} · {cmd.tool}
                      </span>
                      <span
                        className={`badge ${
                          cmd.status === 'DONE' || cmd.status === 'APPROVED'
                            ? 'badge-ok'
                            : cmd.status === 'ERROR' || cmd.status === 'REJECTED'
                              ? 'badge-err'
                              : 'badge-warn'
                        }`}
                      >
                        {cmd.status}
                      </span>
                    </div>
                    <div className="mono-sm" style={{ color: 'var(--text-main)' }}>
                      {cmd.command}
                    </div>
                    {cmd.detail && <div className="mono-sm">{cmd.detail}</div>}
                  </div>
                ))
              ))}
            {rightTab === 'telemetry' && (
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
                <div className="mono-sm">
                  MAGI APP RAM: <strong style={{ color: 'var(--nerv-cyan)' }}>{snapshot.appRamMb} MB</strong> · Low-RAM
                  Mode: {snapshot.settings.lowRamMode ? 'ON' : 'OFF'}
                </div>
                <div className="mono-sm">SRC: {snapshot.telemetry.source} · {snapshot.telemetry.note}</div>
              </div>
            )}

            {rightTab === 'reports' && (
              <>
                <div className="mono-sm" style={{ color: 'var(--amber)' }}>
                  HUB REPORTS ({snapshot.reports.length})
                </div>
                {snapshot.reports.length === 0 ? (
                  <div className="mono-sm">No reports recorded yet. Submit a prompt to run BALTHASAR, MELCHIOR &amp; CASPER.</div>
                ) : (
                  snapshot.reports.map((rep) => (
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
                  ))
                )}
              </>
            )}

            {rightTab === 'tools' && (
              <>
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
                  AUDIT LOG ({snapshot.auditLog.length})
                </div>
                {snapshot.auditLog.slice(0, 8).map((entry) => (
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
              </>
            )}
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
          <button
            type="submit"
            className="btn-primary-cta"
            style={{ alignSelf: 'stretch', minWidth: 150 }}
            disabled={!promptInput.trim() || Boolean(snapshot.pipeline?.active)}
          >
            {snapshot.settings.autoApprovePlans ? 'Auto-Pilot Go!' : 'Submit & Auto-Plan'}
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
