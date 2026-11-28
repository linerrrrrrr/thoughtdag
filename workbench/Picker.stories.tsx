import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { DraftExecutionPicker } from '../src/components/ui/ModelPicker';
import { modelExecutionKind, supportedAgentOptions } from '../src/lib/node-execution';
import { catalogModel } from '../src/lib/model-sources';
import { setModelsCache, type ModelInfo } from '../src/lib/use-models';
import { useUiStore } from '../src/lib/ui-store';
import { useI18n } from '../src/i18n';
import type { AgentTurnOptions } from '../src/types';
import { ComponentCard } from './ComponentCard';

const initialModel = 'codex/codex/gpt-6.2-sol';
const models: ModelInfo[] = [
  { id: initialModel, provider: '__agent__', name: 'GPT-6.2-Sol', vision: true,
    efforts: ['low', 'medium', 'high', 'max'], defaultEffort: 'high', supportsFast: true },
  { id: 'codex/codex/gpt-6.2-astra', provider: '__agent__', name: 'GPT-6.2-Astra', vision: true,
    efforts: ['medium', 'high', 'max'], defaultEffort: 'high', supportsFast: true },
  { id: 'example-chat', provider: 'API', sourceId: 'example-api', sourceLabel: 'API',
    name: 'Chat', vision: false },
];

function PickerExample({ cardId, scenario }: {
  cardId: 'source-picker' | 'source-row' | 'model-panel';
  scenario: string;
}) {
  const [selection, setSelection] = useState<{ model: string; options?: AgentTurnOptions }>({
    model: initialModel, options: { effort: 'max' },
  });
  const showDestination = useUiStore(state => state.apiKeyModalOpen);
  const destination = useUiStore(state => state.apiKeyModalSection);
  const zh = useI18n(state => state.lang === 'zh');
  return <ComponentCard cardId={cardId} scenario={scenario}>
    <div className="landing-composer" style={{ width: 'min(100%, 32rem)' }}>
      <div className="landing-execution" data-workbench-picker>
        <DraftExecutionPicker variant="landing" models={models} value={selection.model}
          kind={modelExecutionKind(selection.model)} agentOptions={selection.options}
          onPick={model => setSelection(previous => ({ model, options: modelExecutionKind(model) === 'codex'
            ? supportedAgentOptions(previous.options, catalogModel(models, model)) : undefined }))}
          onAgentOptionsChange={options => setSelection(previous => ({ ...previous, options }))} />
      </div>
      {showDestination && <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-2 text-control">
        <span role="status">{zh ? '目标设置页' : 'Settings destination'} · {destination === 'agents'
          ? (zh ? 'Agent 连接' : 'Agent connections') : (zh ? 'API 连接' : 'API connections')}</span>
        <button type="button" className="rounded-control px-2 py-1 text-accent hover:bg-wash"
          onClick={() => useUiStore.getState().setApiKeyModalOpen(false)}>{zh ? '关闭' : 'Dismiss'}</button>
      </div>}
    </div>
  </ComponentCard>;
}

const meta = {
  id: 'source-picker',
  title: '输入区/来源选择器',
  component: PickerExample,
  args: { cardId: 'source-picker', scenario: '收起' },
  beforeEach: () => {
    // Seed the production catalog before its first subscriber requests providers or a desktop bridge.
    setModelsCache({ models, default: initialModel, agentsPending: false });
    useUiStore.getState().setApiKeyModalOpen(false);
    return () => useUiStore.getState().setApiKeyModalOpen(false);
  },
} satisfies Meta<typeof PickerExample>;

export default meta;
type Story = StoryObj<typeof meta>;

function button(scope: ParentNode, selector: string) {
  const element = scope.querySelector<HTMLButtonElement>(selector);
  if (!element) throw new Error(`Expected picker control ${selector}`);
  return element;
}

const agentButton = '[data-workbench-picker] [data-node-execution-option="codex"]';

export const Closed: Story = { name: '收起' };

export const SourceRow: Story = {
  name: 'Codex 已选中',
  args: { cardId: 'source-row', scenario: '已选中' },
  play: async ({ canvasElement, userEvent }) => {
    await userEvent.click(button(canvasElement, agentButton));
  },
};

export const ViaSource: Story = {
  name: '从来源进入模型设置',
  args: { cardId: 'model-panel', scenario: '从来源进入' },
  play: async ({ canvasElement, userEvent }) => {
    const trigger = button(canvasElement, agentButton);
    await userEvent.click(trigger);
    const panel = canvasElement.ownerDocument.getElementById(trigger.getAttribute('aria-controls') ?? '');
    if (!panel) throw new Error('Expected the source list to open');
    await userEvent.click(button(panel, '[data-draft-model-source="agent/Codex"]'));
  },
};

export const Direct: Story = {
  name: '直接打开模型设置',
  args: { cardId: 'model-panel', scenario: '从模型名进入' },
  play: async ({ canvasElement, userEvent }) => {
    await userEvent.click(button(canvasElement, '[data-workbench-picker] [data-model-picker-trigger]'));
  },
};
