import { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';

export function CopyNameButton({ name, showLabel = false }: { name: string; showLabel?: boolean }) {
  const [status, setStatus] = useState<'ready' | 'copied' | 'manual'>('ready');
  const manualInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (status === 'copied') {
      const timer = window.setTimeout(() => setStatus('ready'), 2000);
      return () => window.clearTimeout(timer);
    }
  }, [status]);

  const action = '复制「' + name + '」的名称';
  return <>
    <button type="button" className="pi-icon pi-copy-name" aria-label={action} title={action} onClick={async () => {
      try {
        await navigator.clipboard.writeText(name);
        setStatus('copied');
      } catch {
        setStatus('manual');
        manualInput.current?.focus();
        manualInput.current?.select();
      }
    }}>
      {status === 'copied' ? <Check size={15} aria-hidden="true"/> : <Copy size={15} aria-hidden="true"/>}
      {showLabel && (status === 'copied' ? '已复制' : '复制名称')}
    </button>
    <span role="status" className="sr-only">{status === 'copied' && '已复制「' + name + '」的名称'}</span>
    {status === 'manual' && <label className="pi-copy-manual">
      请手动复制名称
      <input autoFocus ref={manualInput} value={name} readOnly onFocus={event => event.currentTarget.select()}/>
    </label>}
  </>;
}
