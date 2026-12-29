import type { DesignSources } from './check-design-sources.mjs';

export function inspectControls(snapshot: DesignSources): { issues: string[], files: number, count: number };
