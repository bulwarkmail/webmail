// Counts commits and component renders below a Profiler as CI's performance
// guard counts them (scripts/perf-guard/perf-guard.spec.ts): every function,
// class, forwardRef and memo component whose render function ran in a commit.

type Fiber = { tag: number; flags: number; alternate: Fiber | null; child: Fiber | null; sibling: Fiber | null; type: unknown; elementType: unknown };
// Function, class, forwardRef, memo and simple-memo components, as the guard counts.
const COUNTED = new Set([0, 1, 11, 14, 15]);
function componentName(fiber: Fiber): string {
  const type = (fiber.elementType ?? fiber.type) as { displayName?: string; name?: string; type?: { displayName?: string; name?: string }; render?: { name?: string } } | null;
  return type?.displayName ?? type?.name ?? type?.type?.displayName ?? type?.type?.name ?? type?.render?.name ?? '?';
}

/** Counts commits and component renders below the page's Profiler, as CI's guard does. */
export function renderCounter() {
  const stats = { commits: 0, renders: 0, byName: new Map<string, number>() };
  let profilerFiber: Fiber | null = null;
  const walk = (fiber: Fiber | null) => {
    for (let f = fiber; f; f = f.sibling) {
      const prev = f.alternate;
      if (COUNTED.has(f.tag) && (prev === null || (f.flags & 1) === 1)) {
        stats.renders++;
        const name = componentName(f);
        stats.byName.set(name, (stats.byName.get(name) ?? 0) + 1);
      }
      if (f.child && (prev === null || f.child !== prev.child)) walk(f.child);
    }
  };
  const onRender = () => {
    stats.commits++;
    // The current tree of this commit, walked from the Profiler's children.
    if (profilerFiber) walk(profilerFiber.child);
  };
  const attach = (container: HTMLElement) => {
    const key = Object.keys(container).find((k) => k.startsWith('__reactContainer$'));
    const root = key ? (container as unknown as Record<string, Fiber & { stateNode: { current: Fiber } }>)[key] : null;
    const find = (fiber: Fiber | null): Fiber | null => {
      for (let f = fiber; f; f = f.sibling) {
        if (f.tag === 12) return f;
        const inner = find(f.child);
        if (inner) return inner;
      }
      return null;
    };
    profilerFiber = root ? find(root.stateNode.current.child) : null;
  };
  const snapshot = () => ({ commits: stats.commits, renders: stats.renders, byName: new Map(stats.byName) });
  const since = (before: ReturnType<typeof snapshot>) => {
    const byName: Record<string, number> = {};
    for (const [name, n] of stats.byName) {
      const d = n - (before.byName.get(name) ?? 0);
      if (d > 0) byName[name] = d;
    }
    return { commits: stats.commits - before.commits, renders: stats.renders - before.renders, byName };
  };
  return { onRender, attach, snapshot, since };
}
