import { create } from 'zustand';
import type { ChatPassage } from './side-chat-selection';

export type ChatTarget = { nodeId: string; id: string; reader?: ChatPassage };
type Request = {
  trigger: HTMLButtonElement | null;
  target: ChatTarget | null;
  recent: ChatTarget | null;
};

export const useChatRequest = create<Request>(() => ({ trigger: null, target: null, recent: null }));
export function showThread(target: ChatTarget, trigger = useChatRequest.getState().trigger) {
  useChatRequest.setState({ trigger, target, recent: target });
}
