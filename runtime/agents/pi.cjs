// Pi as an agent runtime for the desktop shell. One `pi --mode rpc` child
// per working directory and permission scope, spoken to in JSONL: commands go down stdin with an
// id and come back as `response` lines; everything else on stdout is a
// session event (agent_start, message_update, tool_execution_*, agent_end…)
// which the shell forwards to the renderer untouched, tagged with the run
// it belongs to. Pi keeps its own session files (~/.pi/agent/sessions), its
// own keys and model catalog: the shell only asks, never copies.
//
// A run is one prompt on one session: fresh (`new_session`), continued
// (`switch_session` to a file), or branched (`fork` at an entry of the
// current session). Runs on one process are serialized; a process idle for
// a while is closed; a process that dies is replaced on the next run.

'use strict';

const { spawn, execFile } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { randomUUID } = require('node:crypto');

const fsp = fs.promises;
const { openAgentConnection } = require('./api-connection.cjs');
const { fileChannel, piFileRequest } = require('./canvas-files.cjs');
const { createCanvasHost, fileOnly } = require('./canvas-host.cjs');
const { canvasToolInstructions } = require('./canvas-tools.cjs');
const GUARD = path.join(__dirname, 'pi-guard.mjs');
const IDLE_MS = Number(process.env.TD_AGENT_IDLE_MS) || 10 * 60 * 1000; // a Pi process (session or catalog) retires after this long without a listener
const RESPONSE_MS = 30 * 1000;
const { createLocator, childEnv: envWith } = require('./where.cjs');
const EXTRA_HOMES = [path.join(os.homedir(), '.pi', 'bin')];   // pi's own home, on top of the usual ones (see where.cjs)

/** The pi binary and the directories walked to find it (PATH, the login shell's PATH, the usual homes). */
const findPi = createLocator('pi', EXTRA_HOMES);
/** PATH for the child: the shell's plus the usual homes, so Pi's own bash tool finds git, node and friends even under a Finder launch. */
const childEnv = () => envWith(EXTRA_HOMES);

// Node cannot start an npm .cmd shim with shell:false on Windows. Use the
// installed CLI's declared entry point and keep every argument out of cmd.exe.
function piCommand(bin, args) {
  if (process.platform !== 'win32' || !/\.cmd$/i.test(bin)) return { program: bin, args };
  const dir = path.dirname(bin);
  for (const root of [path.join(dir, 'node_modules'), path.dirname(dir)]) {
    for (const name of ['@earendil-works/pi-coding-agent', '@mariozechner/pi-coding-agent']) {
      const pkg = path.join(root, name);
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(pkg, 'package.json'), 'utf8'));
        const entry = meta.name === name && (typeof meta.bin === 'string' ? meta.bin : meta.bin?.pi);
        if (entry && /^\.?\/?dist\/(?:bundle\/)?cli\.js$/.test(entry) && fs.existsSync(path.join(pkg, entry))) {
          return { program: process.versions.electron ? 'node.exe' : process.execPath, args: [path.join(pkg, entry), ...args] };
        }
      } catch { /* Try the other official npm layout. */ }
    }
  }
  throw new Error('The Pi launcher has no matching CLI package.');
}

