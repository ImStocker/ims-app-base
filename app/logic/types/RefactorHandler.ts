import type { IAppManager } from '../managers/IAppManager';
import type { AssetFullInstanceR } from './AssetFullInstance';
import type { AssetChangeContent } from './AssetsType';
import type { AssetBlockEntity } from './BlocksType';

export enum RefactorHandlerConflictResult {
  NO_CONFLICTS = 'NO_CONFLICTS',
  APPLY_SELF = 'APPLY_SELF',
  CANCEL = 'CANCEL',
}

export class RefactorApplyError extends Error {
  constructor(
    public readonly changeIds: string[],
    public override readonly cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause));
    this.name = 'RefactorApplyError';
  }
}

export type RefactorChangeInfo = {
  appManager: IAppManager;
  assetId: string;
  blockRef: string | null;
  blockAnchor: string | null;
  opId: number;
  changes: AssetChangeContent[];
  children: AssetFullInstanceR[];
  /** Parent block title before the edit — baseline for title-conflict detection: conflict = child diverged from parent before our edit, not merely ≠ new value. `undefined` = baseline unavailable → conflict (safe). Resolved by the pipeline (_formChangeGroups) from the pre-save parent context, not inside the block. */
  baselineTitle?: string | null;
  /**
   * The address book: the children's own copies of the addressed block,
   * resolved ONCE by the pipeline in Phase 1 — where translateRef maps the
   * record's fresh ref back to the pre-batch state the children context
   * still reflects. Both checkConflicts() and apply() read this SAME list,
   * so detection and delivery can never disagree on the targets (and a
   * mid-save refresh of the reactive children context cannot desync them).
   *
   * PIPELINE INVARIANT: children context is read BEFORE the parent save,
   * apply runs AFTER. In that window the server does NOT touch own copies
   * (inheritance is computed at read time). Hence:
   *  - targets are own copies only, and an update through EITHER address —
   *    the own copy's context name or its @id — is in-place on the server
   *    (an existing own copy is found by name or id and the change is merged
   *    over its props; only a brand-new block needs `type`). Prefer @id when
   *    the batch renames this block — the name can already be stale;
   *  - inherited copies are not targeted — the server computes them;
   *    sending via a stale ref would recreate the block (400 "Need block
   *    type") or make a duplicate;
   *  - a block missing from the child (deleted) → no target.
   *
   * Resolution is the pipeline's job (it alone knows the batch renames);
   * interpreting the targets and delivering to them is the block's job.
   */
  targets: RefactorTarget[];
};

/** Apply target: the child's own copy of the block. */
export type RefactorTarget = {
  child: AssetFullInstanceR;
  /** The child's own (own=true) block copy from the children context. */
  block: AssetBlockEntity;
  /** Address of the entry: the own copy's name (in-place update), @id for nameless ones. */
  ref: string;
};

export type RefactorApplyInfo = RefactorChangeInfo & {
  /**
   * Delivery: sends changes (default — change_info.changes in source_ref
   * form) to each target, rebasing the ref to target.ref. Collects
   * changeIds; on error throws RefactorApplyError with the accumulated
   * changeIds — the pipeline LIFO-rolls back the group.
   *
   * A handler that delivers per-target itself (filtering change_info.targets
   * and sending through CreatorAssetManager) does not need this — it must
   * still honour the contract: return every changeId it applied, and throw
   * RefactorApplyError with the accumulated changeIds on failure.
   */
  sendToTargets: (
    changes?: AssetChangeContent[],
  ) => Promise<{ changeIds: string[] }>;
};

/**
 * Conflict detection result from a block: there ARE conflicts, here are the
 * children. The block never shows UI — the pipeline aggregates detections
 * from all records of one save into a single dialog (union of children,
 * deduped by asset id) and maps the user's decision back onto the
 * conflicting records only.
 */
export type RefactorConflictDetection = {
  conflicts: AssetFullInstanceR[];
  /** Optional context forwarded to apply() as conflict_result alongside the user's decision. */
  payload?: Record<string, any>;
};

export type RefactorCheckConflictsResult =
  | RefactorHandlerConflictResult
  | RefactorConflictDetection;

export type RefactorHandler = {
  /**
   * Detect conflicts WITHOUT showing any UI. The pipeline calls this for
   * every marked record before saving, then shows ONE aggregated
   * RefactorConflictDialog if at least one record reported conflicts:
   *  - NO_CONFLICTS — safe to propagate (record stays a group of its own);
   *  - APPLY_SELF — does not touch children (record merges into a Group-B batch);
   *  - CANCEL — abort the whole save;
   *  - RefactorConflictDetection — conflicts found; children listed for the
   *    aggregated dialog, optional payload travels to apply().
   * A legacy decision Record (no `conflicts` field) is accepted as-is: it is
   * already a resolution and needs no dialog.
   */
  checkConflicts(
    change_info: RefactorChangeInfo,
  ): Promise<RefactorCheckConflictsResult>;

  apply(
    change_info: RefactorApplyInfo,
    conflict_result: Record<string, any> | null,
  ): Promise<{ changeIds: string[] }>;
};

export type RefactorChangeContext = {
  appManager: IAppManager;
  children: AssetFullInstanceR[];
};

// Prod-aligned own check: desktop stores own as-is (almost always true), so treat
// a block with populated inherited and empty props as inherited, not own.
export function isEffectivelyOwn(block: AssetBlockEntity): boolean {
  if (!block.own) return false;
  const hasInherited =
    !!block.inherited && Object.keys(block.inherited).length > 0;
  const hasOwnProps = !!block.props && Object.keys(block.props).length > 0;
  if (hasInherited && !hasOwnProps) return false;
  return true;
}
