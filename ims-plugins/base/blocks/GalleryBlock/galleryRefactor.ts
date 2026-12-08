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
 * RefactorHandler for structural GalleryBlock operations — the slot rename
 * (both setName branches) and the slot/element delete. One predicate — owns()
 * — decides both the conflict and the delivery:
 *
 *   conflict(child) ⇔ the child's own block copy holds ITS OWN data in a
 *   subtree this operation moves/destroys → the change must be offered to the
 *   user; APPLY_SELF otherwise (nothing to deliver client-side — the inherited
 *   layer is recomputed by the server on parent save).
 *
 * Gallery specifics:
 *  - a slot is two subtrees: the declaration `__slots\{key}\…` (inherited) and
 *    the payload `{key}\…` (what children own when they fill the slot), so a
 *    rename's source roots cover both by construction;
 *  - delivery is addressed by @id — it survives a batch rename of a NAMED
 *    block (the change itself would be keyed by the stale name);
 *  - the target of a rename may already be owned by the child; before the
 *    source moves in, the target is FREED own-only (`~tgt: true` — no
 *    tombstone, so the inherited copy under the new name stays visible).
 *
 * The mark is attached at the call site (adds, values, order and caption stay
 * Group-B); this handler never shows UI, never queries, never uses a baseline.
 */

// One record = {blocks: {[ref]: {props}}} — one block, so its content is read
// from the change itself and NEVER from change_info.blockRef: in Phase 1 that
// ref is translated back through this batch's renames while change.blocks is
// keyed by the fresh ref.
function readProps(change: AssetChangeContent): AssetProps[] {
  const blocks = change.blocks;
  const params = blocks && blocks[Object.keys(blocks)[0]];
  const props = params?.props;
  if (!props) return [];
  return Array.isArray(props) ? props : [props];
}

function isMarker(key: string): boolean {
  return key.startsWith('~') && !key.startsWith('~~');
}

// '~k' → 'k': the root of the subtree an operation touches. '~~' markers are
// not ours — they keep their form and simply never match an owned key.
function root(key: string): string {
  return isMarker(key) ? key.slice(1) : key;
}

// The child holds ITS OWN data under this subtree root. Tombstone markers
// ('~k' — the child cleared/removed the inherited key itself) are deliberately
// not counted: they promise nothing the delivery could honour.
function owns(ownProps: AssetProps, subtree_root: string): boolean {
  return Object.keys(ownProps).some(
    (k) =>
      !k.startsWith('~') &&
      (k === subtree_root || k.startsWith(subtree_root + '\\')),
  );
}

// Z-roots of one record: source from the changed keys (a rename covers its
// `__slots\{key}` declaration by subtree), target only from rename values —
// a child already owning the new name is a conflict too.
function collectRoots(change: AssetChangeContent): {
  source: string[];
  target: string[];
} {
  const source: string[] = [];
  const target: string[] = [];
  for (const props of readProps(change)) {
    for (const [key, val] of Object.entries(props)) {
      if (isMarker(key)) {
        source.push(root(key));
        if (typeof val === 'string') target.push(val);
      } else {
        source.push(key);
      }
    }
  }
  return { source, target };
}

export const galleryRefactor: RefactorHandler = {
  async checkConflicts(change_info: RefactorChangeInfo) {
    const { source, target } = collectRoots(change_info.changes[0]);
    const roots = [...source, ...target];

    const conflicts = change_info.targets
      .filter((t) => roots.some((r) => owns(t.block.props, r)))
      .map((t) => t.child);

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
      const own = target.block.props;

      // Per-key gate (source root per key); the two rename gates are
      // independent: a child owning ONLY the target still has to free it,
      // a child owning ONLY the source just moves it in.
      const kept: AssetProps[] = props_list.map((props) => {
        const out: AssetProps = {};
        for (const [key, val] of Object.entries(props)) {
          if (isMarker(key) && typeof val === 'string') {
            // Rename: free the target own-only first (no tombstone — the
            // inherited copy under the new name must stay visible), then move
            // the source subtree in. parseChange applies deletions before
            // renames, so the phase order holds regardless of key order.
            if (owns(own, val)) out[`~${val}`] = true;
            if (owns(own, root(key))) out[key] = val;
          } else if (isMarker(key)) {
            if (owns(own, root(key))) out[key] = val;
          } else if (owns(own, root(key))) {
            out[key] = val;
          }
        }
        return out;
      });
      const delivered = kept.filter((step) => Object.keys(step).length > 0);
      if (delivered.length === 0) continue; // nothing of the child's own → skip

      const for_child: AssetChangeContent = {
        ...change,
        blocks: {
          [`@${target.block.id}`]: {
            ...block_params,
            props: Array.isArray(block_params.props) ? delivered : delivered[0],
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