class PiProcess {
  constructor(bin, cwd, opts) {
    this.bin = bin;
    this.cwd = cwd;
    this.log = opts.log || (() => {});
    this.onExit = opts.onExit || (() => {});
    this.pending = new Map();
    this.nextId = 1;
    this.buf = '';
    this.dead = false;
    this.workspaceInstructions = opts.workspaceInstructions;
    this.reservations = 0;
    this.busy = Promise.resolve();
    this.listener = null;       // the run currently receiving events
    this.openDialogs = new Set(); // confirm questions forwarded to the canvas, not yet answered
    this.idleTimer = null;
    // extra extensions for development and tests (colon-separated paths)
    const extra = (process.env.TD_PI_EXTRA_EXTENSIONS || '').split(':').filter(Boolean).flatMap((e) => ['-e', e]);
    const args = ['--mode', 'rpc', ...(opts.noSession ? ['--no-session'] : [...(opts.mode === 'native' ? [] : ['-e', GUARD]), ...extra])];
    if (opts.canvasFiles && !opts.endpoint) args.push('-e', path.join(__dirname, 'pi-files.mjs'));
    if (opts.endpoint) args.push('-e', path.join(__dirname, 'pi-canvas.mjs'));
    const instructions = [
      opts.endpoint && canvasToolInstructions,
      !opts.canvasFiles && opts.workspaces?.length && 'Canvas working directories (JSON paths only, subject to the current permissions): ' + JSON.stringify(opts.workspaces),
      opts.workspaceInstructions,
    ].filter(Boolean).join('\n\n');
    if (instructions) args.push('--append-system-prompt', instructions);
    const env = { ...childEnv(), TD_CANVAS_FILE_DIRS: JSON.stringify(opts.fileDirs ?? []), TD_CANVAS_PERMISSION_MODE: opts.mode ?? '' };
    if (opts.endpoint) env.THOUGHTDAG_CANVAS_TURN = opts.endpoint;
    if (opts.relay) {
      args.push('-e', path.join(__dirname, 'pi-connection.mjs'));
      env.THOUGHTDAG_TURN_CONNECTION = JSON.stringify(opts.relay);
    }
    const command = piCommand(bin, args);
    this.proc = spawn(command.program, command.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc.stdout.on('data', (d) => this.feed(d.toString()));
    this.proc.stderr.on('data', (d) => this.log('[pi stderr] ' + d.toString().trim().slice(0, 400)));
    this.proc.on('error', (e) => { this.log('[pi] spawn error: ' + e.message); this.die('spawn error: ' + e.message); });
    this.proc.on('exit', (code, signal) => this.die(`pi exited (${signal || code})`));
    this.touch();
  }

  touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => { if (!this.listener) this.close(); }, IDLE_MS);
  }

  feed(chunk) {
    this.buf += chunk;
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
      if (!line.trim()) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { this.log('[pi] non-JSON line: ' + line.slice(0, 120)); continue; }
      this.dispatch(msg);
    }
  }

  dispatch(msg) {
    if (msg.type === 'response') {
      const p = msg.id !== undefined ? this.pending.get(msg.id) : undefined;
      if (p) { this.pending.delete(msg.id); p(msg); }
      return;
    }
    if (msg.type === 'extension_ui_request') {
      if (msg.method === 'input' && msg.title === piFileRequest) {
        const reply = { type: 'extension_ui_response', id: msg.id };
        let args;
        try { args = JSON.parse(msg.placeholder); } catch { /* cancelled below */ }
        if (this.files && args) {
          void this.files.call(args).then(result => this.write({ ...reply, value: JSON.stringify(result) }));
        } else this.write({ ...reply, cancelled: true });
        return;
      }
      // a question for the person — confirm, select, input, editor — goes to
      // the run as one `question` event; the canvas shows it on the node and
      // answers through `answer`. Fire-and-forget notices (notify, status,
      // widget, title) are not questions and get no answer.
      const method = String(msg.method ?? '');
      const KINDS = { confirm: 'confirm', select: 'select', input: 'input', editor: 'editor' };
      if (KINDS[method] && this.listener) {
        this.openDialogs.add(String(msg.id));
        // the guard appends a structured tail (paths, a directory to offer)
        // after U+241F; the person sees only the text before it
        const raw = String(msg.message ?? '');
        const cut = raw.indexOf('\u241F');
        let extra = {};
        if (cut >= 0) { try { extra = JSON.parse(raw.slice(cut + 1)); } catch { extra = {}; } }
        this.listener({
          type: 'question', kind: KINDS[method], id: msg.id, title: msg.title ?? '', message: cut >= 0 ? raw.slice(0, cut) : raw,
          options: Array.isArray(msg.options) ? msg.options.map(String) : [],
          placeholder: typeof msg.placeholder === 'string' ? msg.placeholder : null,
          prefill: typeof msg.prefill === 'string' ? msg.prefill : null,
          paths: Array.isArray(extra.paths) ? extra.paths : [], suggest: typeof extra.suggest === 'string' ? extra.suggest : null,
        });
        return;
      }
      if (KINDS[method]) {
        // nobody is listening: the dialog resolves to its default at once
        this.write({ type: 'extension_ui_response', id: msg.id, cancelled: true });
      }
      return;
    }
    if (msg.type !== 'canvas_tool_call') this.listener?.(msg);
  }

  write(obj) {
    try { this.proc.stdin.write(JSON.stringify(obj) + '\n'); return true; } catch { return false; }
  }

  /** Withdraw every question still waiting on the canvas: Pi resolves each
   *  with its default at once, so nothing dangles after a stop. */
  withdrawDialogs() {
    for (const id of this.openDialogs) this.write({ type: 'extension_ui_response', id, cancelled: true });
    this.openDialogs.clear();
  }

  send(cmd, timeoutMs = RESPONSE_MS) {
    if (this.dead) return Promise.reject(new Error('pi process is gone'));
    const id = String(this.nextId++);
    this.touch();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`pi did not answer ${cmd.type} in ${timeoutMs / 1000}s`)); }, timeoutMs);
      this.pending.set(id, (msg) => {
        clearTimeout(timer);
        if (msg.success === false) reject(new Error(msg.error || `pi refused ${cmd.type}`));
        else resolve(msg.data);
      });
      if (!this.write({ id, ...cmd })) { clearTimeout(timer); this.pending.delete(id); reject(new Error('pi stdin closed')); }
    });
  }

  /** Runs `fn` when no other run holds this process. */
  exclusive(fn) {
    const turn = this.busy.then(fn, fn);
    this.busy = turn.catch(() => {});
    return turn;
  }

  die(reason) {
    if (this.dead) return;
    this.dead = true;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    for (const p of this.pending.values()) p({ type: 'response', success: false, error: reason });
    this.pending.clear();
    this.listener?.({ type: 'process_exit', reason });
    this.listener = null;
    this.onExit(this);
  }

  close() {
    if (this.dead) return;
    try { this.proc.kill(); } catch { /* already gone */ }
  }
}

