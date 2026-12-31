import { CodeXml, File, FileCode2, FileImage, FilePenLine, FileText, Frame, Link2, MessageCircleQuestion, Notebook, ScrollText, SquareTerminal, Table2 } from 'lucide-react';
import { fileIdentity } from './file-identity';
import { FileVideo, Folder, ListChecks } from 'lucide-react';

export const nodeKindIcons = {
  qa: MessageCircleQuestion,
  todo: ListChecks,
  markdown: FilePenLine,
  rules: ScrollText,
  file: FileText,
  folder: Folder,
  link: Link2,
  frame: Frame,
  python: FileCode2,
  'notebook-cell': Notebook,
  cli: SquareTerminal,
} as const;

export const creationIcons = {
  document: nodeKindIcons.file,
  emptyDocument: File,
  code: CodeXml,
} as const;

export const fileKindIcons = {
  video: FileVideo,
  document: FileText,
  table: Table2,
  notebook: Notebook,
  image: FileImage,
  code: FileCode2,
} as const;

export function fileIconFor(name: string, mime?: string) {
  return fileKindIcons[fileIdentity(name, mime).kind];
}
