// Versions belong to individual streams. A failed consumer can retry the same
// delivery without reopening the document or invalidating successful consumers.
export function revision(entry) {
  return JSON.stringify([entry?.path, entry?.version, entry?.stage, !!entry?.available, entry?.status, entry?.error]);
}

export async function artifactResponse(folder, entry) {
  const response = await fetch('./studio-artifact?' + new URLSearchParams({ folder, path: entry.path, version: entry.version }));
  if (!response.ok) throw Object.assign(Error(`${entry.path}：读取失败 (${response.status})`), { status: response.status });
  return response;
}

export async function consistentRead(operation) {
  try { return await operation(false); }
  catch (error) {
    if (error.status !== 409 && error.status !== 412) throw error;
    return operation(true);
  }
}

export class ProjectSession {
  constructor(project, selection) {
    this.project = project;
    this.selection = { ...selection };
    this.docId = Symbol(project.folder);
    this.artifacts = new Map();
    this.active = true;
  }

  async update(name, entry, consume, dependency) {
    const previous = this.artifacts.get(name), key = revision(entry);
    if (previous?.key === key && previous.dependency === dependency && previous.installed) return previous;
    const result = { key, dependency, status: entry?.status ?? (entry?.available ? 'ready' : 'missing'), error: entry?.error };
    try {
      result.value = await consume(entry);
      result.installed = true;
    } catch (error) {
      result.status = error.artifactStatus ?? 'error';
      result.error = error.message;
      if (error.status === 409 || error.status === 412) {
        if (this.active) this.artifacts.set(name, result);
        throw error;
      }
    }
    if (this.active) this.artifacts.set(name, result);
    return result;
  }

  statuses() {
    return Object.fromEntries(Array.from(this.artifacts, ([key, { status, error }]) => [key, { status, error }]));
  }
}

export class ProjectDiscovery {
  constructor(discover, reconcile, onError) {
    Object.assign(this, { discover, reconcile, onError });
  }

  attach(session, install) {
    this.close();
    this.session = session;
    this.timer = setInterval(() => void this.refresh(), 4000);
    if (install) return this.refresh(install);
  }

  close() {
    clearInterval(this.timer);
    if (this.session) this.session.active = false;
    this.session = null;
  }

  refresh(install) {
    const session = this.session;
    if (!session) return;
    if (!session.pending) {
      session.pending = consistentRead(async retry => {
        if (!session.active) return;
        if (install && !retry) return install();
        const project = await this.discover(session);
        if (session.active) await this.reconcile(session, project, retry);
      }).catch(error => { if (session.active) this.onError(error); })
        .finally(() => { session.pending = null; });
    }
    return session.pending;
  }
}
