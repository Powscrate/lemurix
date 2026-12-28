import path from 'node:path';
import fs from 'node:fs';
import { resolveToolPath, isSensitivePath, canonicalize } from './tools/path-guard.js';
import { classifyCommand } from './tools/shell.js';
import { buildApprovalPreview } from './tools/preview.js';
import { displayPath, shortPath } from './paths.js';

export const MODES = ['plan', 'ask', 'auto'];

export const MODE_INFO = {
  plan: {
    id: 'plan',
    label: 'PLAN',
    title: 'Plan mode',
    description: 'Read-only. Explore and plan — no edits, no commands.',
  },
  ask: {
    id: 'ask',
    label: 'ASK',
    title: 'Ask mode',
    description: 'Reads are automatic. Edits and commands ask for approval.',
  },
  auto: {
    id: 'auto',
    label: 'AUTO',
    title: 'Auto mode',
    description: 'Reads and edits run automatically. Risky commands still ask.',
  },
};

export function normalizeMode(mode) {
  return MODES.includes(mode) ? mode : 'ask';
}

export function nextMode(mode) {
  const order = ['plan', 'ask', 'auto'];
  return order[(order.indexOf(normalizeMode(mode)) + 1) % order.length];
}

const READ_TOOLS = new Set(['read_file', 'list_dir', 'glob', 'grep']);
const WRITE_TOOLS = new Set(['write_file', 'edit_file']);

/**
 * Central permission policy. `check(name, args)` makes a decision without side
 * effects; `authorize(name, args)` asks the UI approver when needed and remembers
 * session-level approvals.
 */
export class PermissionManager {
  constructor({ cwd, mode = 'ask', extraRoots = [], allowOutsideWorkspace = false, approve = null } = {}) {
    this.cwd = path.resolve(cwd || process.cwd());
    this.mode = normalizeMode(mode);
    this.extraRoots = extraRoots; // shared array so /add-dir updates tools too
    this.allowOutsideWorkspace = Boolean(allowOutsideWorkspace);
    this.approve = approve;
    this.sessionAllowed = new Set();
  }

  setMode(mode) {
    this.mode = normalizeMode(mode);
    return this.mode;
  }

  addRoot(dir) {
    const real = canonicalize(path.resolve(this.cwd, String(dir).replace(/^~(?=$|\/)/, process.env.HOME || '~')));
    if (!this.extraRoots.some((r) => canonicalize(path.resolve(this.cwd, r)) === real)) this.extraRoots.push(real);
    return real;
  }

  roots() {
    return [this.cwd, ...this.extraRoots];
  }

  resolve(input) {
    return resolveToolPath(this.cwd, input, { roots: this.extraRoots });
  }

  _preview(name, args, risk) {
    return buildApprovalPreview(name, args, { cwd: this.cwd, extraRoots: this.extraRoots, risk });
  }

  _outsideRootFor(real) {
    try {
      if (fs.statSync(real).isDirectory()) return real;
    } catch {
      /* new path */
    }
    return path.dirname(real);
  }

  _approvedRootFor(real, kind) {
    return this.extraRoots.find((root) => {
      const relative = path.relative(root, real);
      const contained = relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
      return contained && this.sessionAllowed.has(`outside-root-${kind}:${root}`);
    }) || null;
  }

  _approval(base) {
    return {
      decision: 'ask',
      approval: {
        risk: 'normal',
        warning: '',
        allowSession: true,
        preview: this._preview(base.tool, base.args, base.risk),
        ...base,
      },
    };
  }

