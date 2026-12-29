import { useRef, useState } from 'react';
import { CanvasPopup } from './canvas-popup';
import { Check, ChevronDown, ArrowLeftRight } from 'lucide-react';
import { gradient, names, type Palette } from './palette';
export function ColorMenu({
  config,
  setConfig,
  tryName,
  isTime,
  en,
  limit,
}: {
  limit: string;
  config: Palette;
  setConfig: (p: Palette) => void;
  tryName: (name: string) => void;
  isTime: boolean;
  en: boolean;
}) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLElement>(null),
    btn = useRef<HTMLButtonElement>(null);
  const { name, rev, opacity } = config;
  const [peek, setPeek] = useState('');
  function sample(n: string) {
    setPeek(n);
    tryName(n);
  }
  function close(focus = false) {
    sample('');
    setOpen(false);
    if (focus) btn.current?.focus({ preventScroll: true });
  }
  function pick(n: string) {
    setConfig({ ...config, name: n });
    close(true);
  }
  function move(e: React.KeyboardEvent) {
    if (!(e.target instanceof HTMLElement)) return;
    if (e.key === 'Escape' || e.key === 'Tab') return;
    e.stopPropagation();
    if (e.target.tagName === 'INPUT') return;
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
    e.preventDefault();
    if (!open) setOpen(true);
    const active = e.target.dataset.choice ?? '';
    let pos = names.indexOf(active);
    if (pos === -1) pos = names.indexOf(name);
    else pos = (pos + (e.key === 'ArrowUp' ? -1 : 1) + names.length) % names.length;
    if (e.key === 'Home') pos = 0;
    if (e.key === 'End') pos = names.length - 1;
    requestAnimationFrame(() =>
      dialog.current?.querySelector<HTMLButtonElement>('[data-choice="' + names[pos] + '"]')?.focus(),
    );
  }
  const display = (s: string) => (en && s === '阅读紫' ? 'Violet' : s);
  const now = peek || name;
  const min = isTime ? (en ? '0 s' : '0 秒') : en ? '0' : '0 次';
  const max = limit;
  return (
    <div className="rc-style nodrag nopan">
      <div className="rc-colors">
        <span className="rc-label">{en ? 'Palette' : '热力图色带'}</span>
        <div className="color-root" onKeyDown={move}>
          <button
            className="legend"
            aria-label={(en ? 'Palette, ' : '更换色带，当前为 ') + display(name)}
            ref={btn}
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => (open ? close() : setOpen(true))}
          >
            <span>{display(now)}</span>
            <ChevronDown size={14} />
          </button>
          {open && (
            <CanvasPopup
              trigger={btn}
              panel={dialog}
              close={close}
              label={en ? 'Palette' : '热力图色带'}
              className="colors-pop"
              onMouseLeave={() => sample('')}
            >
              <div className="choices" role="group" aria-label={en ? 'Palette' : '配色'} onMouseLeave={() => sample('')}>
                {names.map((n) => (
                  <button
                    key={n}
                    data-choice={n}
                    aria-pressed={name === n}
                    onFocus={(e) => {
                      if (e.currentTarget.matches(':focus-visible')) sample(n);
                    }}
                    onPointerEnter={(e) => {
                      if (e.pointerType === 'mouse') sample(n);
                    }}
                    onClick={() => pick(n)}
                  >
                    <span>{display(n)}</span>
                    <i style={{ background: gradient(n, rev) }} />
                    {name === n && <Check size={16} />}
                  </button>
                ))}
              </div>
            </CanvasPopup>
          )}
        </div>
        <div className="rc-key text-meta" data-tooltip={en ? 'Unrecorded text stays clear' : '没有记录的文字保持原样'}>
          <span>{min}</span>
          <i className="spectrum" style={{ background: gradient(now, rev) }} />
          <span>{max}</span>
        </div>
        <button
          className="reverse"
          aria-label={en ? 'Reverse palette' : '反转色带'}
          aria-pressed={rev}
          onClick={() => setConfig({ ...config, rev: !rev })}
        >
          <ArrowLeftRight size={16} />
        </button>
      </div>
      <label className="opacity">
        <span className="rc-label">{en ? 'Opacity' : '不透明度'}</span>
        <input
          type="range"
          aria-label={en ? 'Heatmap opacity' : '热力图不透明度'}
          min="10"
          max="50"
          step="1"
          value={opacity}
          onChange={(e) => setConfig({ ...config, opacity: Number(e.target.value) })}
        />
        <output>{opacity}%</output>
      </label>
    </div>
  );
}
