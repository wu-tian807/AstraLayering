// Walk backwards from every requested delivery. An existing usable delivery
// ends that branch, even when an earlier producer has never run.
export function pendingDeliveries<Id>(targets: readonly Id[], available: ReadonlySet<Id>,
  prerequisites: (id: Id) => readonly Id[], allowed: ReadonlySet<Id>): Set<Id> {
  const pending = new Set<Id>();
  function require(id: Id, explicit = false) {
    if (!allowed.has(id) || pending.has(id) || !explicit && available.has(id)) return;
    pending.add(id);
    for (const dependency of prerequisites(id)) require(dependency);
  }
  for (const id of targets) require(id, true);
  return pending;
}

export function deliveryTargets<Id>(ids: readonly Id[], prerequisites: (id: Id) => readonly Id[]): Id[] {
  const upstream = new Set(ids.flatMap(id => [...prerequisites(id)]));
  return ids.filter(id => !upstream.has(id));
}
