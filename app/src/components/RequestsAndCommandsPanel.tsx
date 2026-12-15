import { useState } from 'react';
import type { AgentId, ApprovalItem, CommandLogEntry, MagiSnapshot } from '../../electron/types';

interface ApprovalActionCardProps {
  apr: ApprovalItem;
  disabled?: boolean;
  onResolve: (approvalId: string, decision: 'APPROVED' | 'DECLINED' | 'FEEDBACK', feedback?: string) => void;
}

export function ApprovalActionCard({ apr, disabled, onResolve }: ApprovalActionCardProps) {
  const [showFeedback, setShowFeedback] = useState(false);
  const [feedbackText, setFeedbackText] = useState('');

  const agentClass =
    apr.agent === 'BALTHASAR'
      ? 'agent-balthasar'
      : apr.agent === 'CASPER'
        ? 'agent-casper'
        : apr.agent === 'MELCHIOR'
          ? 'agent-melchior'
          : '';

  return (
    <div className={`row-item ${apr.status === 'PENDING' ? 'pending-gate' : ''} ${agentClass}`}>
      <div className="row-head">
        <span style={{ fontWeight: 700, color: 'var(--text-main)' }}>
          {apr.agent} · {apr.kind} <span className="mono-sm">[{apr.taskId}]</span>
        </span>
        <span
          className={`badge ${
            apr.status === 'APPROVED'
              ? 'badge-ok'
              : apr.status === 'DECLINED'
                ? 'badge-err'
                : apr.status === 'FEEDBACK'
                  ? 'badge-cyan'
                  : 'badge-warn'
          }`}
        >
          {apr.status}
        </span>
      </div>

      <div style={{ fontSize: 12.5, color: 'var(--text-main)' }}>{apr.summary}</div>

      {apr.commandPreview && (
        <div
          className="mono-sm"
          style={{
            background: 'var(--bg-recess)',
            padding: '5px 8px',
            borderRadius: 3,
            border: '1px solid var(--border-subtle)',
            color: '#c7d3e6'
          }}
        >
          {apr.commandPreview}
        </div>
      )}

      {apr.userFeedback && (
        <div className="mono-sm" style={{ color: 'var(--nerv-cyan)' }}>
          YOUR DIRECTION: {apr.userFeedback}
        </div>
      )}

      {apr.status === 'PENDING' && (
        <>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 2 }}>
            <button
              type="button"
              className="filter-btn btn-primary-cta"
              disabled={disabled}
              onClick={() => onResolve(apr.id, 'APPROVED')}
            >
              ✓ Accept
            </button>
            <button
              type="button"
              className="filter-btn btn-danger"
              disabled={disabled}
              onClick={() => onResolve(apr.id, 'DECLINED')}
            >
              ✕ Reject
            </button>
            <button
              type="button"
              className="filter-btn"
              disabled={disabled}
              onClick={() => setShowFeedback((v) => !v)}
            >
              ✎ {showFeedback ? 'Hide Feedback' : 'Say Something Else'}
            </button>
          </div>

          {showFeedback && (
            <form
              style={{ display: 'flex', gap: 6, marginTop: 4 }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!feedbackText.trim()) return;
                onResolve(apr.id, 'FEEDBACK', feedbackText.trim());
                setFeedbackText('');
                setShowFeedback(false);
              }}
            >
              <input
                style={{ flex: 1 }}
                placeholder="Tell MAGI what to change instead (e.g., use Electron, keep sidebar compact)..."
                value={feedbackText}
                onChange={(e) => setFeedbackText(e.target.value)}
              />
              <button type="submit" className="filter-btn btn-amber-cta" disabled={!feedbackText.trim() || disabled}>
                Send Direction
              </button>
            </form>
          )}
        </>
      )}
    </div>
  );
}

interface RequestsAndCommandsPanelProps {
  snapshot: MagiSnapshot;
  onResolveApproval: (approvalId: string, decision: 'APPROVED' | 'DECLINED' | 'FEEDBACK', feedback?: string) => void;
  onSubmitFeedback: (promptId: string, feedback: string) => void;
}

