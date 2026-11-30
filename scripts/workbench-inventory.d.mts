export function syncWorkbenchInventory(root?: string, options?: {
  check?: boolean;
  cache?: Map<string, { source: string; rows: unknown[] }>;
}): { count: number; changed: string[] };
export function isInventoryInput(file: string): boolean;
