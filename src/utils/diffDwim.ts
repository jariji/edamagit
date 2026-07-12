// Pure decision logic for Magit's `d d` (diff dwim), kept free of any vscode
// imports so it can be unit tested in isolation.

export interface SelectedRev {
  rev: string;
  // 'commit' or 'branch'. A single-entry commit selection is diffed as
  // rev^..rev; a single branch is not a valid region and yields undefined.
  kind: 'commit' | 'branch';
  // Identifier for the entry's parent section; compared by identity to decide
  // whether a multi-entry selection stays within one section.
  parent: unknown;
}

// Given the revs a region covers (buffer order, newest/top first) and the commit
// under the cursor, return the git range to diff, or undefined when there is
// nothing here to diff (caller then falls through to branch-at-point / prompt).
//
// - A region validly spanning >= 2 sibling entries (same parent) compares its
//   endpoints as oldest..newest. Commits and branches may mix (Magit's
//   `(commit branch)` condition list).
// - A single commit (region or at point) shows the changes it introduced:
//   commit^..commit. A single branch is an invalid region -> undefined.
export function dwimDiffRange(selected: SelectedRev[], hashAtPoint: string | undefined): string | undefined {

  if (selected.length >= 2 && selected.every(c => c.parent === selected[0].parent)) {
    // top is newest/first, bottom is oldest/last -> oldest..newest
    return `${selected[selected.length - 1].rev}..${selected[0].rev}`;
  }

  if (hashAtPoint) {
    return `${hashAtPoint}^..${hashAtPoint}`;
  }

  if (selected.length === 1 && selected[0].kind === 'commit') {
    return `${selected[0].rev}^..${selected[0].rev}`;
  }

  return undefined;
}
