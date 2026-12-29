import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import CanvasSettingSwitch from '../src/components/CanvasSettingSwitch';
import { useT } from '../src/i18n';
import { ComponentCard } from './ComponentCard';

function SwitchExample({ initial, disabled, scenario }: { initial: boolean; disabled: boolean; scenario: string }) {
  const [checked, setChecked] = useState(initial);
  const t = useT();
  return <ComponentCard cardId="setting-switch" scenario={scenario}>
    <div className="rounded-content border border-line bg-card p-4" style={{ width: 'min(100%, 24rem)' }}>
      <CanvasSettingSwitch label={t('toolbar.menuAnnotationsShow')} description={t('settingsCanvas.annotationsHint')} checked={checked}
        helpPlacement="above" disabled={disabled} onChange={() => setChecked(previous => !previous)} />
    </div>
  </ComponentCard>;
}

const meta = {
  id: 'setting-switch',
  title: '基础控件/设置开关',
  component: SwitchExample,
  args: { initial: false, disabled: false, scenario: '关闭' },
} satisfies Meta<typeof SwitchExample>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Off: Story = { name: '关闭' };
export const On: Story = { name: '开启', args: { initial: true, scenario: '开启' } };
export const Disabled: Story = { name: '禁用', args: { disabled: true, scenario: '禁用' } };
