import inventory from './generated/inventory.json';
import type { Example } from './example-types';

export interface Registered {
  key:string; symbol:string; group:string; file:string; storyId:string;
  preview?:string;
  title?:string; category?:string; description?:string; selector?:string; ownsWhitespace?:boolean;
}
export const components: Registered[] = inventory;
export const byKey = new Map(components.map(item => [item.key,item]));

export async function loadExamples(group:string): Promise<Record<string,Example>> {
  switch(group) {
    case 'canvas': return (await import('./examples/canvas')).canvasExamples;
    case 'content': return (await import('./examples/content')).contentExamples;
    case 'controls': return (await import('./examples/controls')).controlsExamples;
    case 'workspace': return (await import('./examples/workspace')).workspaceExamples;
    default: throw new Error('Unknown example group: ' + group);
  }
}
