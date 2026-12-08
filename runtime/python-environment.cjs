'use strict';

const { spawn } = require('node:child_process');
const { pythonCommand } = require('./node-runner.cjs');

async function pythonJson(pythonPath, script, source = '', cwd, signal) {
  const { command, args } = await pythonCommand(pythonPath);
  return new Promise((resolve, reject) => {
    const child = spawn(command, [...args, '-c', script], { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let errorText = '';
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (error) { child.kill(); reject(error); } else resolve(value);
    };
    const abort = () => finish(new Error('The environment check was cancelled.'));
    const timer = setTimeout(() => finish(new Error('The selected Python interpreter did not respond.')), 8000);
    child.once('error', error => finish(error));
    child.stdin.on('error', () => {});
    child.stdout.on('data', chunk => {
      output += chunk.toString('utf8');
      if (output.length > 256 * 1024) finish(new Error('The Python environment check exceeded its output limit.'));
    });
    child.stderr.on('data', chunk => { errorText = (errorText + chunk.toString('utf8')).slice(-8192); });
    child.once('close', code => {
      if (code !== 0) return finish(new Error(errorText || `The Python environment check exited (${code}).`));
      try { finish(null, JSON.parse(output)); }
      catch { finish(new Error('The selected interpreter did not return a valid Python environment.')); }
    });
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    child.stdin.end(source);
  });
}

async function probePython(pythonPath) {
  try {
    const info = await pythonJson(pythonPath, 'import json,sys\nprint(json.dumps({"pythonPath":sys.executable,"version":sys.version.split()[0]}))');
    return { ...info, available: true };
  } catch (error) { return { available: false, pythonPath: pythonPath || '', error: error.message }; }
}

async function diagnoseSyntax({ source, pythonPath, cwd, signal }) {
  const script = [
    'import ast,json,sys',
    'try:',
    '    ast.parse(sys.stdin.read(), filename="<node>")',
    '    print(json.dumps({"diagnostics":[]}))',
    'except SyntaxError as error:',
    '    print(json.dumps({"diagnostics":[{"message":error.msg,"line":error.lineno or 1,"column":error.offset or 1,"endLine":getattr(error,"end_lineno",None) or error.lineno or 1,"endColumn":getattr(error,"end_offset",None) or (error.offset or 1)+1,"severity":"error"}]}))',
  ].join('\n');
  return { provider: 'python-ast', scope: 'local', ...(await pythonJson(pythonPath, script, source, cwd, signal)) };
}

module.exports = { probePython, diagnoseSyntax };
