import { Children, Fragment, cloneElement, createContext, isValidElement, useContext, useId, type ReactElement, type ReactNode } from 'react';

const Path = createContext('');
const inspect = typeof location !== 'undefined' && new URLSearchParams(location.search).get('wb-example') === 'PageInspector';

function stamp(child:ReactNode, path:string):ReactNode {
  if (Array.isArray(child)) return Children.map(child, entry => stamp(entry,path));
  if (!isValidElement<{ children?: ReactNode; 'data-wb-path'?: string }>(child)) return child;
  if (child.type === Fragment) return cloneElement(child,{},stamp(child.props.children,path));
  return typeof child.type === 'string' ? cloneElement(child,{'data-wb-path':path}) : child;
}

// The public export is a Babel-injected expression helper, so this module is
// deliberately not a React Refresh component boundary.
// eslint-disable-next-line react-refresh/only-export-components
function OwnerBoundary({ owner, children }: {owner:string;children:ReactNode}) {
  const parent = useContext(Path);
  const instance = useId();
  const last = parent.slice(parent.lastIndexOf(' ') + 1).split('@')[0];
  const path = last === owner ? parent : (parent ? parent + ' ' : '') + owner + '@' + instance;
  return <Path.Provider value={path}>{stamp(children,path)}</Path.Provider>;
}

// Source-level instrumentation can also encounter plain render helpers. Leave
// primitive return values alone, and preserve list keys on the wrapper.
export function withWorkbenchOwner<T>(owner:string, child:T): T | ReactElement {
  // Portals are marked on their child at the createPortal call site.
  if (!inspect || (!isValidElement(child) && !Array.isArray(child))) return child;
  return <OwnerBoundary key={isValidElement(child) ? child.key : undefined} owner={owner}>{child as ReactNode}</OwnerBoundary>;
}
