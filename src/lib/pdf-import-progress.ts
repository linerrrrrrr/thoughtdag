import { create } from 'zustand';
import type { PdfImportProgress } from './attachments';

type Task = { token: string; name: string; progress: PdfImportProgress };
const useProgress = create<{ nodes: Record<string, Task[]> }>(() => ({ nodes: {} }));

export function reportPdfImport(nodeId: string, token: string, name: string, progress: PdfImportProgress): void {
  useProgress.setState(({ nodes }) => {
    const tasks = nodes[nodeId] ?? [];
    const index = tasks.findIndex(task => task.token === token);
    const next = [...tasks];
    if (index < 0) next.push({ token, name, progress });
    else next[index] = { token, name, progress };
    return { nodes: { ...nodes, [nodeId]: next } };
  });
}

export function finishPdfImport(nodeId: string, token: string): void {
  useProgress.setState(({ nodes }) => {
    const next = (nodes[nodeId] ?? []).filter(task => task.token !== token);
    if (next.length) return { nodes: { ...nodes, [nodeId]: next } };
    const remaining = { ...nodes };
    delete remaining[nodeId];
    return { nodes: remaining };
  });
}

export function usePdfImportProgress(nodeId: string): Task | undefined {
  return useProgress(state => state.nodes[nodeId]?.[0]);
}
