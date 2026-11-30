import { useEffect, useState } from 'react';

interface ServiceStatus {
  state: 'sample' | 'connecting' | 'local';
  message?: string;
}

export function ModelServiceControl({doc}: {doc:Document | null}) {
  const [status,setStatus] = useState<ServiceStatus>({state:'sample'});
  useEffect(() => {
    const win = doc?.defaultView;
    if (!win) return;
    const update = (event:Event) => setStatus((event as CustomEvent<ServiceStatus>).detail);
    win.addEventListener('workbench:model-service-status',update);
    win.dispatchEvent(new Event('workbench:read-model-service'));
    return () => win.removeEventListener('workbench:model-service-status',update);
  },[doc]);
  return <div className="pi-service">
    <label className="pi-scene-label">API 回答 <select aria-label="API 回答服务" value={status.state === 'sample' ? 'sample' : 'local'}
      onChange={event=>doc?.defaultView?.dispatchEvent(new CustomEvent('workbench:model-service',{detail:event.target.value}))}>
      <option value="sample">本地样例</option><option value="local">本机模型服务（推进版）</option>
    </select></label>
    {status.message && <span className="pi-service-message" role="status">{status.message}</span>}
  </div>;
}
