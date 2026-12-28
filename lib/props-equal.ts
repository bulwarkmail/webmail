/** For a memo: whether two sets of props are the same, those in `special` by their own comparison. */
export function samePropsExcept<P extends object>(a: P, b: P, special: { [K in keyof P]?: (a: P, b: P) => boolean }): boolean {
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof P>) {
    if (!(special[key]?.(a, b) ?? Object.is(a[key], b[key]))) return false;
  }
  return true;
}

interface TreeNode {
  id: string;
  children: TreeNode[];
}

/** The selected id when it is this node or below it, else null. */
export function selectionWithin(node: TreeNode, selected: string | null): string | null {
  if (!selected) return null;
  if (node.id === selected) return selected;
  return node.children.some((child) => selectionWithin(child, selected) !== null) ? selected : null;
}
