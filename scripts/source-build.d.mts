export function sourceKey(root: string, env: NodeJS.ProcessEnv, mode: string, base: string, desktop?: boolean): string;
export function recordWebBuild(root: string, outDir: string, key: string, files: string[], publicDir: string | false): void;
export function ensureSourceBuild(options: {
  root: string;
  env?: NodeJS.ProcessEnv;
  outDir?: string;
  mode?: string;
  base?: string;
  desktop?: boolean;
  verifyOnly?: boolean;
  syncDependencies?: boolean;
  onReady?: (result: SourceBuild) => void | Promise<void>;
}): Promise<SourceBuild>;

interface SourceBuild { outDir: string; key: string; built: boolean; files: string[] }
