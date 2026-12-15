import { useEffect, useState } from 'react';
import type { MagiSettings, MagiSnapshot } from '../../electron/types';

interface SettingsAndGuideProps {
  snapshot: MagiSnapshot;
  onSaveSettings: (next: Partial<MagiSettings>) => Promise<void>;
  onReplayBoot: () => void;
  onBackupDb: () => void;
}

export function SettingsAndGuide({
  snapshot,
  onSaveSettings,
  onReplayBoot,
  onBackupDb
}: SettingsAndGuideProps) {
  const [form, setForm] = useState<MagiSettings>(snapshot.settings);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');

  useEffect(() => {
    setForm(snapshot.settings);
  }, [snapshot.settings]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveMsg('');
    try {
      await onSaveSettings(form);
      setSaveMsg('Settings saved to SQLite and agent detection refreshed.');
    } catch (err) {
      setSaveMsg(`Failed to save: ${err instanceof Error ? err.message : 'unknown error'}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="settings-grid">
      {/* Left: Live Persisted Settings */}
      <section className="panel">
        <div className="panel-header">
          <span>System &amp; Agent Settings</span>
          <span>SQLITE PERSISTED</span>
        </div>
        <div className="panel-body">
          <form className="settings-form" onSubmit={handleSubmit}>
            <div className="row-item">
              <label className="setting-check">
                <input
                  type="checkbox"
                  checked={form.bootSplashEnabled}
                  onChange={(e) => setForm({ ...form, bootSplashEnabled: e.target.checked })}
                />
                <span>Play NERV Boot Animation on Startup</span>
              </label>
              <div className="mono-sm">
                Smooth multi-part crimson NERV emblem intro (press Space / Esc / Click to skip anytime).
              </div>
            </div>

            <div className="row-item">
              <div className="row-head">
                <label htmlFor="telemetry-ms">TELEMETRY CADENCE (WIN32 HELPER)</label>
                <span style={{ color: 'var(--amber)' }}>{form.telemetryIntervalMs} ms</span>
              </div>
              <select
                id="telemetry-ms"
                value={form.telemetryIntervalMs}
                onChange={(e) => setForm({ ...form, telemetryIntervalMs: Number(e.target.value) })}
              >
                <option value={1000}>1000 ms (Fast)</option>
                <option value={1500}>1500 ms (Balanced Default)</option>
                <option value={2000}>2000 ms (Low Overhead)</option>
              </select>
            </div>

            <div className="row-item">
              <div className="row-head">
                <label htmlFor="opencode-mode">DEFAULT OPENCODE (CASPER) MODE</label>
              </div>
              <select
                id="opencode-mode"
                value={form.openCodeDefaultMode}
                onChange={(e) =>
                  setForm({ ...form, openCodeDefaultMode: e.target.value === 'build' ? 'build' : 'plan' })
                }
              >
                <option value="plan">plan — Read-only analysis &amp; code review (Recommended)</option>
                <option value="build">build — Write-enabled (use only in isolated worktree)</option>
              </select>
            </div>

            <div className="row-item">
              <div className="row-head">
                <label htmlFor="layout-mode">COMMAND CENTER LAYOUT</label>
              </div>
              <select
                id="layout-mode"
                value={form.layoutMode}
                onChange={(e) =>
                  setForm({ ...form, layoutMode: e.target.value === 'anime' ? 'anime' : 'triangle' })
                }
              >
                <option value="triangle">Clean Triangle Cards — Unclipped cards + connector triangle (Recommended)</option>
                <option value="anime">Anime Tri-Polygons — Beveled Evangelion geometry</option>
              </select>
            </div>

            <div className="row-item">
              <label className="setting-check">
                <input
                  type="checkbox"
                  checked={form.autoApprovePlans}
                  onChange={(e) => setForm({ ...form, autoApprovePlans: e.target.checked })}
                />
                <span>Full Auto-Pilot (Skip 1-Click Plan Approval &amp; Run Immediately)</span>
              </label>
              <div className="mono-sm">
                Default unchecked: MAGI auto-plans on submit, then pauses once for you to click Approve &amp; Auto-Finish.
              </div>
            </div>

            <div className="row-item">
              <label className="setting-check">
                <input
                  type="checkbox"
                  checked={form.lowRamMode}
                  onChange={(e) => setForm({ ...form, lowRamMode: e.target.checked })}
                />
                <span>Low-RAM Mode (Auto-Unload Idle OpenCode &amp; Keep 1 Active AI)</span>
              </label>
              <div className="mono-sm">
                Saves ~1 GB RAM by stopping idle OpenCode serve whenever MELCHIOR or BALTHASAR is active.
              </div>
            </div>

            <div className="row-item">
              <div className="row-head">
                <label htmlFor="planner-pref">ARCHITECT PLANNER BRAIN</label>
              </div>
              <select
                id="planner-pref"
                value={form.plannerPreference}
                onChange={(e) =>
                  setForm({
                    ...form,
                    plannerPreference:
                      e.target.value === 'agy' || e.target.value === 'casper' || e.target.value === 'melchior'
                        ? e.target.value
                        : 'auto'
                  })
                }
              >
                <option value="auto">Auto (BALTHASAR agy CLI → CASPER / MELCHIOR fallback)</option>
                <option value="agy">BALTHASAR Only (Google Antigravity agy CLI)</option>
                <option value="casper">CASPER Plan Mode (OpenCode CLI)</option>
                <option value="melchior">MELCHIOR Architect (Codex CLI)</option>
              </select>
            </div>

            <div className="row-item">
              <div className="row-head">
                <label htmlFor="agy-mode">BALTHASAR (ANTIGRAVITY) INTEGRATION MODE</label>
              </div>
              <select
                id="agy-mode"
                value={form.antigravityMode}
                onChange={(e) =>
                  setForm({
                    ...form,
                    antigravityMode:
                      e.target.value === 'sdk' ? 'sdk' : e.target.value === 'handoff' ? 'handoff' : 'agy_cli'
                  })
                }
              >
                <option value="agy_cli">Antigravity CLI (agy.exe) — Direct autonomous control (Recommended)</option>
                <option value="handoff">Desktop App Handoff Mode — Manual packet fallback</option>
                <option value="sdk">Python SDK Bridge — Requires google-antigravity + GEMINI_API_KEY</option>
              </select>
            </div>

            <div className="row-item">
              <div className="row-head">
                <label htmlFor="agy-cli">ANTIGRAVITY CLI (agy.exe) OVERRIDE (OPTIONAL)</label>
              </div>
              <input
                id="agy-cli"
                placeholder="Auto-detect (PATH, D:\\rohit1\\tools\\agy\\agy.exe, or WinGet)"
                value={form.agyCliOverride}
                onChange={(e) => setForm({ ...form, agyCliOverride: e.target.value })}
              />
            </div>

            <div className="row-item">
              <div className="row-head">
                <label htmlFor="opencode-cli">OPENCODE CLI PATH OVERRIDE (OPTIONAL)</label>
              </div>
              <input
                id="opencode-cli"
                placeholder="Auto-detect (%LOCALAPPDATA%\\Programs\\ai.opencode.desktop\\resources\\opencode-cli.exe)"
                value={form.openCodeCliOverride}
                onChange={(e) => setForm({ ...form, openCodeCliOverride: e.target.value })}
              />
            </div>

            <div className="row-item">
              <div className="row-head">
                <label htmlFor="codex-cli">CODEX CLI PATH OVERRIDE (OPTIONAL)</label>
              </div>
              <input
                id="codex-cli"
                placeholder="Auto-detect (PATH or Windows Store OpenAI.Codex InstallLocation)"
                value={form.codexCliOverride}
                onChange={(e) => setForm({ ...form, codexCliOverride: e.target.value })}
              />
            </div>

            <div className="row-item">
              <div className="mono-sm">HUB ROOT: {snapshot.hubRoot}</div>
              <div className="mono-sm">SQLITE WAL DB: {snapshot.dbPath}</div>
            </div>

            {saveMsg && (
              <div className="mono-sm" style={{ color: 'var(--ok-green)' }}>
                {saveMsg}
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              <button type="submit" disabled={saving}>
                {saving ? 'Saving...' : 'Save Settings'}
              </button>
              <button type="button" onClick={onReplayBoot}>
                Replay NERV Boot
              </button>
              <button type="button" onClick={onBackupDb}>
                Backup DB (VACUUM)
              </button>
            </div>
          </form>
        </div>
      </section>

      {/* Right: How to Use MAGI Guide */}
      <section className="panel">
        <div className="panel-header">
          <span>How to Use MAGI // Operator Field Guide</span>
          <span>CODE: 707</span>
        </div>
        <div className="panel-body">
          <div className="row-item">
            <div className="guide-title">1. Meet the Three MAGI Units</div>
            <div className="guide-text">
              <strong>BALTHASAR-2 (Rank 1 · Antigravity):</strong> Lead Architect &amp; Planner. Expands your prompt,
              designs architecture, prevents overlapping file edits, and adjudicates splits.
              <br />
              <strong>CASPER-3 (Rank 2 · OpenCode):</strong> Researcher, QA &amp; Co-Developer. Runs in{' '}
              <code>plan</code> mode for reviews/research and <code>build</code> mode only in isolated worktrees.
              <br />
              <strong>MELCHIOR-1 (Rank 3 · Codex):</strong> Implementation Developer. Builds modules and fixes inside
              isolated <code>.worktrees/melchior/</code> branches.
            </div>
          </div>

          <div className="row-item">
            <div className="guide-title">2. Visual Signals (Zero Fake Telemetry)</div>
            <div className="guide-text">
              <strong>Amber Box Blink:</strong> Real activity detected — either an agent is actively running a live turn
              inside MAGI or writing code/reports in its assigned workspace directory (stops 12s after idle).
              <br />
              <strong>Flashing Red Border:</strong> <code>QUOTA_WARNING</code> — remaining Console quota &lt; 20% or
              active <code>429</code> retry pressure.
              <br />
              <strong>Solid Crimson Breach:</strong> <code>DEPLETED</code> — quota exhausted or HTTP <code>402</code>;
              routing pauses automatically. <code>N/A</code> means the provider/free model does not report remaining
              quota.
            </div>
          </div>

          <div className="row-item">
            <div className="guide-title">3. Autonomous Workflow (Zero Copy-Paste)</div>
            <div className="guide-text">
              1) Click <strong>+ Attach Project</strong> (e.g. a new folder or existing repo). MAGI initializes its
              coordination hub automatically.<br />
              2) Enter your natural-language prompt in the bottom <strong>question:</strong> dock and press{' '}
              <strong>Enter</strong>. <strong>BALTHASAR-2</strong> (<code>agy</code> CLI or fallback planner)
              automatically analyzes the workspace, improves your prompt without altering intent, and publishes a
              validated task DAG.<br />
              3) Click <strong>Approve &amp; Auto-Finish</strong> once. MAGI automatically dispatches{' '}
              <strong>MELCHIOR-1</strong> (Codex) and <strong>CASPER-3</strong> (OpenCode), runs independent peer-review
              and fix loops, and opens your <strong>Final Completion Report</strong> when done.<br />
              4) Use <strong>STOP ALL</strong> anytime to halt execution and terminate child processes safely.
            </div>
          </div>

          <div className="row-item">
            <div className="guide-title">4. Safety, Approvals &amp; Recovery</div>
            <div className="guide-text">
              • <strong>Approval Gate:</strong> Worktrees, merges to <code>main</code>, and risky actions pause in{' '}
              <strong>PENDING APPROVAL GATE</strong> until you explicitly click <strong>Approve</strong> or{' '}
              <strong>Decline</strong>.<br />• <strong>STOP ALL:</strong> Stops OpenCode server and sends{' '}
              <code>TerminateJobObject(all:true)</code> through the Rust Win32 helper to kill child process trees
              immediately.<br />• <strong>Recovery:</strong> Click <strong>Backup DB</strong> for an online SQLite{' '}
              <code>VACUUM INTO</code> snapshot stored in <code>hub\.magi-runtime\backups\</code>. Press{' '}
              <strong>Esc</strong> anytime to close modals.
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
