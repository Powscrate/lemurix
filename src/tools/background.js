// Background shell tasks: long-running commands (dev servers, watchers,
// test suites) the agent starts without blocking its turn. Tasks live in a
// process-local registry; output is kept in a capped tail buffer. The agent
// loop and the TUI drain completion notices ("task #N finished (exit 0)")
// exactly once per task.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { commandEnv } from './shell.js';
import { formatDuration, truncate } from '../util/misc.js';

const MAX_BUFFER_CHARS = 256_000;
const MAX_TASKS_KEPT = 50;

const tasks = new Map();
let seq = 0;

function shellAndArgs(command) {
  const isWin = process.platform === 'win32';
  const shell = isWin ? process.env.ComSpec || 'cmd.exe' : fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
  const shellArgs = isWin ? ['/d', '/s', '/c', command] : ['-c', command];
  return { shell, shellArgs, isWin };
}

/** Start a detached shell command. Returns the task record (live object). */
export function startBackgroundTask({ command, cwdAbs }) {
  seq += 1;
  const id = seq;
  const { shell, shellArgs, isWin } = shellAndArgs(command);
  const task = {
    id,
    command,
    cwd: cwdAbs,
    status: 'running', // running | done | failed | killed
    exitCode: null,
    signal: null,
    startedAt: Date.now(),
    endedAt: null,
    buffer: '',
    droppedChars: 0,
    notified: false,
    child: null,
  };
  let child;
  try {
    child = spawn(shell, shellArgs, {
      cwd: cwdAbs,
      env: commandEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: !isWin,
      windowsHide: true,
    });
  } catch (err) {
    task.status = 'failed';
    task.exitCode = null;
    task.endedAt = Date.now();
    task.buffer = `failed to start: ${err.message}`;
    tasks.set(id, task);
    return task;
  }
  task.child = child;
  const append = (chunk) => {
    const text = chunk.toString('utf8');
    task.buffer += text;
    if (task.buffer.length > MAX_BUFFER_CHARS) {
      const excess = task.buffer.length - MAX_BUFFER_CHARS;
      task.buffer = task.buffer.slice(excess);
      task.droppedChars += excess;
    }
  };
  child.stdout?.on('data', append);
  child.stderr?.on('data', append);
  child.on('error', (err) => {
    if (task.status === 'running') {
      task.status = 'failed';
      task.endedAt = Date.now();
      task.buffer += `\nfailed to start: ${err.message}`;
    }
  });
  child.on('exit', (code, signal) => {
    task.endedAt = Date.now();
    task.exitCode = code;
    task.signal = signal;
    if (task.status === 'running') {
      task.status = code === 0 && !signal ? 'done' : 'failed';
    }
    pruneFinished();
  });
  tasks.set(id, task);
  pruneFinished();
  return task;
}

function pruneFinished() {
  const finished = [...tasks.values()].filter((t) => t.status !== 'running');
  if (finished.length <= MAX_TASKS_KEPT) return;
  finished.sort((a, b) => a.id - b.id);
  for (const t of finished.slice(0, finished.length - MAX_TASKS_KEPT)) {
    if (!t.notified) continue; // never drop an unannounced completion
    tasks.delete(t.id);
  }
}

/** All tasks, oldest first. Records are live (status/output mutate). */
export function listBackgroundTasks() {
  return [...tasks.values()].sort((a, b) => a.id - b.id);
}

export function getBackgroundTask(id) {
  return tasks.get(Number(id)) || null;
}

function signalTask(task, signal) {
  const child = task.child;
  if (!child || child.exitCode !== null || child.signalCode) return false;
  try {
    if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
    return true;
  } catch {
    try { child.kill(signal); return true; } catch { return false; }
  }
}

/** Ask a running task to stop (SIGTERM, then SIGKILL after a grace period). */
export function killBackgroundTask(id) {
  const task = getBackgroundTask(id);
  if (!task) return { ok: false, message: `No background task #${id}.` };
  if (task.status !== 'running') return { ok: true, task, message: `Task #${task.id} already ${task.status}.` };
  task.status = 'killed';
  if (!signalTask(task, 'SIGTERM')) {
    task.status = 'failed';
    task.endedAt = Date.now();
    return { ok: true, task, message: `Task #${task.id} could not be signalled (already gone?).` };
  }
  const timer = setTimeout(() => {
    if (task.status === 'killed' && !task.endedAt) signalTask(task, 'SIGKILL');
  }, 3000);
  timer.unref?.();
  return { ok: true, task, message: `Task #${task.id} sent SIGTERM (SIGKILL in 3s if it lingers).` };
}

/** Tasks that finished since the last drain; each is returned exactly once. */
export function drainCompletedNotifications() {
  const done = [];
  for (const task of tasks.values()) {
    if (task.status !== 'running' && !task.notified) {
      task.notified = true;
      done.push(task);
    }
  }
  return done.sort((a, b) => a.id - b.id);
}

export function clearFinishedBackgroundTasks() {
  let removed = 0;
  for (const [id, task] of tasks) {
    if (task.status !== 'running') { tasks.delete(id); removed += 1; }
  }
  return removed;
}

/** Test/teardown helper: kill everything and reset ids. */
export function resetBackgroundTasksForTests() {
  for (const task of tasks.values()) {
    if (task.status === 'running') signalTask(task, 'SIGKILL');
  }
  tasks.clear();
  seq = 0;
}

export function taskStatusLabel(task) {
  return task.status === 'running' ? 'running' : `${task.status}${task.exitCode !== null && task.exitCode !== undefined ? ` (${task.exitCode})` : ''}`;
}

export function formatBackgroundTask(task, { tailChars = 6000 } = {}) {
  const elapsed = formatDuration((task.endedAt || Date.now()) - task.startedAt);
  const lines = [
    `Task #${task.id}: ${taskStatusLabel(task)} after ${elapsed}`,
    `$ ${task.command}`,
    `cwd: ${task.cwd}`,
  ];
  const tail = tailChars && task.buffer.length > tailChars ? task.buffer.slice(-tailChars) : task.buffer;
  if (tail) lines.push('', tail);
  if (task.status === 'running') lines.push('', 'Still running — poll again with background_status, or stop it with background_kill.');
  return lines.join('\n');
}

export function formatBackgroundTaskList() {
  const list = listBackgroundTasks();
  if (!list.length) return 'No background tasks yet. Start one with run_background (e.g. a dev server or a long test suite).';
  return list.map((t) => {
    const elapsed = formatDuration((t.endedAt || Date.now()) - t.startedAt);
    return `#${t.id} [${taskStatusLabel(t)}, ${elapsed}] $ ${truncate(t.command, 90)}`;
  }).join('\n');
}
