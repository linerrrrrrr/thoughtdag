import type { ProjectMeta } from '../../store/projects';
import type { AgentPermissionMode, AgentRuntime } from '../../types';
import { ensureCanvasWorkspace } from '../canvas-workspace';
import { normalizedHostPath, parseAgentCwd, sameHostPath } from './cwd-path';

/** Both the visible canvas folder and the agent's private cwd belong to the fixed row. */
function fixedPaths(workspace?: string | null): Set<string> {
  if (!workspace) return new Set();
  const root = normalizedHostPath(workspace).replace(/\/\.thoughtdag\/work$/, '');
  return new Set([root, root + '/.thoughtdag/work']);
}

/** Only explicitly shared folders are eligible. A transcript's cwd, a legacy
 * single-runtime selection and Pi's approval list grant no additional access. */
export function agentDirectories(project?: ProjectMeta, workspace?: string | null): string[] {
  const seen = fixedPaths(workspace);
  const paths: string[] = [];
  if (!Array.isArray(project?.agentDirectories)) return paths;
  for (const value of project.agentDirectories) {
    const path = typeof value === 'string' && parseAgentCwd(value);
    if (!path) continue;
    const key = normalizedHostPath(path);
    if (seen.has(key)) continue;
    seen.add(key);
    paths.push(path);
  }
  return paths;
}

/** A stored "native" explicitly clears an inherited legacy canvas override. */
export function agentPermission(project: ProjectMeta | undefined, runtime: AgentRuntime): AgentPermissionMode {
  const mode = project?.agentPermissionModes?.[runtime] ?? (runtime === 'copilot' ? undefined : project?.agentGuard?.mode);
  if (mode === 'auto') return runtime === 'pi' ? 'ask' : 'auto';
  return mode === 'allow' || mode === 'ask' ? mode : 'native';
}

function sharedDirectories(agentDirectories: string[]) {
  const revision = crypto.randomUUID();
  const agentWorkspaceRevisions: Record<AgentRuntime, string> = { codex: revision, copilot: revision, pi: revision, 'claude-code': revision };
  return { agentDirectories, agentWorkspaceRevisions };
}

export async function addAgentDirectory(canvasId: string, input: string): Promise<'added' | 'duplicate' | 'invalid' | 'unavailable'> {
  const path = parseAgentCwd(input);
  if (!path) return 'invalid';
  if (window.desktopAgents?.capabilities?.additionalDirectories === false) return 'unavailable';
  const { useProjects, editProjectAgentSettings } = await import('../../store/projects');
  const active = () => !useProjects.getState().switching && useProjects.getState().activeId === canvasId;
  if (!active()) return 'unavailable';
  const workspace = await ensureCanvasWorkspace(canvasId, 'agent');
  if (!workspace || !active()) return 'unavailable';
  if (fixedPaths(workspace).has(normalizedHostPath(path))) return 'duplicate';
  let added = false;
  await editProjectAgentSettings(canvasId, project => {
    const paths = agentDirectories(project, workspace);
    added = !paths.some(item => sameHostPath(item, path));
    return added ? sharedDirectories([...paths, path]) : {};
  });
  return added ? 'added' : 'duplicate';
}

export async function removeAgentDirectory(canvasId: string, path: string): Promise<void> {
  const { editProjectAgentSettings } = await import('../../store/projects');
  await editProjectAgentSettings(canvasId, project => {
    const paths = agentDirectories(project);
    const remaining = paths.filter(item => !sameHostPath(item, path));
    return paths.length === remaining.length ? {} : sharedDirectories(remaining);
  });
}
