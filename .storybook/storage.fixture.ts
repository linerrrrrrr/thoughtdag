const data = new Map<IDBValidKey, unknown>();

export const get = async (key: IDBValidKey) => structuredClone(data.get(key));
export const set = async (key: IDBValidKey, value: unknown) => { data.set(key, structuredClone(value)); };
export const del = async (key: IDBValidKey) => { data.delete(key); };
export const keys = async () => [...data.keys()];
export const update = async (key: IDBValidKey, apply: (value: unknown) => unknown) => {
  data.set(key, structuredClone(apply(structuredClone(data.get(key)))));
};
