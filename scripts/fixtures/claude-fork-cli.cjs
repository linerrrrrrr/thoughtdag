// Offline stream-json peer. Its only inputs are the fixture turn and the
// CLI flags/stdin emitted by the real Claude runtime.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { randomUUID } = require('node:crypto');

const args = process.argv.slice(2);
const flag = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined;
const reply = event => process.stdout.write(JSON.stringify(event) + '\n');

const lines = readline.createInterface({ input: process.stdin });
lines.once('line', line => {
  const prompt = JSON.parse(line).message.content[0].text;
  fs.writeFileSync(process.env.TRACE_FILE, JSON.stringify({ args, prompt }));
  if (prompt === 'unsupported') {
    process.stderr.write("warning: test CLI\nerror: unknown option '--resume-session-at'\n", () => process.exit(1));
    return;
  }
  if (prompt === 'missing') {
    reply({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '',
      errors: ['No message found for the requested entry'] });
    process.stdout.end(() => process.exit(1));
    return;
  }
  const resumed = flag('--resume');
  const sessionId = args.includes('--fork-session') ? randomUUID() : resumed;
  const sessionFile = path.join(process.env.SESSION_DIR, sessionId + '.jsonl');
  const original = fs.readFileSync(path.join(process.env.SESSION_DIR, resumed + '.jsonl'), 'utf8')
    .trim().split('\n').map(line => JSON.parse(line));
  const cutoff = flag('--resume-session-at');
  const end = cutoff ? original.findIndex(row => row.uuid === cutoff) : original.length - 1;
  if (end < 0) throw new Error('Fixture could not find cutoff ' + cutoff);
  if (cutoff) {
    const prefix = original.slice(0, end + 1).map(row => JSON.stringify({ ...row, sessionId }));
    fs.writeFileSync(sessionFile, prefix.join('\n') + '\n');
  }
  reply({ type: 'system', subtype: 'init', session_id: sessionId });
  const finish = () => {
    const questionId = randomUUID();
    const rows = [
      { uuid: questionId, parentUuid: original[end].uuid, type: 'user', sessionId, cwd: process.cwd(), message: { content: prompt } },
      { uuid: randomUUID(), parentUuid: questionId, type: 'assistant', sessionId, cwd: process.cwd(), message: { content: 'done' } },
    ];
    fs.appendFileSync(sessionFile, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    reply({ type: 'result', subtype: 'success', result: 'done' });
    process.stdout.end(() => process.exit(0));
  };
  if (prompt === 'follow up') {
    const call = (id, name, input, content, error = false) => {
      reply({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
      reply({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: error }] } });
    };
    call('plot', 'Read', { file_path: 'plot.png' }, [{ type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB' + 'A'.repeat(6000) } }]);
    call('command', 'Bash', { command: 'echo example.png' }, 'example.png');
    call('missing', 'view_image', { path: 'not-read.png' }, 'missing', true);
    finish();
  } else if (prompt === 'check permission') {
    lines.once('line', finish);
    reply({ type: 'control_request', request_id: 'permission', request: {
      subtype: 'can_use_tool', tool_name: 'Fixture', input: {},
      permission_suggestions: [{ type: 'addRules', rules: [{ toolName: 'Fixture' }] }],
    } });
  } else if (prompt === 'hold') {
    fs.writeFileSync(process.env.TRACE_FILE + '.ready', '');
    const poll = setInterval(() => {
      if (fs.existsSync(process.env.TRACE_FILE + '.release')) { clearInterval(poll); finish(); }
    }, 15);
    setTimeout(() => process.exit(1), 8000).unref();
  } else finish();
});