  /** Decide what to do with a tool call. */
  check(name, args = {}) {
    const mode = this.mode;
    const blocked = (message) => ({ decision: 'deny', message });

    // ---- Web reads, bookkeeping, and MCP tools ---------------------------
    // Web search/fetch are read-only network calls; todo is internal
    // session bookkeeping. Neither needs approval in any mode.
    if (name === 'web_search' || name === 'web_fetch' || name === 'todo') {
      return { decision: 'allow' };
    }
    // MCP tools execute inside external servers Lemurix cannot inspect —
    // always ask (Plan: never), with per-tool session approval.
    if (typeof name === 'string' && name.startsWith('mcp__')) {
      if (mode === 'plan') return blocked('Plan mode is read-only, so MCP tools are disabled.');
      const key = `mcp:${name}`;
      if (this.sessionAllowed.has(key)) return { decision: 'allow' };
      return this._approval({
        kind: 'command',
        tool: name,
        args,
        key,
        reason: 'This MCP tool runs in an external server outside Lemurix control.',
        sessionLabel: 'Allow this MCP tool for this session',
      });
    }

    // ---- Read-only tools -------------------------------------------------
    if (READ_TOOLS.has(name)) {
      const target = this.resolve(args.path ?? '.');
      const sensitive = isSensitivePath(target.real) || isSensitivePath(String(args.path || ''));
      if (sensitive) {
        const key = `sensitive:${target.real}`;
        if (this.sessionAllowed.has(key)) return { decision: 'allow' };
        return this._approval({
          kind: 'sensitive',
          tool: name,
          args,
          key,
          reason: `${shortPath(target.real, this.cwd)} looks like a credential or secret file. Reading it shares its contents with your AI provider.`,
          sessionLabel: 'Allow this file for this session',
        });
      }
      if (!target.inside && !this.allowOutsideWorkspace) {
        const key = `outside-read:${target.real}`;
        if (this.sessionAllowed.has(key)) return { decision: 'allow' };
        return this._approval({
          kind: 'outside',
          tool: name,
          args,
          key,
          reason: `${shortPath(target.real, this.cwd)} is outside the workspace (${displayPath(this.cwd)}).`,
          sessionLabel: `Allow ${displayPath(this._outsideRootFor(target.real))} for this session`,
          sessionRoot: this._outsideRootFor(target.real),
        });
      }
      return { decision: 'allow' };
    }

    // ---- File mutations --------------------------------------------------
    if (WRITE_TOOLS.has(name)) {
      if (mode === 'plan') {
        return blocked('Plan mode is read-only. Switch to Ask or Auto mode (Shift+Tab in the TUI, or /mode) before editing files.');
      }
      const target = this.resolve(args.path ?? '.');
      const key = `write:${target.real}`;
      const approvedRoot = this._approvedRootFor(target.real, 'write');
      // An outside-workspace approval also grants the underlying file key and
      // later files under the approved root. Check both because adding the
      // session root makes target.inside true on the next check.
      if (mode === 'ask' && (this.sessionAllowed.has(key) || this.sessionAllowed.has(`outside-write:${target.real}`) || approvedRoot)) {
        return { decision: 'allow' };
      }
      const insideOrAllowed = target.inside || this.allowOutsideWorkspace;
      if (insideOrAllowed) {
        if (mode === 'auto') return { decision: 'allow' };
        return this._approval({
          kind: 'write',
          tool: name,
          args,
          key,
          reason: 'Ask mode: file changes need your approval.',
          sessionLabel: 'Allow edits to this file for this session',
        });
      }
      const outsideKey = `outside-write:${target.real}`;
      if (this.sessionAllowed.has(outsideKey) || approvedRoot) return { decision: 'allow' };
      return this._approval({
        kind: 'outside',
        tool: name,
        args,
        key: outsideKey,
        reason: `${shortPath(target.real, this.cwd)} is outside the workspace (${displayPath(this.cwd)}).`,
        sessionLabel: `Allow ${displayPath(this._outsideRootFor(target.real))} for this session`,
        sessionRoot: this._outsideRootFor(target.real),
      });
    }

    // ---- Delegation & background-task control -----------------------------
    // Subagents are strictly read-only (the child loop cannot write), so the
    // task tool needs no approval in any mode. background_status is a pure
    // read of agent-owned state; background_kill only stops processes the
    // agent itself started, so it is allowed outside Plan mode.
    if (name === 'task' || name === 'background_status') {
      return { decision: 'allow' };
    }
    if (name === 'background_kill') {
      if (mode === 'plan') {
        return blocked('Plan mode is read-only, so background tasks are disabled. Stop a task from the TUI /tasks overlay instead.');
      }
      return { decision: 'allow' };
    }

    // ---- Shell -----------------------------------------------------------
    if (name === 'run_command' || name === 'run_background') {
      const command = String(args.command ?? '');
      const risk = classifyCommand(command);
      if (risk.level === 'blocked') {
        return blocked(`Command blocked by Lemurix's safety policy: ${risk.reason}. This command is never run automatically.`);
      }
      if (mode === 'plan') {
        return blocked('Plan mode is read-only, so shell commands are disabled. Use read_file, list_dir, glob or grep to explore, or switch modes (Shift+Tab).');
      }
      const target = this.resolve(args.cwd || '.');
      const approvedRoot = this._approvedRootFor(target.real, 'cwd');
      const outside = !target.inside && !this.allowOutsideWorkspace && !approvedRoot;
      const cmdKey = `cmd:${command}`;
      const outsideCmdKey = `outside-cwd:${target.real}`;
      // Keep session approval effective after the approved root is added.
      if (this.sessionAllowed.has(cmdKey) || this.sessionAllowed.has(outsideCmdKey)) return { decision: 'allow' };

      if (outside) {
        const outsideKey = `outside-cwd:${target.real}`;
        if (!this.sessionAllowed.has(outsideKey)) {
          return this._approval({
            kind: 'outside',
            tool: name,
            args,
            key: outsideKey,
            reason: `Command working directory ${shortPath(target.real, this.cwd)} is outside the workspace (${displayPath(this.cwd)}).`,
            risk: risk.level === 'risky' ? 'risky' : 'normal',
            warning: risk.level === 'risky' ? `Risky command: ${risk.reason}` : '',
            sessionLabel: `Allow ${displayPath(this._outsideRootFor(target.real))} for this session`,
            sessionRoot: this._outsideRootFor(target.real),
          });
        }
      }

      if (mode === 'auto' && risk.level === 'normal') return { decision: 'allow' };

      return this._approval({
        kind: 'command',
        tool: name,
        args,
        key: cmdKey,
        risk: risk.level === 'risky' ? 'risky' : 'normal',
        warning: risk.level === 'risky' ? `Risky command: ${risk.reason}` : '',
        reason: mode === 'auto' ? 'Risky commands need explicit approval, even in Auto mode.' : 'Ask mode: commands need your approval.',
        sessionLabel: 'Allow this exact command for this session',
      });
    }

    return blocked(`Unknown tool: ${name}`);
  }

