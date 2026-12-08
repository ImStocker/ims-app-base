import type {
  AssetChangeContent,
  AssetFindMatch,
  AssetWhereParams,
} from '../../../logic/types/AssetsType';
import type { AssetProps, AssetPropValue } from '../../../logic/types/Props';
import {
  castAssetPropValueToString,
  parseAssetNewBlockRef,
} from '../../../logic/types/Props';
import { AssetPropWhereOpKind } from '../../../logic/types/PropsWhere';
import { MIN_ASSET_RIGHTS_TO_CHANGE } from '../../../logic/types/Rights';
import {
  RefactorApplyError,
  RefactorHandlerConflictResult,
  type RefactorApplyInfo,
  type RefactorChangeInfo,
  type RefactorHandler,
} from '../../../logic/types/RefactorHandler';
import CreatorAssetManager from '../../../logic/managers/CreatorAssetManager';

type EnumTarget = {
  ref: string;
  prop: string;
  ids: string[];
};

type EnumSpec = {
  find: AssetProps;
  replace: AssetProps;
  targets?: EnumTarget[];
};

const changeableWhere: AssetWhereParams = {
  rights: {
    op: AssetPropWhereOpKind.MORE_EQUAL,
    v: MIN_ASSET_RIGHTS_TO_CHANGE,
  },
};

type ItemState = {
  index: string;
  name: AssetPropValue;
  title: AssetPropValue;
};

/** `items\{index}\name|title` — the two keys an enum item exposes to edits. */
function parseItemKey(
  key: string,
): { index: string; field: 'name' | 'title' } | null {
  const parts = key.split('\\');
  if (parts.length !== 3 || parts[0] !== 'items') return null;
  if (parts[2] !== 'name' && parts[2] !== 'title') return null;
  return { index: parts[1], field: parts[2] };
}

/** Value-level find node: the matcher's ENUM branch compares {Enum, Name} only. */
function findNode(enumId: string, name: string): AssetPropValue {
  return { Enum: enumId, Name: name } as AssetPropValue;
}

/** Value-level replace node: the matcher replaces the consumer node wholesale. */
function replaceNode(
  enumId: string,
  name: string,
  title: AssetPropValue,
): AssetPropValue {
  return { Enum: enumId, Name: name, Title: title } as AssetPropValue;
}

function readProps(
  change: AssetChangeContent,
): Array<[string, AssetPropValue]> {
  const blocks = change.blocks;
  const params = blocks && blocks[Object.keys(blocks)[0]];
  const props = params?.props;
  if (!props) return [];
  const list = Array.isArray(props) ? props : [props];
  return list.flatMap((propsItem) => Object.entries(propsItem));
}

function groupMatches(matches: AssetFindMatch[]): EnumTarget[] {
  const byKey = new Map<string, EnumTarget>();
  for (const m of matches) {
    const ref = m.blockName ? m.blockName : `@${m.blockId}`;
    const key = `${ref}\u0000${m.prop}`;
    let target = byKey.get(key);
    if (!target) {
      target = { ref, prop: m.prop, ids: [] };
      byKey.set(key, target);
    }
    if (!target.ids.includes(m.assetId)) {
      target.ids.push(m.assetId);
    }
  }
  return [...byKey.values()];
}

async function readItemState(
  change_info: RefactorChangeInfo,
  index: string,
): Promise<ItemState | null> {
  if (!change_info.blockRef) return null;
  try {
    const asset = await change_info.appManager
      .get(CreatorAssetManager)
      .getAssetInstance(change_info.assetId);
    const ref = parseAssetNewBlockRef(change_info.blockRef);
    const block = asset?.blocks.find((b) =>
      ref.blockName ? b.name === ref.blockName : b.id === ref.blockId,
    );
    const computed = block?.computed;
    if (!computed) return null;
    return {
      index,
      name: computed[`items\\${index}\\name`] ?? null,
      title: computed[`items\\${index}\\title`] ?? null,
    };
  } catch (err) {
    console.warn('enumRefactor: item state read failed', err);
    return null;
  }
}

