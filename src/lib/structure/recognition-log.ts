import type { ContextMessage } from '../api';
import { updateStructuredReply, type StructuredReply } from '../answer-assets';

export interface RecognitionAttempt extends StructuredReply {
  messages: ContextMessage[];
  baseInstructions?: string;
  requested: string;
  model?: string;
  batch?: { part: number; total: number };
  startedAt: number;
  dispatchedAt?: number;
  endedAt?: number;
  state: 'preparing' | 'waiting' | 'receiving' | 'complete' | 'stopped' | 'timeout' | 'failed' | 'incomplete' | 'mismatch';
  updates: number;
}

// Only the small live readouts subscribe. A token must not rerender the PDF
// and the entire chapter tree. The history contains one snapshot per attempt.
export class RecognitionLog {
  private entries: RecognitionAttempt[];
  private listeners = new Set<() => void>();
  constructor(entries: RecognitionAttempt[] = []) { this.entries = entries; }
  snapshot = () => this.entries;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  begin(entry: RecognitionAttempt) {
    const index = this.entries.length;
    const update = (change: Partial<RecognitionAttempt>) => {
      const next = updateStructuredReply(this.entries[index], change);
      this.entries = [...this.entries.slice(0, index), next];
      this.listeners.forEach(listener => listener());
    };
    update(entry);
    return update;
  }
}