  _remember(req) {
    if (!req) return;
    if (req.sessionRoot && (req.kind === 'outside' || req.kind === 'outside-cwd')) {
      this.addRoot(req.sessionRoot);
      if (WRITE_TOOLS.has(req.tool)) this.sessionAllowed.add(`outside-root-write:${req.sessionRoot}`);
      if (READ_TOOLS.has(req.tool)) this.sessionAllowed.add(`outside-root-read:${req.sessionRoot}`);
      if (req.tool === 'run_command' || req.tool === 'run_background') this.sessionAllowed.add(`outside-root-cwd:${req.sessionRoot}`);
      // The new root covers the path; the exact key is retained as well.
    }
    if (req.key) this.sessionAllowed.add(req.key);
  }

  /** Check and, if required, ask the approver. Returns {decision:'allow'|'deny', message?}. */
  async authorize(name, args = {}, { signal } = {}) {
    const decision = this.check(name, args);
    if (decision.decision !== 'ask') return decision;
    if (signal?.aborted) return { decision: 'deny', message: 'Cancelled by user.' };
    if (typeof this.approve !== 'function') {
      return {
        decision: 'deny',
        message: `${decision.approval.reason} No interactive approver is available — rerun with --auto/--mode auto to allow normal tools, or approve interactively.`,
      };
    }
    let answer;
    try {
      answer = await this.approve(decision.approval);
    } catch {
      return { decision: 'deny', message: 'Permission request was cancelled.' };
    }
    if (answer === 'session' || answer === 'always') {
      this._remember(decision.approval);
      return { decision: 'allow' };
    }
    if (answer === 'once' || answer === 'allow' || answer === 'yes' || answer === true) return { decision: 'allow' };
    return { decision: 'deny', message: 'Permission denied by the user. Do not retry this action; ask the user how to proceed instead.' };
  }
}
