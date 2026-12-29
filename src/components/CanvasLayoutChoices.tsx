import { useId, type ReactNode } from 'react';
import './CanvasLayoutPanel.css';

type Props<V extends string> = {
  label: string;
  value: V;
  choices: { value: V; label: string; preview?: ReactNode; disabled?: boolean }[];
  disabled?: boolean;
  optionMarker?: `data-${string}`;
  onChange: (value: V) => void;
};

export default function CanvasLayoutChoices<V extends string>({ label, value, choices, onChange, optionMarker, ...attributes }: Props<V>) {
  const name = useId();
  return <fieldset className="canvas-layout-field" {...attributes} data-cursor="native">
    <legend id={name}>{label}</legend>
    <div className="canvas-layout-choices" role="radiogroup" aria-labelledby={name} style={{ gridTemplateColumns: `repeat(${choices.length}, minmax(0, 1fr))` }}>
      {choices.map(choice => <label key={choice.value} className="canvas-layout-choice">
        <input type="radio" name={name} value={choice.value} checked={value === choice.value} {...(optionMarker && { [optionMarker]: choice.value })}
          disabled={choice.disabled} onChange={() => onChange(choice.value)} />
        <span>{choice.preview}{choice.label}</span>
      </label>)}
    </div>
  </fieldset>;
}
