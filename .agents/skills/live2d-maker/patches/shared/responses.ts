// Some proxies send response.failed with error=null immediately before
// the real error. Only hold this one placeholder, never a normal event.
function eventData(frame: string) {
  const data = frame.split(/\r?\n/).filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart()).join('\n');
  if (!data) return undefined;
  try { return JSON.parse(data); } catch { return null; }
}

export async function* repairFailedEvents(source: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder(), reader = source.getReader();
  let buffer = '';
  let pending: { frame: string; event: any; deadline: number } | undefined;
  try {
    while (true) {
      let timer: NodeJS.Timeout | undefined;
      const next = reader.read();
      const result = pending ? await Promise.race([next, new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), Math.max(0, pending!.deadline - Date.now()));
      })]).finally(() => clearTimeout(timer)) : await next;
      if (!result || result.done) break;
      buffer += decoder.decode(result.value, { stream: true });
      let sep: RegExpExecArray | null;
      while ((sep = /\r?\n\r?\n/.exec(buffer))) {
        const end = sep.index + sep[0].length;
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end);
        const event = eventData(frame);
        if (pending) {
          if (event === undefined) continue;
          if (event?.type === 'error' && event.error && (event.error.message || event.error.code)) {
            pending.event.response.error = event.error;
            yield 'event: response.failed\ndata: ' + JSON.stringify(pending.event) + '\n\n';
            return;
          }
          yield pending.frame;
          return;
        }
        if (event?.type === 'response.failed' && event.response && event.response.error == null) {
          pending = { frame, event, deadline: Date.now() + 1500 };
        } else yield frame;
      }
    }
    if (pending) yield pending.frame;
    else if (buffer) yield buffer + decoder.decode();
  } catch (error) {
    if (!pending) throw error;
    yield pending.frame;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
