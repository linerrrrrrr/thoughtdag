import type { SourceFile } from 'typescript';

export interface DesignSources {
  files: string[];
  sources: ReadonlyMap<string, SourceFile>;
}

export function readDesignSources(root: string, include?: (path: string) => boolean): DesignSources;
