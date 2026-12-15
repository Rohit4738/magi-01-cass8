import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { extractJsonObject, parseAgyUsageOutput } from '../adapters/balthasarRunner';
import { evaluateOpenCodeQuota } from '../adapters/quotaStateMachine';
import { classifyChangedAgent } from '../activityTracker';
import { normalizeAndValidatePlan, parseReviewVerdict } from '../autoOrchestrator';
import { buildTaskContextSlice } from '../contextSlicer';
import { MagiDatabase } from '../database';
import { parseWorktreePorcelain } from '../gitManager';
import {
  buildOpenCodeFieldGuide,
  ensureHubInitialized,
  readHubMessages,
  readHubReportContent,
  readHubReports,
  readHubTasks,
  recordAgentExchange,
  updateHubTask,
  writeSharedProjectState
} from '../hubSync';
import { buildBalthasarHandoffPacket, validateBalthasarPlan } from '../plannerBridge';
import { redactSecrets } from '../redact';

test('evaluateOpenCodeQuota handles N/A, AUTH, DEPLETED, WARNING, and hysteresis', () => {
  const na = evaluateOpenCodeQuota({
    limitsData: null,
    endpointStatus: 200,
    recentRetry429: false,
    consecutive429Count: 0,
    saw402: false,
    previousState: 'N/A'
  });
  assert.equal(na.state, 'N/A');

  const auth = evaluateOpenCodeQuota({
    limitsData: null,
    endpointStatus: 401,
    recentRetry429: false,
    consecutive429Count: 0,
    saw402: false,
    previousState: 'NORMAL'
  });
  assert.equal(auth.state, 'AUTH');

  const warn = evaluateOpenCodeQuota({
    limitsData: { go: { rolling: { percent: 82, limited: false } } },
    endpointStatus: 200,
    recentRetry429: false,
    consecutive429Count: 0,
    saw402: false,
    previousState: 'NORMAL'
  });
  assert.equal(warn.state, 'QUOTA_WARNING');

  // 5-point hysteresis: 77% stays QUOTA_WARNING when previousState was QUOTA_WARNING
  const hysteresisHold = evaluateOpenCodeQuota({
    limitsData: { go: { rolling: { percent: 77, limited: false } } },
    endpointStatus: 200,
    recentRetry429: false,
    consecutive429Count: 0,
    saw402: false,
    previousState: 'QUOTA_WARNING'
  });
  assert.equal(hysteresisHold.state, 'QUOTA_WARNING');

  // Clears below 75%
  const cleared = evaluateOpenCodeQuota({
    limitsData: { go: { rolling: { percent: 72, limited: false } } },
    endpointStatus: 200,
    recentRetry429: false,
    consecutive429Count: 0,
    saw402: false,
    previousState: 'QUOTA_WARNING'
  });
  assert.equal(cleared.state, 'NORMAL');

  const depleted = evaluateOpenCodeQuota({
    limitsData: { go: { rolling: { percent: 100, limited: true } } },
    endpointStatus: 200,
    recentRetry429: false,
    consecutive429Count: 0,
    saw402: false,
    previousState: 'QUOTA_WARNING'
  });
  assert.equal(depleted.state, 'DEPLETED');
});

test('parseWorktreePorcelain parses main and linked worktrees', () => {
  const sample = [
    'worktree D:/rohit1/MAGI',
    'HEAD abcdef123456',
    'branch refs/heads/main',
    '',
    'worktree D:/rohit1/MAGI/.worktrees/melchior/TASK-006',
    'HEAD 123456abcdef',
    'branch refs/heads/melchior/TASK-006'
  ].join('\n');

  const parsed = parseWorktreePorcelain(sample);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]?.branch, 'main');
  assert.equal(parsed[1]?.branch, 'melchior/TASK-006');
});

