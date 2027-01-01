/** Resolves null when nothing was picked, or when `signal` aborts first. */
export function pickNativeFile(accept: readonly string[], signal?: AbortSignal): Promise<File | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept.join(',');
    input.style.display = 'none';
    document.body.append(input);
    const done = (file: File | null): void => {
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => done(input.files?.item(0) ?? null));
    input.addEventListener('cancel', () => done(null));
    signal?.addEventListener('abort', () => done(null), { once: true });
    try {
      input.click();
    } catch (err) {
      input.remove();
      reject(err);
    }
  });
}
