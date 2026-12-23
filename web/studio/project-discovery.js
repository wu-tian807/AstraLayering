import { t } from '../i18n.js';
// Versions belong to individual streams. A failed consumer can retry the same
// delivery without reopening the document or invalidating successful consumers.
export function revision(entry) {
  return JSON.stringify([entry?.path, entry?.version, entry?.stage, entry?.stepDir, !!entry?.available, entry?.status, entry?.error]);
}

export async function artifactResponse(folder, entry, signal) {
  const response = await fetch('./studio-artifact?' + new URLSearchParams({ folder, path: entry.path, version: entry.version }), { signal });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const detail = typeof body?.error === 'string' ? body.error.trim() : '';
    const message = t('projectDiscovery.failed', { path: entry.path, status: response.status });
    throw Object.assign(Error(detail ? message + ' · ' + detail : message), { status: response.status });
  }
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
    this.startPolling();
    if (install) return this.refresh(install);
  }

  startPolling() {
    if (!this.paused && this.session && !this.timer)
      this.timer = setInterval(() => void this.refresh(), 4000);
  }

  pause() {
    this.paused = true;
    this.poll?.abort();
    clearInterval(this.timer);
    this.timer = null;
  }

  async resume() {
    this.paused = false;
    this.startPolling();
    const session = this.session;
    if (session?.pending) await session.pending;
    if (session === this.session) return this.refresh();
  }

  close() {
    this.poll?.abort();
    clearInterval(this.timer);
    this.timer = null;
    if (this.session) this.session.active = false;
    this.session = null;
  }

  refresh(install) {
    const session = this.session;
    if (!session || (this.paused && !install)) return;
    if (!session.pending) {
      session.pending = consistentRead(async retry => {
        if (!session.active) return;
        if (install && !retry) return install();
        if (this.paused) return;
        const poll = this.poll = new AbortController();
        let project;
        try { project = await this.discover(session, poll.signal); }
        catch (error) { if (!poll.signal.aborted) throw error; }
        finally { if (this.poll === poll) this.poll = null; }
        if (session.active && !poll.signal.aborted) await this.reconcile(session, project, retry);
      }).catch(error => { if (session.active) this.onError(error); })
        .finally(() => { session.pending = null; });
    }
    return session.pending;
  }
}