test('MagiDatabase creates WAL db, projects, and prompts in temp dir', () => {
  const tmpHub = fs.mkdtempSync(path.join(os.tmpdir(), 'magi-db-test-'));
  try {
    const db = new MagiDatabase(tmpHub);
    const projects = db.listProjects();
    assert.equal(projects.length, 1);

    const created = db.createProject('Test App', 'D:\\Temp\\TestApp');
    const prompt = db.createPrompt(created.id, 'Build a window manager');
    assert.equal(prompt.status, 'AWAITING_PLAN');
    assert.equal(db.listPrompts(created.id).length, 1);

    const apr = db.createApproval(created.id, 'TASK-101', 'MELCHIOR', 'gitMerge', 'Merge melchior/TASK-101');
    assert.equal(apr.status, 'PENDING');
    assert.equal(db.resolveApproval(apr.id, 'APPROVED'), true);
    // Re-resolving an already-resolved approval must return false
    assert.equal(db.resolveApproval(apr.id, 'DECLINED'), false);
    assert.equal(db.listApprovals(created.id)[0]?.status, 'APPROVED');
    assert.ok(db.listAuditLog(10).length >= 3);
    assert.equal(db.quickCheck(), 'ok');

    const backupPath = db.backupDatabase(path.join(tmpHub, 'backups'));
    assert.equal(fs.existsSync(backupPath), true);

    db.clearProjectMemory(created.id);
    assert.equal(db.listPrompts(created.id).length, 0);
    assert.equal(db.listApprovals(created.id).length, 0);

    const defaults = db.getSettings();
    assert.equal(defaults.bootSplashEnabled, true);
    assert.equal(defaults.telemetryIntervalMs, 1500);
    const saved = db.saveSettings({
      bootSplashEnabled: false,
      telemetryIntervalMs: 5000, // should clamp to 2000
      openCodeDefaultMode: 'build'
    });
    assert.equal(saved.bootSplashEnabled, false);
    assert.equal(saved.telemetryIntervalMs, 2000);
    assert.equal(saved.openCodeDefaultMode, 'build');

    db.close();
  } finally {
    fs.rmSync(tmpHub, { recursive: true, force: true });
  }
});

test('hubSync reads real tasks and messages from D:\\rohit1\\MAGI\\hub', () => {
  const tasks = readHubTasks('D:\\rohit1\\MAGI\\hub');
  const msgs = readHubMessages('D:\\rohit1\\MAGI\\hub');
  assert.ok(tasks.length >= 6);
  assert.ok(msgs.length >= 3);

  const kickoff = readHubReportContent(
    'D:\\rohit1\\MAGI\\hub',
    'D:\\rohit1\\MAGI\\hub\\04_REPORTS\\balthasar\\PHASE1-kickoff.md'
  );
  assert.match(kickoff, /BALTHASAR/);
  assert.throws(() => readHubReportContent('D:\\rohit1\\MAGI\\hub', 'D:\\rohit1\\MAGI\\hub\\00_CHARTER.md'));

  const tmpHub = fs.mkdtempSync(path.join(os.tmpdir(), 'magi-task-update-'));
  try {
    const itemsDir = path.join(tmpHub, '02_TASKS', 'items');
    fs.mkdirSync(itemsDir, { recursive: true });
    fs.writeFileSync(
      path.join(itemsDir, 'TASK-999.json'),
      JSON.stringify({
        id: 'TASK-999',
        title: 'Test',
        description: 'Test',
        assignedAgent: 'MELCHIOR',
        priority: 'high',
        dependencies: [],
        requiredFiles: [],
        acceptanceCriteria: [],
        status: 'Ready'
      }),
      'utf-8'
    );
    const updated = updateHubTask(tmpHub, 'TASK-999', { status: 'Running', assignedAgent: 'CASPER' });
    assert.equal(updated.status, 'Running');
    assert.equal(updated.assignedAgent, 'CASPER');
  } finally {
    fs.rmSync(tmpHub, { recursive: true, force: true });
  }
});

