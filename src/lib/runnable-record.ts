import type { ThoughtData } from '../types';

/** A canvas execution is a source document with an observed result, even
 * when the process succeeded without printing anything. */
export function runnableRecord(data: ThoughtData): string {
  const { stepKind, question, response, runResult } = data;
  const lines = [`[${stepKind} source]`, question];
  if (!runResult) return [...lines, '[Not run]'].join('\n');
  if (runResult.source !== question) lines.push('[Source of last run]', runResult.source);
  const exit = runResult.exitCode === null ? '' : `, exit ${runResult.exitCode}`;
  lines.push(`[Recorded output: ${runResult.status}${exit}]`, response);
  return lines.join('\n');
}
