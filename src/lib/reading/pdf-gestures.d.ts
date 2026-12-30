import type { ReadingSource } from './model';
import type { PdfActivityEntry } from './pdf-journal';
import type { PageSelection } from '../pdf-text-selection';

export interface PdfBook {
  project: string | null;
  id: string;
  file: string;
  key: string;
  source: ReadingSource;
  display?: { metric: 'time' | 'count'; period: { from?: string; to?: string } };
}
export interface Paper {
  book: PdfBook;
  el: HTMLElement;
  view: HTMLElement;
  sc: HTMLElement;
  zoom: number;
  factor: number;
  detail: boolean;
  reviewing?: boolean;
  tools?: HTMLElement;
  waveSlot?: HTMLElement;
  waveGroup?: HTMLElement;
}
export interface Registration {
  el: HTMLElement;
  source: ReadingSource;
  project: string | null;
  detail: boolean;
  onSelection: (active: boolean) => void;
  zoom: number;
}
export interface GestureEngine {
  mount: (registration: Registration) => () => void;
  dispose: () => void;
  pauseReading: () => void;
  dismiss: (el: HTMLElement) => void;
  annotate: (el: HTMLElement, pages: Pick<PageSelection, 'page' | 'rects' | 'text'>[], range?: Range) => void;
  view: (id: string, detail: boolean, file?: string) => Paper | undefined;
  open: (v: Paper) => void;
  close: (v: Paper, focus?: boolean) => void;
  sync: (v: Paper) => void;
  entries: (v: Paper) => Promise<PdfActivityEntry[]>;
  pageAt: (v: Paper, y: number) => HTMLElement | undefined;
  visible: (v: Paper) => { left: number; top: number; right: number; bottom: number; width: number; height: number } | undefined;
  indexPage: (layer: HTMLElement) => { page: number; spans: { span: HTMLElement; node: Text; start: number }[]; text: string };
}
export function createGestureEngine(services: {
  language: string;
  pref: <T>(key: string, fallback: T) => T;
  save: (key: string, value: unknown) => void;
  canRecord: (book: PdfBook) => boolean;
}): GestureEngine;