test('plannerBridge validates plans, catches dependency cycles, and rejects overlapping files', () => {
  const packet = buildBalthasarHandoffPacket('MAGI', 'D:\\rohit1\\MAGI', 'Build a window manager');
  assert.match(packet, /Build a window manager/);

  const validRes = validateBalthasarPlan(
    JSON.stringify({
      improvedPrompt: 'Build a Win32 window tiling manager with SQLite layout persistence.',
      tasks: [
        {
          id: 'TASK-101',
          title: 'Implement backend',
          description: 'Backend layout engine',
          assignedAgent: 'MELCHIOR',
          dependencies: [],
          requiredFiles: ['src/backend.ts'],
          acceptanceCriteria: ['Compiles cleanly']
        },
        {
          id: 'TASK-102',
          title: 'Write tests',
          description: 'Unit tests',
          assignedAgent: 'CASPER',
          dependencies: ['TASK-101'],
          requiredFiles: ['tests/backend.test.ts'],
          acceptanceCriteria: ['All pass']
        }
      ]
    })
  );
  assert.equal(validRes.valid, true);

  const overlapRes = validateBalthasarPlan(
    JSON.stringify({
      improvedPrompt: 'Test overlap',
      tasks: [
        {
          id: 'T1',
          title: 'A',
          description: 'A',
          assignedAgent: 'MELCHIOR',
          dependencies: [],
          requiredFiles: ['src/shared.ts'],
          acceptanceCriteria: []
        },
        {
          id: 'T2',
          title: 'B',
          description: 'B',
          assignedAgent: 'CASPER',
          dependencies: [],
          requiredFiles: ['src\\shared.ts'],
          acceptanceCriteria: []
        }
      ]
    })
  );
  assert.equal(overlapRes.valid, false);
  assert.match(overlapRes.errors[0] ?? '', /File conflict/);

  const cycleRes = validateBalthasarPlan(
    JSON.stringify({
      improvedPrompt: 'Test cycle',
      tasks: [
        {
          id: 'T1',
          title: 'A',
          description: 'A',
          assignedAgent: 'MELCHIOR',
          dependencies: ['T2'],
          requiredFiles: ['a.ts'],
          acceptanceCriteria: []
        },
        {
          id: 'T2',
          title: 'B',
          description: 'B',
          assignedAgent: 'CASPER',
          dependencies: ['T1'],
          requiredFiles: ['b.ts'],
          acceptanceCriteria: []
        }
      ]
    })
  );
  assert.equal(cycleRes.valid, false);
  assert.match(cycleRes.errors.join(' '), /cycle/i);
});

test('redactSecrets masks JWTs, AWS keys, Bearer tokens, and key=value secrets', () => {
  const raw = [
    'Authorization: Bearer my-secret-token-12345',
    'AWS_KEY=AKIA1234567890ABCDEF',
    'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.abcdefghijk',
    'api_key->sk-proj-1234567890abcdef'
  ].join('\n');
  const clean = redactSecrets(raw);
  assert.doesNotMatch(clean, /my-secret-token-12345/);
  assert.doesNotMatch(clean, /AKIA1234567890ABCDEF/);
  assert.doesNotMatch(clean, /eyJhbGciOiJIUzI1NiJ9/);
  assert.doesNotMatch(clean, /sk-proj-1234567890abcdef/);
});

test('buildTaskContextSlice respects character budget and filters relevant messages', () => {
  const tasks = readHubTasks('D:\\rohit1\\MAGI\\hub');
  const msgs = readHubMessages('D:\\rohit1\\MAGI\\hub');
  const slice = buildTaskContextSlice({
    hubRoot: 'D:\\rohit1\\MAGI\\hub',
    task: tasks[0]!,
    recentMessages: msgs,
    maxChars: 900
  });
  assert.ok(slice.length <= 920);
  assert.match(slice, /CONTEXT SLICE:/);
});

test('classifyChangedAgent maps real file writes to BALTHASAR, MELCHIOR, or CASPER', () => {
  assert.equal(classifyChangedAgent('app/src/App.tsx'), 'BALTHASAR');
  assert.equal(classifyChangedAgent('packages/session-bridge/src/index.ts'), 'MELCHIOR');
  assert.equal(classifyChangedAgent('packages/integration-tests/tests/live.test.ts'), 'CASPER');
  assert.equal(classifyChangedAgent('app/node_modules/foo/index.js'), null);
});