export function RequestsAndCommandsPanel({
  snapshot,
  onResolveApproval,
  onSubmitFeedback
}: RequestsAndCommandsPanelProps) {
  const [cmdFilter, setCmdFilter] = useState<'ALL' | AgentId | 'USER'>('ALL');
  const [directFeedback, setDirectFeedback] = useState('');

  const latestPrompt = snapshot.prompts[0];
  const pendingApprovals = snapshot.approvals.filter((a) => a.status === 'PENDING');
  const resolvedApprovals = snapshot.approvals.filter((a) => a.status !== 'PENDING');
  const filteredCommands: CommandLogEntry[] =
    cmdFilter === 'ALL' ? snapshot.commandLog : snapshot.commandLog.filter((c) => c.agent === cmdFilter);

  return (
    <div className="two-col-workspace">
      {/* Left: Requests, Approvals & Direct Steering */}
      <section className="panel">
        <div className="panel-header">
          <span>Requests, Approvals &amp; Steering ({pendingApprovals.length} Pending)</span>
          <span className="badge badge-cyan">{snapshot.pipeline?.stage ?? 'IDLE'}</span>
        </div>
        <div className="panel-body">
          {latestPrompt && (
            <form
              className="row-item"
              onSubmit={(e) => {
                e.preventDefault();
                if (!directFeedback.trim() || snapshot.pipeline?.active) return;
                onSubmitFeedback(latestPrompt.id, directFeedback.trim());
                setDirectFeedback('');
              }}
            >
              <div className="row-head">
                <span style={{ fontWeight: 700, color: 'var(--nerv-cyan)' }}>
                  Direct Instruction / Revision ({latestPrompt.id})
                </span>
                <span className="badge badge-na">{latestPrompt.status}</span>
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-soft)' }}>
                Redirect BALTHASAR, correct an agent&apos;s direction, or request changes to the current plan:
              </div>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  style={{ flex: 1 }}
                  placeholder={
                    snapshot.pipeline?.active
                      ? 'Stop current turn first to send new direction...'
                      : 'Say something else to revise the plan & re-align MELCHIOR/CASPER...'
                  }
                  disabled={Boolean(snapshot.pipeline?.active)}
                  value={directFeedback}
                  onChange={(e) => setDirectFeedback(e.target.value)}
                />
                <button
                  type="submit"
                  className="btn-amber-cta"
                  disabled={!directFeedback.trim() || Boolean(snapshot.pipeline?.active)}
                >
                  Apply Direction
                </button>
              </div>
            </form>
          )}

          {pendingApprovals.length > 0 && (
            <>
              <div className="mono-sm" style={{ color: 'var(--amber)' }}>
                PENDING REQUESTS ({pendingApprovals.length})
              </div>
              {pendingApprovals.map((apr) => (
                <ApprovalActionCard
                  key={apr.id}
                  apr={apr}
                  disabled={Boolean(snapshot.pipeline?.active)}
                  onResolve={onResolveApproval}
                />
              ))}
            </>
          )}

          {pendingApprovals.length === 0 && (
            <div className="row-item">
              <div className="mono-sm">
                No pending requests right now. Plans, permission gates, and safety checks appear here automatically so
                you can Accept, Reject, or Say Something Else.
              </div>
            </div>
          )}

          {resolvedApprovals.length > 0 && (
            <>
              <div className="mono-sm" style={{ marginTop: 4 }}>
                RECENT DECISIONS ({resolvedApprovals.length})
              </div>
              {resolvedApprovals.slice(0, 10).map((apr) => (
                <ApprovalActionCard key={apr.id} apr={apr} onResolve={onResolveApproval} />
              ))}
            </>
          )}
        </div>
      </section>

      {/* Right: Real Command & Tool Execution Ledger */}
      <section className="panel">
        <div className="panel-header">
          <span>Executed Commands &amp; File Actions ({filteredCommands.length})</span>
          <div className="filter-bar">
            {(['ALL', 'BALTHASAR', 'CASPER', 'MELCHIOR', 'USER'] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={`filter-btn ${cmdFilter === f ? 'active' : ''}`}
                onClick={() => setCmdFilter(f)}
              >
                {f}
              </button>
            ))}
          </div>
        </div>
        <div className="panel-body">
          {filteredCommands.length === 0 ? (
            <div className="row-item">
              <div className="mono-sm">
                No CLI commands recorded for this project yet. Shell commands, file writes, searches, and tool runs
                from BALTHASAR, MELCHIOR, and CASPER appear here in real time.
              </div>
            </div>
          ) : (
            filteredCommands.map((cmd) => (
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
                  <span style={{ fontWeight: 700 }}>
                    {cmd.agent} · <span className="mono-sm" style={{ color: 'var(--nerv-cyan)' }}>{cmd.tool}</span>
                    {cmd.taskId ? <span className="mono-sm"> [{cmd.taskId}]</span> : null}
                  </span>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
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
                    <span className="mono-sm">{new Date(cmd.ts).toLocaleTimeString()}</span>
                  </div>
                </div>
                <div
                  className="mono-sm"
                  style={{
                    background: 'var(--bg-recess)',
                    padding: '4px 7px',
                    borderRadius: 3,
                    color: '#e0e7f3'
                  }}
                >
                  {cmd.command}
                </div>
                {cmd.detail && <div className="mono-sm">{cmd.detail}</div>}
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
