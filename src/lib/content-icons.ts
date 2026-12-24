import { CodeXml, File, FileCode2, FileImage, FilePenLine, FileText, Frame, Link2, MessageCircleQuestion, Minimize2, Notebook, ScrollText, SquareTerminal, Table2, UserRound } from 'lucide-react';
import { fileIdentity } from './file-identity';

export const nodeKindIcons = {
  qa: MessageCircleQuestion,
  human: UserRound,
  prompt: SquareTerminal,
  markdown: FilePenLine,
  rules: ScrollText,
  file: FileText,
  link: Link2,
  frame: Frame,
  python: FileCode2,
  'notebook-cell': Notebook,
  cli: SquareTerminal,
  distill: Minimize2,
} as const;

export const creationIcons = {
  document: nodeKindIcons.file,
  emptyDocument: File,
  code: CodeXml,
} as const;

export const fileKindIcons = {
  document: FileText,
  table: Table2,
  notebook: Notebook,
  image: FileImage,
  code: FileCode2,
} as const;

export function fileIconFor(name: string, mime?: string) {
  return fileKindIcons[fileIdentity(name, mime).kind];
}