test('ensureHubInitialized and recordAgentExchange create clean hub structure and persist messages/reports', () => {
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'magi-hub-init-'));
  const hubRoot = path.join(tmpProj, 'hub');
  try {
    ensureHubInitialized(hubRoot, 'BitChord PC', tmpProj);
    const charterPath = path.join(hubRoot, '00_CHARTER.md');
    assert.ok(fs.existsSync(charterPath));
    assert.ok(fs.existsSync(path.join(hubRoot, '02_TASKS', 'items')));
    assert.ok(fs.existsSync(path.join(hubRoot, '03_MESSAGES', 'outbox', 'casper')));
    assert.ok(fs.existsSync(path.join(hubRoot, '04_REPORTS', 'melchior')));

    // Preserve user edits to existing 00_CHARTER.md
    fs.writeFileSync(charterPath, 'CUSTOM CHARTER', 'utf-8');
    ensureHubInitialized(hubRoot, 'BitChord PC', tmpProj);
    assert.equal(fs.readFileSync(charterPath, 'utf-8'), 'CUSTOM CHARTER');

    const reportPath = recordAgentExchange(hubRoot, {
      projectId: 'PROJ-1',
      taskId: 'TASK-CASPER-01',
      sender: 'CASPER',
      recipient: 'BALTHASAR',
      type: 'OPENCODE_RUN',
      summary: 'Analyzed BitChord PC layout porting targets.',
      reportTitle: 'BitChord PC Analysis',
      reportBody: 'Found mobile player components and mapped desktop window layout.'
    });

    assert.ok(fs.existsSync(reportPath));
    const reports = readHubReports(hubRoot);
    assert.ok(reports.some((r) => r.fullPath === reportPath && r.agent === 'CASPER'));
    const body = readHubReportContent(hubRoot, reportPath);
    assert.match(body, /BitChord PC Analysis/);

    const msgs = readHubMessages(hubRoot);
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]?.sender, 'CASPER');
    assert.equal(msgs[0]?.recipient, 'BALTHASAR');
    assert.match(msgs[0]?.summary ?? '', /Analyzed BitChord PC/);
  } finally {
    fs.rmSync(tmpProj, { recursive: true, force: true });
  }
});

test('parseAgyUsageOutput and extractJsonObject parse real agy CLI output cleanly', () => {
  const normal = parseAgyUsageOutput(
    'Gemini Models\tWeekly Limit Remaining\t64%\t2026-12-16T15:30:20Z\nGemini Models\tFive Hour Limit Remaining\t89%\t2026-12-15T16:47:22Z'
  );
  assert.equal(normal.state, 'NORMAL');
  assert.match(normal.detail, /64%/);

  const warn = parseAgyUsageOutput('Gemini Models\tFive Hour Limit Remaining\t15%\t2026-12-15T16:47:22Z');
  assert.equal(warn.state, 'QUOTA_WARNING');

  const dep = parseAgyUsageOutput('Gemini Models\tFive Hour Limit Remaining\t0%\t2026-12-15T16:47:22Z');
  assert.equal(dep.state, 'DEPLETED');

  const parsed = extractJsonObject('Here is plan:\n```json\n{"improvedPrompt":"Build PC app","tasks":[]}\n```') as {
    improvedPrompt?: string;
  };
  assert.equal(parsed?.improvedPrompt, 'Build PC app');

  const noisy = extractJsonObject('Note: ignore {placeholder} here.\n{"improvedPrompt":"Clean extract","tasks":[]}\nDone {ok}.') as {
    improvedPrompt?: string;
  };
  assert.equal(noisy?.improvedPrompt, 'Clean extract');
});

test('normalizeAndValidatePlan and parseReviewVerdict enforce scoped tasks and blockers', () => {
  const raw = JSON.stringify({
    improvedPrompt: 'Build BitChord PC desktop port cleanly',
    tasks: [
      {
        id: 'T1',
        title: 'Create desktop shell',
        description: 'Implement main desktop window',
        assignedAgent: 'MELCHIOR',
        dependencies: [],
        requiredFiles: ['src/main.ts'],
        acceptanceCriteria: ['App starts']
      },
      {
        id: 'T2',
        title: 'Write desktop tests',
        description: 'Test window behavior',
        assignedAgent: 'CASPER',
        dependencies: ['T1'],
        requiredFiles: ['tests/main.test.ts'],
        acceptanceCriteria: ['Tests pass']
      }
    ]
  });
  const res = normalizeAndValidatePlan(raw, 'P9X');
  assert.equal(res.valid, true);
  assert.equal(res.plan?.tasks[0]?.id, 'P9X-T1');
  assert.deepEqual(res.plan?.tasks[1]?.dependencies, ['P9X-T1']);

  const vPass = parseReviewVerdict('{"approved":true,"blockers":[],"summary":"All checks passed"}');
  assert.equal(vPass.approved, true);
  const vFail = parseReviewVerdict('{"approved":false,"blockers":["Missing null check"],"summary":"Found issue"}');
  assert.equal(vFail.approved, false);
  assert.equal(vFail.blockers[0], 'Missing null check');
});

