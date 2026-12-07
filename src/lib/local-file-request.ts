export const LOCAL_FILE_TIMEOUT_MS = 10_000;

/** Bound IPC as well as HTTP waits so a stalled host never locks a link. */
export async function localFileRequest<T>(request: () => Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DOMException('The file service did not respond.', 'TimeoutError')), LOCAL_FILE_TIMEOUT_MS);
  });
  try { return await Promise.race([Promise.resolve().then(request), timeout]); }
  finally { clearTimeout(timer); }
}
