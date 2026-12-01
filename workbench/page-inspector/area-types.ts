export type AreaRect = {left:number;top:number;right:number;bottom:number};

export interface AreaItem {
  id: string;
  kind: 'node' | 'edge' | 'frame' | 'component';
  title: string;
  typeLabel: string;
  parentTitle?: string;
  dockName?: string;
  description?: string;
  cardKey?: string;
  element?: Element;
  projectId?: string;
  nodeControl?: {nodeId:string; find:(node:Element)=>Element | undefined};
}

export type CanvasAreaQuery = {rect:AreaRect;items:AreaItem[];projectId?:string};
export type AreaAction = 'highlight' | 'locate';
export type CanvasAreaFocus = {item:AreaItem;found:boolean} & (
  {action:AreaAction} | {action:'inspect';onTarget:(element:Element | null)=>void}
);
export const areaQueryEvent = 'workbench:area-query';
export const areaFocusEvent = 'workbench:area-focus';
export const areaClearEvent = 'workbench:area-clear';
