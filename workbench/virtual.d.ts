declare module 'virtual:workbench-style-registry' {
  const registry: { bindings: Record<string, import('./catalog').StyleBinding[]>; sources: Record<string, string>;
    definitions: Record<string,{source:string;value:string}[]> };
  export default registry;
}
declare module '*?wb-boot' {}
