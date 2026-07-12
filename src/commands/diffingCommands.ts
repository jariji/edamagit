import { Range, Uri, window } from 'vscode';
import { MagitRepository } from '../models/magitRepository';
import { DocumentView } from '../views/general/documentView';
import { View } from '../views/general/view';
import { CommitItemView } from '../views/commits/commitSectionView';
import { ChangeView } from '../views/changes/changeView';
import { ChangeSectionView } from '../views/changes/changesSectionView';
import { HunkView } from '../views/changes/hunkView';
import { StashItemView } from '../views/stashes/stashSectionView';
import { BranchListingView } from '../views/branches/branchListingView';
import { RemoteBranchListingView } from '../views/remotes/remoteBranchListingView';
import { dwimDiffRange, SelectedRev } from '../utils/diffDwim';
import { gitRun } from '../utils/gitRawRunner';
import { DiffView } from '../views/diffView';
import { MenuUtil, MenuState } from '../menu/menu';
import GitTextUtils from '../utils/gitTextUtils';
import { PickMenuUtil, PickMenuItem } from '../menu/pickMenu';
import { StashDetailView } from '../views/stashDetailView';
import MagitUtils from '../utils/magitUtils';
import SectionDiffView from '../views/sectionDiffView';
import * as VisitAtPoint from './visitAtPointCommands';
import * as Constants from '../common/constants';
import { Section } from '../views/general/sectionHeader';
import { Status } from '../typings/git';
import { MagitChange } from '../models/magitChange';
import { Stash } from '../models/stash';
import ViewUtils from '../utils/viewUtils';
import { constants } from 'buffer';

const diffingMenu = {
  title: 'Diffing',
  commands: [
    { label: 'd', description: 'Dwim', action: diffDwim },
    { label: 'r', description: 'Diff range', action: diffRange },
    { label: 'p', description: 'Diff paths', action: diffPaths },
    { label: 'u', description: 'Diff unstaged', action: diffUnstaged },
    { label: 's', description: 'Diff staged', action: diffStaged },
    { label: 'w', description: 'Diff worktree', action: diffWorktree },
    { label: 'c', description: 'Show commit', action: showCommit },
    { label: 't', description: 'Show stash', action: showStash },
  ]
};

export async function diffing(repository: MagitRepository, view: DocumentView) {

  // const switches = [
  // { key: '-f', name: '--function-context', description: 'Show surrounding functions' },
  // { key: '-b', name: '--ignore-space-change', description: 'Ignore whitespace changes' },
  // { key: '-w', name: '--ignore-all-space', description: 'Ignore all whitespace' },
  // { key: '-x', name: '--no-ext-diff', description: 'Disallow external diff drivers', activated: true },
  // { key: '-s', name: '--stat', description: 'Show stats', activated: true },
  // ];

  return MenuUtil.showMenu(diffingMenu, { repository, view });
}

// Collect the commit/branch views touched by `selection`, each paired with its
// immediate parent section. Ordered top-to-bottom in the buffer.
function revsInSelection(view: View, selection: Range, out: SelectedRev[] = []): SelectedRev[] {
  for (const subView of view.subViews) {
    if (subView.range.intersection(selection)) {
      if (subView instanceof CommitItemView) {
        out.push({ rev: subView.commit.hash, kind: 'commit', parent: view });
      } else if (subView instanceof BranchListingView || subView instanceof RemoteBranchListingView) {
        if (subView.ref.name) {
          out.push({ rev: subView.ref.name, kind: 'branch', parent: view });
        }
      }
    }
    revsInSelection(subView, selection, out);
  }
  return out;
}

// Entry point for the standalone `magit.diff-dwim` command, as opposed to the
// diffing-popup menu action below which receives a MenuState.
export async function diffDwimCommand(repository: MagitRepository, view: DocumentView) {
  return diffDwim({ repository, view });
}

