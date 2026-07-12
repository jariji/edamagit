import * as assert from 'assert';
import { dwimDiffRange, SelectedRev } from '../../utils/diffDwim';

// Two distinct parent-section identities. Object identity is what
// dwimDiffRange compares, mirroring Magit's "same sibling section" rule.
const A = { section: 'a' };
const B = { section: 'b' };

const commit = (rev: string, parent: unknown): SelectedRev => ({ rev, kind: 'commit', parent });
const branch = (rev: string, parent: unknown): SelectedRev => ({ rev, kind: 'branch', parent });

suite('diff dwim range', () => {

  test('single commit at point -> commit^..commit', () => {
    assert.strictEqual(dwimDiffRange([], 'deadbeef'), 'deadbeef^..deadbeef');
  });

  test('one-entry commit region (no cursor on a commit) -> commit^..commit', () => {
    assert.strictEqual(dwimDiffRange([commit('c1', A)], undefined), 'c1^..c1');
  });

  test('region over two sibling commits -> oldest..newest', () => {
    // Buffer order is newest-first, so newest=c_new precedes oldest=c_old.
    const selected = [commit('c_new', A), commit('c_old', A)];
    assert.strictEqual(dwimDiffRange(selected, undefined), 'c_old..c_new');
  });

  test('region over three sibling commits -> uses the endpoints', () => {
    const selected = [commit('c3', A), commit('c2', A), commit('c1', A)];
    assert.strictEqual(dwimDiffRange(selected, undefined), 'c1..c3');
  });

  test('region straddling two sections is invalid -> commit at point', () => {
    const selected = [commit('c_new', A), commit('c_old', B)];
    assert.strictEqual(dwimDiffRange(selected, 'c_old'), 'c_old^..c_old');
  });

  test('region straddling two sections with no commit at point -> undefined', () => {
    const selected = [commit('c_new', A), commit('c_old', B)];
    assert.strictEqual(dwimDiffRange(selected, undefined), undefined);
  });

  test('commit at point wins over a single selected commit', () => {
    // A one-entry selection but the cursor sits on a different commit.
    assert.strictEqual(dwimDiffRange([commit('selected', A)], 'atpoint'), 'atpoint^..atpoint');
  });

  test('nothing selected and nothing at point -> undefined', () => {
    assert.strictEqual(dwimDiffRange([], undefined), undefined);
  });

  test('region over two sibling branches -> oldest..newest endpoints', () => {
    const selected = [branch('feature', A), branch('main', A)];
    assert.strictEqual(dwimDiffRange(selected, undefined), 'main..feature');
  });

  test('single selected branch is an invalid region -> undefined (falls through)', () => {
    assert.strictEqual(dwimDiffRange([branch('feature', A)], undefined), undefined);
  });

  test('mixed commit/branch region with same parent -> endpoints joined', () => {
    // Magit's `(commit branch)` condition list allows mixing within one section.
    const selected = [commit('c_new', A), branch('main', A)];
    assert.strictEqual(dwimDiffRange(selected, undefined), 'main..c_new');
  });
});