test('MagiDatabase records command logs, user feedback approvals, and lowRamMode setting', () => {
  const tmpHub = fs.mkdtempSync(path.join(os.tmpdir(), 'magi-v030-db-'));
  try {
    const db = new MagiDatabase(tmpHub);
    assert.equal(db.getSettings().lowRamMode, true);
    const saved = db.saveSettings({ lowRamMode: false });
    assert.equal(saved.lowRamMode, false);
    assert.equal(db.getSettings().lowRamMode, false);

    const project = db.createProject('V030 Test', 'D:\\Temp\\V030Test');
    db.recordCommandLog({
      projectId: project.id,
      taskId: 'T1',
      agent: 'MELCHIOR',
      tool: 'shell',
      command: 'npm test --token=sk-proj-secret1234567890abcdef',
      status: 'DONE',
      detail: 'Passed with sk-proj-secret1234567890abcdef redacted'
    });
    const logs = db.listCommandLog(project.id);
    assert.equal(logs.length, 1);
    assert.equal(logs[0]?.agent, 'MELCHIOR');
    assert.equal(logs[0]?.status, 'DONE');
    assert.doesNotMatch(logs[0]?.command ?? '', /secret1234567890abcdef/);
    assert.doesNotMatch(logs[0]?.detail ?? '', /secret1234567890abcdef/);

    const apr = db.createApproval(
      project.id,
      'T1',
      'CASPER',
      'openCodePermission',
      'Run build tests',
      'npm run test:unit'
    );
    assert.equal(apr.status, 'PENDING');
    assert.equal(apr.commandPreview, 'npm run test:unit');

    const ok = db.resolveApproval(apr.id, 'FEEDBACK', 'Use dark slate theme instead of bright amber');
    assert.equal(ok, true);
    const allApr = db.listApprovals(project.id);
    assert.equal(allApr[0]?.status, 'FEEDBACK');
    assert.match(allApr[0]?.userFeedback ?? '', /dark slate theme/);

    db.close();
  } finally {
    fs.rmSync(tmpHub, { recursive: true, force: true });
  }
});

test('hubSync writes OpenCode Field Guide and shared PROJECT-STATE.md context', () => {
  const tmpProj = fs.mkdtempSync(path.join(os.tmpdir(), 'magi-v030-hub-'));
  const hubRoot = path.join(tmpProj, 'hub');
  try {
    ensureHubInitialized(hubRoot, 'TEST_PROJ', tmpProj);
    const guidePath = path.join(hubRoot, '06_CONTEXT', 'OPENCODE-GUIDE.md');
    assert.equal(fs.existsSync(guidePath), true);
    const guide = fs.readFileSync(guidePath, 'utf-8');
    assert.match(guide, /NEVER RESTART FROM SCRATCH/);
    assert.match(guide, /PROJECT-STATE\.md/);
    assert.equal(buildOpenCodeFieldGuide(tmpProj, 'TEST_PROJ'), guide);

    const rendered = writeSharedProjectState(hubRoot, {
      projectName: 'TEST_PROJ',
      rootPath: tmpProj,
      goal: 'Build desktop utility cleanly',
      architectureNotes: 'Electron + React + SQLite WAL',
      completedTasks: [
        {
          id: 'P1-T1',
          agent: 'MELCHIOR',
          title: 'Create main window',
          files: ['src/main.ts', 'src/preload.ts'],
          summary: 'Main window and preload bridge ready'
        }
      ],
      openBlockers: ['Missing dark theme CSS variables']
    });
    const statePath = path.join(hubRoot, '06_CONTEXT', 'PROJECT-STATE.md');
    assert.equal(fs.existsSync(statePath), true);
    assert.match(rendered, /P1-T1 \[MELCHIOR\]/);
    assert.match(rendered, /Missing dark theme CSS variables/);
  } finally {
    fs.rmSync(tmpProj, { recursive: true, force: true });
  }
});

test('parseAgyUsageOutput prioritizes percentage rows even when notice mentions login', () => {
  const mixed = parseAgyUsageOutput(
    'Note: run agy login to switch account if needed\nGemini Models\tWeekly Limit Remaining\t55%\t2026-12-16T15:30:20Z\nGemini Models\tFive Hour Limit Remaining\t50%\t2026-12-15T16:47:22Z'
  );
  assert.equal(mixed.state, 'NORMAL');
  assert.match(mixed.detail, /55%/);
  assert.match(mixed.detail, /50%/);
});