export const enumRefactor: RefactorHandler = {
  contextScope: 'project',

  async checkConflicts(change_info: RefactorChangeInfo) {
    const edited = readProps(change_info.changes[0])
      .map(([key, value]) => ({ value, item: parseItemKey(key) }))
      .filter((e) => e.item !== null);
    if (edited.length === 0) return RefactorHandlerConflictResult.APPLY_SELF;
    const index = edited[0].item!.index;

    // Detection runs pre-save: the definition still holds the OLD state.
    const state = await readItemState(change_info, index);
    if (state === null || state.name === null || state.name === undefined) {
      // Nothing to match consumers by — propagate nothing rather than guess.
      return RefactorHandlerConflictResult.APPLY_SELF;
    }
    const oldName = castAssetPropValueToString(state.name);
    const nameEdit = edited.find((e) => e.item!.field === 'name');
    const titleEdit = edited.find((e) => e.item!.field === 'title');
    const newName = nameEdit
      ? castAssetPropValueToString(nameEdit.value)
      : oldName;
    const newTitle = titleEdit ? titleEdit.value : state.title;

    // Spec frozen here: old values exist only pre-save; the new ones come
    // from this very record — apply() replays it verbatim.
    const spec: EnumSpec = {
      find: { '': findNode(change_info.assetId, oldName) },
      replace: { '': replaceNode(change_info.assetId, newName, newTitle) },
    };

    let found;
    try {
      found = await change_info.appManager.get(CreatorAssetManager).findAssets({
        where: changeableWhere,
        find: spec.find,
      });
    } catch (err) {
      // Never fail the save over detection: report and propagate nothing.
      console.warn('enumRefactor: findAssets failed', err);
      return RefactorHandlerConflictResult.APPLY_SELF;
    }
    if (found.ids.length === 0) {
      return RefactorHandlerConflictResult.APPLY_SELF;
    }
    const conflicts = found.ids
      .map((id) => found.objects.assetShorts[id])
      .filter((short) => short !== undefined);

    // Name unchanged → the server diff would report "no changes" for the Title
    // rewrite, so this gesture has to be delivered as explicit sets. Freeze the
    // targets now, while the matches describe exactly what the dialog shows.
    if (newName === oldName) {
      spec.targets = groupMatches(found.matches);
    }

    return { conflicts, payload: spec };
  },

  async apply(
    change_info: RefactorApplyInfo,
    conflict_result: Record<string, any> | null,
  ): Promise<{ changeIds: string[] }> {
    const spec: EnumSpec | null =
      conflict_result &&
      typeof conflict_result === 'object' &&
      'find' in conflict_result &&
      'replace' in conflict_result
        ? {
            find: conflict_result.find as AssetProps,
            replace: conflict_result.replace as AssetProps,
            ...(Array.isArray(conflict_result.targets)
              ? { targets: conflict_result.targets as EnumTarget[] }
              : {}),
          }
        : null;

    if (!spec) {
      // No frozen spec (legacy Record path) — no-op is the safe outcome:
      // better to propagate nothing than to wipe consumer nodes.
      return { changeIds: [] };
    }

    try {
      const manager = change_info.appManager.get(CreatorAssetManager);
      const replaceValue = spec.replace[''];

      // Title-only gesture → explicit sets: changeAssetsReplace diffs through
      // compareAssetPropValues, whose ENUM branch ignores Title, so the bulk
      // replace would answer {ids: [], changeId: null} and promise nothing.
      if (
        spec.targets &&
        spec.targets.length > 0 &&
        replaceValue !== undefined
      ) {
        const ops = spec.targets.map((target) => ({
          where: { id: target.ids },
          set: {
            blocks: {
              [target.ref]: { props: { [target.prop]: replaceValue } },
            },
          },
        }));
        const batchRes = await manager.changeAssetsBatch({ ops });
        return { changeIds: batchRes.changeId ? [batchRes.changeId] : [] };
      }

      const res = await manager.changeAssetsReplace({
        where: changeableWhere,
        find: spec.find,
        replace: spec.replace,
      });
      return { changeIds: res.changeId ? [res.changeId] : [] };
    } catch (cause) {
      throw new RefactorApplyError([], cause);
    }
  },
};
