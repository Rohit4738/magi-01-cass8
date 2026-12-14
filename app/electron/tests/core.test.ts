import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { evaluateOpenCodeQuota } from '../adapters/quotaStateMachine';
import { MagiDatabase } from '../database';
import { parseWorktreePorcelain } from '../gitManager';
import { readHubMessages, readHubTasks } from '../hubSync';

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
});
