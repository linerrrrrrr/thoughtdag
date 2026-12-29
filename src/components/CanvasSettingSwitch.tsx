import { useId, type ButtonHTMLAttributes, type ReactNode } from 'react';
import SettingsHelp from './ui/SettingsHelp';
import './CanvasLayoutPanel.css';

type Props = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange'> & {
  label: string;
  labelAction?: ReactNode;
  description?: string;
  helpPlacement?: 'above' | 'below';
  checked: boolean;
  onChange: () => void;
};

export default function CanvasSettingSwitch({ label, labelAction, description, helpPlacement, checked, onChange, ...attributes }: Props) {
  const id = useId();
  const labelId = `${id}-label`;
  const hintId = `${id}-hint`;
  const caption = <label id={labelId} htmlFor={id} className="text-control font-medium">{label}</label>;
  const help = helpPlacement && description &&
    <SettingsHelp id={hintId} label={label} hint={description} above={helpPlacement === 'above'} />;
  return <div className="canvas-routing-toggle" role="group" aria-labelledby={labelId}>
    <div className={help ? 'min-w-0 grow' : 'min-w-0'} data-tooltip-inline={help ? '' : undefined}>
      {labelAction || help ? <div className="flex items-center">{caption}{labelAction}{help}</div> : caption}
      {description && !helpPlacement && <p id={hintId} className="mt-1 text-control text-ink-muted">{description}</p>}
    </div>
    <button {...attributes} id={id} type="button" role="switch" aria-checked={checked}
      aria-describedby={[attributes['aria-describedby'], description && hintId].filter(Boolean).join(' ') || undefined}
      onClick={onChange} className="canvas-routing-switch">
      <span className="canvas-routing-switch-track"><span /></span>
    </button>
  </div>;
}
