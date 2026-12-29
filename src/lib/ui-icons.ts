import { createLucideIcon } from 'lucide-react';

export {
  Cable as ApiSourceIcon,
  Cpu as ModelIcon,
  Image as ImageInputIcon,
  Scale as JudgeIcon,
  Settings as SettingsIcon,
  SquareTerminal as AgentSourceIcon,
} from 'lucide-react';

export const NodePulseIcon = createLucideIcon('NodePulse', [
  ['path', { d: 'M3 9V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v3M3 16v2a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-2', key: 'node' }],
  ['path', { d: 'M2 13h5l3-6 4 10 3-6 1 2h4', key: 'pulse' }],
]);
