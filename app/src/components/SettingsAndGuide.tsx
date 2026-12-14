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
                <label htmlFor="agy-mode">BALTHASAR (ANTIGRAVITY) INTEGRATION MODE</label>
              </div>
              <select
                id="agy-mode"
                value={form.antigravityMode}
                onChange={(e) =>
                  setForm({ ...form, antigravityMode: e.target.value === 'sdk' ? 'sdk' : 'handoff' })
                }
              >
                <option value="handoff">Handoff Mode — Zero API key required (Recommended)</option>
                <option value="sdk">Python SDK Bridge — Requires google-antigravity + GEMINI_API_KEY</option>
              </select>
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
            <div className="guide-title">3. Normal Workflow (Step-by-Step)</div>
            <div className="guide-text">
              1) Click <strong>+ Attach Project</strong> (or use the bootstrapped MAGI repo). Optional: open the same
              root folder in Antigravity, OpenCode, and Codex once so their auth/context is warm.
              <br />
              2) Enter your natural-language objective in Central Command and press <strong>Ctrl+Enter</strong>. Your
              original prompt is preserved verbatim in SQLite.
              <br />
              3) Click <strong>Plan Handoff</strong> to copy the BALTHASAR packet (or click <strong>Run CASPER</strong>{' '}
              after <strong>Start OpenCode</strong>). Paste BALTHASAR&apos;s JSON plan to validate dependencies &amp;
              non-overlapping files and publish tasks to the hub.
              <br />
              4) Click any task in <strong>HUB TASK QUEUE</strong> to inspect acceptance criteria, grab a token-budgeted{' '}
              <strong>Context Slice</strong>, reassign agent/status, or queue an isolated Git worktree.
              <br />
              5) Watch <strong>MAGI Message Bus</strong> and <strong>HUB REPORTS</strong> (click <strong>Read</strong>{' '}
              to inspect reports inline).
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