const { snapshotDir, diffSnapshots } = require('./fs-diff.cjs');

const textOf = (message) => (Array.isArray(message?.content) ? message.content : [])
  .filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('');

function createPiRuntime({ log } = {}) {
  const say = log || (() => {});
  const procs = new Map();     // workspace and permission scope → PiProcess
  const runs = new Map();      // runId → { proc, abort() }
  // Pi's thinking levels in its own words, from its own `--help`
  // (`--thinking <level>  Set thinking level: off, minimal, …`); read once
  let levelsPromise = null;
  const levelsOf = (b) => {
    if (!levelsPromise) levelsPromise = new Promise((resolve) => {
      const command = piCommand(b, ['--help']);
      execFile(command.program, command.args, { env: childEnv(), windowsHide: true, timeout: 8000, maxBuffer: 1 << 20 }, (_err, stdout) => {
        const m = String(stdout || '').match(/--thinking[^\n]*?level:\s*([a-z0-9_, -]+)/i);
        resolve(m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : []);
      });
    });
    return levelsPromise;
  };

  async function processFor(cwd, req, relay, endpoint) {
    const mode = req.permissionMode ?? (req.nativePermissions === true ? 'native' : null);
    const extra = req.additionalDirectories ?? [];
    const fileDirs = mode === 'native' ? [] : [...new Set([...(req.managedFileDirs ?? []), ...extra])];
    const canvas = path.resolve(cwd, '../..');
    const workspaces = req.additionalDirectories !== undefined && req.managedFileDirs?.includes(canvas) ? [canvas, ...extra] : extra;
    const { workspaceInstructions } = req;
    const canvasFiles = fileOnly(req) || (!!endpoint && req.canvasFiles === true);
    const key = relay || endpoint ? randomUUID() : JSON.stringify([cwd, mode, fileDirs, workspaces, workspaceInstructions, canvasFiles,
      canvasFiles && req.canvasFileScope?.nodeNumber]);
    if (!procs.has(key)) {
      const found = await findPi();
      if (!found.path) throw new Error(found.error || 'The local agent executable was not found on PATH or in the usual installation directories.');
      if (!procs.has(key)) procs.set(key, new PiProcess(found.path, cwd, {
        mode, fileDirs, workspaces, workspaceInstructions, canvasFiles, relay, endpoint, log: relay || endpoint ? undefined : say,
        onExit: (dead) => { relay?.close(); if (procs.get(key) === dead) procs.delete(key); },
      }));
    }
    const p = procs.get(key);
    p.reservations++;
    return p;
  }

  const modelEntry = (m) => ({
    provider: m.provider, id: m.id, name: m.name || m.id,
    authKind: m.oauth || ['openai-codex', 'github-copilot', 'google-gemini-cli', 'google-antigravity'].includes(m.provider) ? 'account' : 'api',
    reasoning: !!m.reasoning, vision: Array.isArray(m.input) && m.input.includes('image'),
  });

  return {
    /** Where pi is, or null. */
    available: async () => (await findPi()).path,

    /** Pi's configured models and its current default, asked of a
     *  sessionless process in the home directory. */
    async models() {
      const found = await findPi();
      const b = found.path;
      if (!b) return { installed: false, models: [], default: null, searched: found.searched, failures: found.failures, ...(found.error ? { error: found.error } : {}) };
      const key = '\0catalog';
      let p = procs.get(key);
      if (!p || p.dead) { p = new PiProcess(b, os.homedir(), { log: say, noSession: true, onExit: (d) => { if (procs.get(key) === d) procs.delete(key); } }); procs.set(key, p); }
      return p.exclusive(async () => {
        const [cat, state, levels] = await Promise.all([p.send({ type: 'get_available_models' }), p.send({ type: 'get_state' }), levelsOf(b)]);
        const defaultEffort = typeof state?.thinkingLevel === 'string' ? state.thinkingLevel : null;
        const models = (cat?.models ?? []).map((m) => ({ ...modelEntry(m), efforts: m.reasoning ? levels : [], defaultEffort: m.reasoning ? defaultEffort : null }));
        const cur = state?.model ? `${state.model.provider}/${state.model.id}` : null;
        return { installed: true, apiConnections: true, models, default: cur && models.some((m) => `${m.provider}/${m.id}` === cur) ? cur : (models[0] ? `${models[0].provider}/${models[0].id}` : null), thinkingLevel: state?.thinkingLevel ?? null };
      });
    },

    /**
     * One prompt on one session. `onEvent` receives Pi's session events as
     * they come, plus the shell's own: `session` (which session this run
     * writes to, before the prompt), `run_end` (with the final text), and
     * `run_error`. Resolves with the runId as soon as the run is accepted.
     */
    async run(req, onEvent) {
      const cwd = String(req.cwd || '');
      if (!cwd || !path.isAbsolute(cwd)) throw new Error('run needs an absolute cwd');
      await fsp.mkdir(cwd, { recursive: true });
      const runId = randomUUID();
      const relay = await openAgentConnection(req, 'pi');
      const emit = (event) => { try { onEvent({ runId, event }); } catch { /* renderer gone */ } };
      const canvas = createCanvasHost(req, emit);
      let proc;
      try { proc = await processFor(cwd, req, relay, await canvas?.connect()); }
      catch (error) { canvas?.close(); relay?.close(); throw error; }
      const aborter = { aborted: false };
      const files = fileOnly(req) ? fileChannel(emit) : null;
      runs.set(runId, { proc, files, canvas, abort: () => {
        aborter.aborted = true;
        files?.close();
        canvas?.close();
        if (files && proc.files !== files) return;
        proc.withdrawDialogs();
        proc.send({ type: 'abort' }).catch(() => {});
      } });

      void proc.exclusive(async () => {
        proc.files = files;
        let text = '';
        let ended;
        const finished = new Promise((resolve) => { ended = resolve; });
        // a turn that produces nothing for a long while — a command waiting
        // on stdin, a stuck process — is stopped, with the reason on the node;
        // a question waiting on the person does not count as silence
        const IDLE = Number(process.env.TD_AGENT_IDLE_MS) || 10 * 60 * 1000;
        let lastEvent = Date.now();
        let waitingOnPerson = false;
        const watchdog = setInterval(() => {
          if (waitingOnPerson || canvas?.waiting || Date.now() - lastEvent < IDLE) return;
          emit({ type: 'run_error', message: `no activity for ${IDLE >= 60000 ? Math.round(IDLE / 60000) + ' min' : Math.round(IDLE / 1000) + ' s'}; the turn was stopped` });
          proc.withdrawDialogs();
          proc.send({ type: 'abort' }).catch(() => {});
          setTimeout(() => ended('idle'), 5000);
        }, 15000);
        proc.listener = (event) => {
          lastEvent = Date.now();
          if (event.type === 'question') waitingOnPerson = true;
          if (event.type === 'question_answered') waitingOnPerson = false;
          if (event.type === 'message_end' && event.message?.role === 'assistant') text = textOf(event.message) || text;
          if (event.type === 'process_exit') { emit({ type: 'run_error', message: event.reason }); ended('exit'); return; }
          emit(event);
          if (event.type === 'agent_end') ended('end');
        };
        try {
          if (req.sessionPath) await proc.send({ type: 'switch_session', sessionPath: String(req.sessionPath) });
          if (req.forkEntryId) await proc.send({ type: 'fork', entryId: String(req.forkEntryId) });
          // A relay gets a new process. Recreating the session would reload the
          // extension after it removed the one-time credential from the environment.
          else if (!req.sessionPath && !relay && !canvas) await proc.send({ type: 'new_session' });
          if (req.model && typeof req.model === 'object' && req.model.provider && req.model.id) await proc.send({ type: 'set_model', provider: req.model.provider, modelId: req.model.id });
          // only a level Pi itself lists; an explicit thinkingLevel still wins
          const requested = relay ? relay.effort : req.effort;
          const level = req.thinkingLevel || (requested && (await levelsOf(proc.bin)).includes(requested) ? requested : null);
          if (level) await proc.send({ type: 'set_thinking_level', level });
          const state = await proc.send({ type: 'get_state' });
          if (relay && (state?.model?.provider !== relay.id || state.model.id !== relay.model.id)) {
            throw new Error('connection:invalid');
          }
          const session = { type: 'session', sessionId: state?.sessionId ?? null, sessionFile: state?.sessionFile ?? null,
            model: state?.model ? { provider: state.model.provider, id: state.model.id, name: state.model.name } : null, cwd };
          const effort = relay ? relay.effort : typeof state?.thinkingLevel === 'string' ? state.thinkingLevel : null;
          emit({ ...session, effort });
          const before = await snapshotDir(cwd).catch(() => null);
          if (aborter.aborted) { ended('aborted'); }
          else {
            // the prompt's response may follow the whole turn; the end is read from events
            proc.send({ type: 'prompt', message: String(req.prompt ?? ''), ...(Array.isArray(req.images) && req.images.length ? { images: req.images } : {}) }, 24 * 60 * 60 * 1000).catch((e) => { emit({ type: 'run_error', message: e.message }); ended('error'); });
          }
          const how = await finished;
          if (relay?.effort && relay.effort !== effort) emit({ ...session, effort: relay.effort });
          if (before) {
            const after = await snapshotDir(cwd).catch(() => null);
            if (after) {
              const d = diffSnapshots(before, after);
              if (d.changed.length || d.added.length || d.removed.length || d.truncated) emit({ type: 'fs_changes', ...d });
            }
          }
          emit({ type: 'run_end', text, how });
        } catch (e) {
          emit({ type: 'run_error', message: e instanceof Error ? e.message : String(e) });
          emit({ type: 'run_end', text, how: 'error' });
        } finally {
          clearInterval(watchdog);
          files?.close();
          proc.files = null;
          proc.withdrawDialogs();
          proc.listener = null;
          proc.reservations--;
          if (relay || canvas) { relay?.close(); canvas?.close(); proc.close(); }
          else if (!proc.dead) {
            proc.touch();
            // Pi fixes the system prompt at launch. Keep just one idle node
            // per canvas without interrupting running or queued turns.
            if (proc.workspaceInstructions && !proc.reservations) {
              for (const [key, idle] of procs) {
                if (idle === proc || idle.cwd !== cwd || !idle.workspaceInstructions || idle.reservations) continue;
                procs.delete(key);
                idle.close();
              }
            }
          }
          runs.delete(runId);
        }
      });
      return runId;
    },

    abort(runId) {
      const r = runs.get(runId);
      if (!r) return false;
      r.abort();
      return true;
    },

    /**
     * The person's answer to a question of a running turn:
     * { confirmed } for a confirm, { value } for select/input/editor,
     * { cancelled: true } to withdraw (the dialog's default applies).
     */
    answer(runId, requestId, response) {
      const r = runs.get(runId);
      if (!r) return false;
      const id = String(requestId);
      if (id.startsWith('files-')) return r.files?.answer(id, response) ?? false;
      if (id.startsWith('canvas-')) return r.canvas?.answer(id, response) ?? false;
      const a = response && typeof response === 'object' ? response : { confirmed: !!response };
      const wire = a.cancelled ? { type: 'extension_ui_response', id, cancelled: true }
        : typeof a.value === 'string' ? { type: 'extension_ui_response', id, value: a.value }
        : { type: 'extension_ui_response', id, confirmed: !!a.confirmed };
      const ok = r.proc.write(wire);
      r.proc.openDialogs.delete(id);
      if (ok) r.proc.listener?.({ type: 'question_answered', id, outcome: a.cancelled ? 'cancelled' : typeof a.value === 'string' ? 'answered' : (a.confirmed ? 'allowed-once' : 'rejected'), value: typeof a.value === 'string' ? a.value : null });
      return ok;
    },

    shutdown() {
      for (const run of runs.values()) { run.files?.close(); run.canvas?.close(); }
      for (const p of procs.values()) p.close();
      procs.clear();
    },
  };
}

module.exports = { createPiRuntime, findPi };