async function diffDwim({ repository, view }: MenuState) {
  const selection = window.activeTextEditor?.selection;

  if (view && selection) {
    const selected = revsInSelection(view, selection);

    const atPoint = view.click(selection.active);
    const hashAtPoint = atPoint instanceof CommitItemView ? atPoint.commit.hash : undefined;

    const range = dwimDiffRange(selected, hashAtPoint);
    if (range) {
      return diff(repository, range, [range]);
    }

    if (await diffThingAtPoint(repository, atPoint)) {
      return;
    }
  }

  return diffRange({ repository, view });
}

// Dispatch the non-commit portion of dwim on the view at point. Returns true
// when it handled the diff, false when there was nothing to act on.
async function diffThingAtPoint(repository: MagitRepository, target: View | undefined): Promise<boolean> {

  // A file change, a hunk, or a change-section heading -> that section's diff.
  let section: Section | undefined;
  if (target instanceof ChangeView || target instanceof HunkView || target instanceof ChangeSectionView) {
    section = target.section;
  }
  if (section === Section.Staged) {
    await showDiffSection(repository, Section.Staged);
    return true;
  }
  if (section === Section.Unstaged) {
    await showDiffSection(repository, Section.Unstaged);
    return true;
  }

  // A stash entry -> show that stash.
  if (target instanceof StashItemView) {
    await showStashDetail(repository, target.stash);
    return true;
  }

  // A branch listing -> mirror magit-diff.el's `branch` case.
  if (target instanceof BranchListingView || target instanceof RemoteBranchListingView) {
    const atPoint = target.ref.name;
    if (!atPoint) {
      return false;
    }
    const current = repository.HEAD?.name;
    if (atPoint !== current) {
      const range = `${current ?? 'HEAD'}...${atPoint}`;
      await diff(repository, range, [range]);
      return true;
    }
    // atPoint === current, and atPoint is defined, so current is too.
    const upstream = repository.HEAD?.upstream;
    if (upstream) {
      const range = `${upstream.remote}/${upstream.name}...${atPoint}`;
      await diff(repository, range, [range]);
      return true;
    }
    if (anythingModified(repository)) {
      await diff(repository, atPoint, [atPoint]);
      return true;
    }
    const range = `${atPoint}^..${atPoint}`;
    await diff(repository, range, [range]);
    return true;
  }

  return false;
}

// Mirrors magit-anything-modified-p: staged or unstaged tracked changes.
// Untracked files do not count.
function anythingModified(repository: MagitRepository): boolean {
  return repository.workingTreeChanges.length > 0 ||
    repository.indexChanges.length > 0 ||
    repository.mergeChanges.length > 0;
}

async function diffRange({ repository }: MenuState) {

  let range = await window.showInputBox({ prompt: `Diff for range (${repository.HEAD?.name})` });

  if (!range) {
    range = repository.HEAD?.name;
  }

  if (range) {
    const args = [range];
    return diff(repository, range, args);
  }
}

async function diffPaths({ repository }: MenuState) {
  const fileA = await window.showInputBox({ prompt: 'First file', value: repository.uri.fsPath });

  if (fileA) {

    const fileB = await window.showInputBox({ prompt: 'Second file', value: repository.uri.fsPath });

    if (fileB) {
      return diff(repository, 'files', ['--no-index', fileA, fileB]);
    }
  }
}

async function diffStaged({ repository }: MenuState) {
  return showDiffSection(repository, Section.Staged);
}

async function diffUnstaged({ repository }: MenuState) {
  return showDiffSection(repository, Section.Unstaged);
}
async function diffWorktree({ repository }: MenuState) {
  return diff(repository, 'worktree', ['HEAD']);
}

async function diff(repository: MagitRepository, id: string, args: string[] = []) {
  const diffResult = await gitRun(repository.gitRepository, ['diff', '--no-ext-diff', ...args]);

  const uri = DiffView.encodeLocation(repository, id);
  return ViewUtils.showView(uri, new DiffView(uri, diffResult.stdout));
}

