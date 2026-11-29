import { create } from 'zustand';

export interface CardOwner {
  token: symbol;
  name: string;
  placement: 'left' | 'right' | 'modal';
  suspend: () => void;
}

/** Toolbar cards and working inspectors share one slot without a hidden back stack. */
export const useCanvasToolCards = create<{ active: CardOwner | null }>(() => ({ active: null }));
