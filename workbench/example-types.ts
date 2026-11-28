import type { ComponentType } from 'react';

export interface Example {
  title: string;
  group: string;
  description: string;
  render: ComponentType;
  source?: string;
}