export async function showDiffSection(repository: MagitRepository, section: Section, preserveFocus = false) {
  const uri = SectionDiffView.encodeLocation(repository);
  return ViewUtils.showView(uri, new SectionDiffView(uri, repository, section), { preserveFocus });
}

async function showStash({ repository }: MenuState) {

  const stashesPicker: PickMenuItem<Stash>[] = repository.stashes.map(stash => ({ label: `stash@{${stash.index}}`, meta: stash })) ?? [];

  const chosenStash = await PickMenuUtil.showMenu(stashesPicker);

  if (chosenStash) {
    return showStashDetail(repository, chosenStash);
  }
}

export function stashToMagitChanges(repository: MagitRepository, nameStatusText: string, diff: string): MagitChange[] {
  const DIFF_PREFIX = 'diff --git';
  const filesWithStatus = nameStatusText.split(Constants.LineSplitterRegex).filter(t => t !== '').map(s => s.split('\t'));
  const diffs = diff.split(DIFF_PREFIX).filter(r => r !== '');

  if (filesWithStatus.length !== diffs.length) {
    return [];
  }

  return diffs.map((diff, idx) => {
    const [status, ...paths] = filesWithStatus[idx];
    const uri = Uri.from({ ...repository.gitRepository.rootUri, path: repository.gitRepository.rootUri.path + '/' + paths[paths.length - 1] });
    const fileStatus = getStatusFromString(status);
    return {
      diff,
      uri,
      originalUri: uri,
      status: fileStatus,
      renameUri: undefined,
      relativePath: paths.join(' -> '),
      hunks: diff ? GitTextUtils.diffToHunks(diff, uri) : undefined,
    };
  });
}

function getStatusFromString(status: String): number {
  switch (status.charAt(0)) {
    case 'A':
      return Status.INDEX_ADDED;
    case 'C':
      return Status.INDEX_COPIED;
    case 'D':
      return Status.DELETED;
    case 'R':
      return Status.INDEX_RENAMED;
    case 'M':
    default:
      return Status.MODIFIED;
  }
}

export async function showStashDetail(repository: MagitRepository, stash: Stash) {
  const uri = StashDetailView.encodeLocation(repository, stash);

  const nameStatusTask = gitRun(repository.gitRepository, ['stash', 'show', '--name-status', `stash@{${stash.index}}`]);
  const stashShowTask = gitRun(repository.gitRepository, ['stash', 'show', '-p', `stash@{${stash.index}}`]);
  let stashUntrackedFiles: MagitChange[] = [];
  try {
    let untracked = await gitRun(repository.gitRepository, ['ls-tree', '-r', 'stash@{0}^3', '--name-only']);

    let untrackedList = untracked.stdout.split(Constants.LineSplitterRegex);
    untrackedList = untrackedList.slice(0, untrackedList.length - 1);

    stashUntrackedFiles = untrackedList.map(fileName => ({
      uri: Uri.parse(fileName),
      originalUri: Uri.parse(fileName),
      relativePath: fileName,
      renameUri: undefined,
      status: Status.UNTRACKED,
      section: Section.Untracked
    }));

  } catch { }

  const nameStatusText = (await nameStatusTask).stdout;
  const stashDiff = (await stashShowTask).stdout;

  return ViewUtils.showView(uri, new StashDetailView(uri, stash, stashToMagitChanges(repository, nameStatusText, stashDiff), stashUntrackedFiles));
}

async function showCommit({ repository }: MenuState) {

  const ref = await MagitUtils.chooseRef(repository, 'Show commit', true, true);

  if (ref) {
    return VisitAtPoint.visitCommit(repository, ref);
  }
}

export async function diffFile(repository: MagitRepository, fileUri: Uri, index = false) {

  const args = ['diff'];

  if (index) {
    args.push('--cached');
  }

  args.push(fileUri.fsPath);

  const diffResult = await gitRun(repository.gitRepository, args);

  const uri = DiffView.encodeLocation(repository, fileUri.path);
  return ViewUtils.showView(uri, new DiffView(uri, diffResult.stdout));
}
