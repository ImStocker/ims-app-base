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
 * RefactorHandler for structural ValueTableBlock operations. The mark is
 * attached at the call site (values / width / height / order stay Group-B);
 * this handler never shows UI, never queries, never uses a baseline.
 *
 * Z (the touched subtrees) is derived from the shape of the marked change:
 *   `__columns\{C}` (rename/delete) → subtree `__columns\{C}` + cells
 *     `*\values\{C}` of EVERY row (the parent enumerates only its own rows —
 *     a child's own rows must be found by pattern);
 *   `__columns\{C}\{param}` / `__primary` → the exact subtree (narrow root);
 *   `__rows\{R}` / a rowId key → that subtree;
 *   rename → additionally the target subtrees (a child that already owns the
 *   new name is a conflict).
 *
 * checkConflicts: a child conflicts ⇔ it owns own keys in Z(source) ∪
 * Z(target); no one owns → APPLY_SELF (NO_CONFLICTS is never used).
 * apply: per-target delivery of OWN keys only (propsBlockRefactor skeleton);
 * a rename FREES its target own-only (`~k: true` — the inherited copy must
 * stay visible) and every delivered step is followed by a `~~old: null`
 * cleanup step that drops markers the server writes against the child's
 * still-lagging inherited layer (this gesture's unmarked twins land later).
 * A row-rooted plain set is a row CREATION — detection sees its subtree, but
 * delivery is empty on purpose: the change primitives couple the layers
 * (a subtree rename moves inherited along, a subtree delete hides it too), so
 * a fresh id collision cannot be resolved without making things worse.
 *
 * `__primary` conflict detection is ownership-based (a value-based check
 * needs the old column name, which the `{__primary: x}` set does not carry).
 */

type Root = { subtree: string } | { cell: string };

function readProps(change: AssetChangeContent): AssetProps[] {
  const blocks = change.blocks;
  const params = blocks && blocks[Object.keys(blocks)[0]];
  const props = params?.props;
  if (!props) return [];
  return Array.isArray(props) ? props : [props];
}

// '~~' parent-redirects are not ours; a marker strips one leading '~'.
function markerRoot(key: string): string {
  return key.startsWith('~') && !key.startsWith('~~') ? key.slice(1) : key;
}

function classifyRoot(key: string): Root[] {
  const roots: Root[] = [{ subtree: key }];
  const parts = key.split('\\');
  if (parts.length === 2 && parts[0] === '__columns') {
    roots.push({ cell: parts[1] }); // renaming/deleting a column touches its cells
  }
  return roots;
}

function ownsSubtree(props: AssetProps, subtree: string): boolean {
  return Object.keys(props).some(
    (k) =>
      !k.startsWith('~') && (k === subtree || k.startsWith(subtree + '\\')),
  );
}

// Own cell keys `{row}\values\{C}` — exactly three segments; the row segment
// never starts with '__' (guards the garbage `__columns\X\values\C` keys).
function cellKeys(props: AssetProps, column: string): string[] {
  return Object.keys(props).filter((k) => {
    if (k.startsWith('~')) return false;
    const parts = k.split('\\');
    return (
      parts.length === 3 &&
      parts[1] === 'values' &&
      parts[2] === column &&
      !parts[0].startsWith('__')
    );
  });
}

function owns(props: AssetProps, root: Root): boolean {
  return 'cell' in root
    ? cellKeys(props, root.cell).length > 0
    : ownsSubtree(props, root.subtree);
}

// Collect Z-roots of one record: source from the changed keys, target from
// rename values. A row-rooted plain set (row creation) is an ordinary
// subtree for DETECTION — the "create" rule lives in apply only.
function collectRoots(change: AssetChangeContent): {
  source: Root[];
  target: Root[];
} {
  const source: Root[] = [];
  const target: Root[] = [];
  for (const props of readProps(change)) {
    for (const [key, val] of Object.entries(props)) {
      if (key.startsWith('~') && !key.startsWith('~~')) {
        source.push(...classifyRoot(markerRoot(key)));
        if (typeof val === 'string') target.push(...classifyRoot(val));
      } else {
        source.push(...classifyRoot(key));
      }
    }
  }
  return { source, target };
}

function isRowKey(key: string): boolean {
  return !key.split('\\')[0].startsWith('__');
}

// Every emission is gated by ownership: a blind set/delete would create or
// destroy own data where the child has none.
//
// `primitive: true` = own-only delete: `~k: true` (restoringSet in parseChange)
// removes the child's own subtree WITHOUT writing the tombstone that hides the
// inherited copy. Used when the parent only FREES a name (rename target) — the
// parent's version of that subtree must stay visible to the child. The plain
// `null` stays for real deletions (the parent deletes it too).
function emitDelete(
  out: AssetProps,
  own: AssetProps,
  roots: Root[],
  primitive: null | true = null,
) {
  for (const root of roots) {
    if ('cell' in root) {
      for (const k of cellKeys(own, root.cell)) out[`~${k}`] = primitive;
    } else if (ownsSubtree(own, root.subtree)) {
      out[`~${root.subtree}`] = primitive;
    }
  }
}

function emitRename(
  out: AssetProps,
  own: AssetProps,
  src: string,
  tgt: string,
) {
  if (ownsSubtree(own, src)) out[`~${src}`] = tgt;
  // Column cells are addressed by pattern — enumerate the child's own rows.
  const src_parts = src.split('\\');
  const tgt_parts = tgt.split('\\');
  if (
    src_parts.length === 2 &&
    src_parts[0] === '__columns' &&
    tgt_parts.length === 2 &&
    tgt_parts[0] === '__columns'
  ) {
    for (const k of cellKeys(own, src_parts[1])) {
      const parts = k.split('\\');
      parts[2] = tgt_parts[1];
      out[`~${k}`] = parts.join('\\');
    }
  }
}

export const valueTableRefactor: RefactorHandler = {
  async checkConflicts(change_info: RefactorChangeInfo) {
    const { source, target } = collectRoots(change_info.changes[0]);
    const roots = [...source, ...target];

    const conflicts = change_info.targets
      .filter((t) => roots.some((r) => owns(t.block.props, r)))
      .map((t) => t.child);

    // Empty detection must be APPLY_SELF, never {conflicts: []}.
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
      const out_list: AssetProps[] = props_list.map(() => ({}));

      props_list.forEach((props, i) => {
        const out = out_list[i];
        for (const [key, val] of Object.entries(props)) {
          if (key.startsWith('~') && !key.startsWith('~~')) {
            const src = markerRoot(key);
            if (typeof val === 'string') {
              // Rename: first FREE the target-Z — own-only, so the inherited
              // copy under the new name stays visible to the child — then move
              // the source-Z in.
              emitDelete(out, own, classifyRoot(val), true);
              emitRename(out, own, src, val);
            } else {
              emitDelete(out, own, classifyRoot(src));
            }
          } else if (!isRowKey(key)) {
            // Row-rooted plain set = row creation → deliberately not delivered.
            if (ownsSubtree(own, key)) out[key] = val;
          }
        }
      });

      // Two-step delivery: step 1 is the operation itself; step 2 clears the
      // `~old` redirect/tombstone the server may have written while applying it
      // against the child's inherited layer that still lags the parent — this
      // gesture's unmarked twins (per-row renames/deletes) are saved in a LATER
      // group than our marked record. `~~old: null` removes an existing marker
      // and is a no-op when there is none, so it is safe either way.
      const delivered: AssetProps[] = [];
      for (const out of out_list) {
        const keys = Object.keys(out);
        if (keys.length === 0) continue;
        delivered.push(out);
        // Cleanup targets ONLY `~`-operations (rename/delete): their out-keys
        // already start with '~', so '~' + key = '~~old' and drops the marker
        // the server may have written. A plain-set key has no '~' — prefixing
        // it would turn step 2 into a DELETE of the value step 1 just set, so
        // plain sets are delivered as a single step (they write no markers).
        const marker_keys = keys.filter(
          (k) => k.startsWith('~') && !k.startsWith('~~'),
        );
        if (marker_keys.length > 0) {
          delivered.push(
            Object.fromEntries(marker_keys.map((k) => [`~${k}`, null])),
          );
        }
      }
      if (delivered.length === 0) continue; // nothing of the child's own → skip

      const for_child: AssetChangeContent = {
        ...change,
        blocks: {
          [target.ref]: {
            ...block_params,
            props: delivered,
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
