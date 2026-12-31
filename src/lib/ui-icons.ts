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

export const sideChatIconProps = { size: 15, strokeWidth: 2.05, 'aria-hidden': true, 'data-cursor': 'inherit' } as const;

export const SideCardIcon = createLucideIcon('SideCard', [
  ['rect', { x: '6.3', y: '7.8', width: '15.9', height: '12.7', rx: '2.55', key: 'front' }],
  ['path', { d: 'M2.75 16 1.4 8.35Q1 5.8 3.45 5.35L14 3.5Q16.1 3.1 16.85 5', key: 'back' }],
]);

export const SideBranchIcon = createLucideIcon('SideBranch', [
  ['path', { d: 'M2.5 17.5H21M4 17.5C12.5 17.5 10.5 6.5 18 6.5H21M17.5 3 21 6.5 17.5 10', key: 'branch' }],
]);
