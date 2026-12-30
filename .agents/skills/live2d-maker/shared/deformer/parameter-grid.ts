/** Core hides a mesh outside its table. Include clamped endpoints, and sample
 * the actual default even when it is not centered between the outer keys. */
export function completeAxisKeys(keys: Set<number>, min: number, rest: number, max: number, disable: boolean) {
  keys.add(rest);
  if (keys.size > 1 || disable) {
    keys.add(min);
    keys.add(max);
  }
  return [...keys].sort((a, b) => a - b);
}

/** Count the table without visiting or allocating its Cartesian product. */
export function gridSize(axes: readonly { keys: readonly number[] }[]) {
  let size = 1;
  for (const axis of axes) {
    size *= axis.keys.length;
    if (!Number.isSafeInteger(size)) return Infinity;
  }
  return size;
}
