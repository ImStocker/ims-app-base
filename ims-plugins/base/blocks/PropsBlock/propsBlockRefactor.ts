import type { AssetChangeContent } from '#logic/types/AssetsType';
import type { AssetProps } from '#logic/types/Props';
import {
  RefactorApplyError,
  RefactorHandlerConflictResult,
  type RefactorApplyInfo,
  type RefactorChangeInfo,
  type RefactorHandler,
} from '#logic/types/RefactorHandler';
import CreatorAssetManager from '#logic/managers/CreatorAssetManager';

/**
 * RefactorHandler for structural PropsBlock operations (rename/delete of a
 * property key, its `__props\{key}\…` metadata). One predicate — owns() —
 * decides both the conflict and the delivery:
 *
 *   conflict(child) ⇔ the child's own block copy holds ITS OWN data in the
 *   subtree this operation moves/destroys/replaces → the change must be
 *   offered to the user; APPLY_SELF otherwise (nothing to deliver client-side
 *   — the inherited layer is recomputed by the server on parent save).
 *
 * The marker is attached at the call site (values, adds and order stay
 * Group-B); this handler never shows UI, never queries, never uses a baseline.
 */

// One record = {blocks: {[ref]: {props}}} — one block, so its content is read
// from the change itself and NEVER from change_info.blockRef: in Phase 1 that
// ref is translated back through this batch's renames while change.blocks is
// keyed by the fresh ref — indexing by it would silently return nothing.
function readProps(change: AssetChangeContent): AssetProps[] {
  const blocks = change.blocks;
  const params = blocks && blocks[Object.keys(blocks)[0]];
  const props = params?.props;
  if (!props) return [];
  return Array.isArray(props) ? props : [props];
}

// '~k' → 'k': the root of the subtree an operation touches (rename/delete) or
// sets (a metadata key behaves as a subtree). '~~' markers are not ours — they
// keep their form and simply never match an owned key.
function root(key: string): string {
  return key.startsWith('~') && !key.startsWith('~~') ? key.slice(1) : key;
}

// The child holds ITS OWN data under this subtree root. Tombstone markers
// ('~k' — the child hid/deleted the inherited key itself) are deliberately not
// counted: renaming a parent key cannot fix such a marker, so flagging it would
// promise a resolution the delivery cannot honour.
function owns(ownProps: AssetProps, subtree_root: string): boolean {
  return Object.keys(ownProps).some(
    (k) =>
      !k.startsWith('~') &&
      (k === subtree_root || k.startsWith(subtree_root + '\\')),
  );
}

export const propsBlockRefactor: RefactorHandler = {
  async checkConflicts(change_info: RefactorChangeInfo) {
    const roots = readProps(change_info.changes[0])
      .flatMap((props) => Object.keys(props))
      .map(root);

    const conflicts = change_info.targets
      .filter((target) => roots.some((r) => owns(target.block.props, r)))
      .map((target) => target.child);

    // Empty detection must be APPLY_SELF, never {conflicts: []} — the pipeline
    // reads an empty detection as NO_CONFLICTS (its own group) instead of
    // merging the record into the regular batch.
    return conflicts.length > 0
      ? { conflicts }
      : RefactorHandlerConflictResult.APPLY_SELF;
  },

  async apply(
    change_info: RefactorApplyInfo,
    _conflict_result: Record<string, any> | null,
  ): Promise<{ changeIds: string[] }> {
    const change = change_info.changes[0];
    const blocks = change.blocks;
    if (!blocks) return { changeIds: [] };
    const block_params = blocks[Object.keys(blocks)[0]];
    const props_list = readProps(change);

    const applied: string[] = [];
    for (const target of change_info.targets) {
      // Per-target: keep only the operations whose subtree the child owns —
      // a child without own data under them gets nothing (a blind metadata
      // set would create a shadowing own copy there and later false conflicts).
      const kept = props_list
        .map((props) =>
          Object.fromEntries(
            Object.entries(props).filter(([key]) =>
              owns(target.block.props, root(key)),
            ),
          ),
        )
        .filter((props) => Object.keys(props).length > 0);
      if (kept.length === 0) continue;

      const for_child: AssetChangeContent = {
        ...change,
        blocks: {
          [target.ref]: {
            ...block_params,
            props: Array.isArray(block_params.props) ? kept : kept[0],
          },
        },
      };

      try {
        const sent = await change_info.appManager
          .get(CreatorAssetManager)
          .makeAssetMultipleChange({ id: [target.child.id] }, [for_child]);
        applied.push(...sent.changeIds);
      } catch (cause) {
        // The pipeline LIFO-rolls back everything accumulated so far.
        throw new RefactorApplyError(applied, cause);
      }
    }
    return { changeIds: applied };
  },
};
