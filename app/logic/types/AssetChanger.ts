import { assert } from '../utils/typeUtils';
import { AssetChangeBatch } from './AssetChangeBatch';
import type {
  AssetBlockParamsDTO,
  AssetChangeContent,
  AssetForEdit,
  AssetPropsParamsDTO,
  AssetSetDTO,
} from './AssetsType';

import type { AssetBlockEntity } from './BlocksType';
import {
  makeDeletePropKeys,
  makeRenamePropKey,
  makeRenamePropKeys,
} from './makePropsChange';
import {
  applyPropsChange,
  finishMergeInheritedProps,
  mergeInheritedProps,
  parseAssetNewBlockRef,
  type AssetProps,
  type AssetPropValue,
} from './Props';
import { v4 as uuidv4 } from 'uuid';
import { AssetRights } from './Rights';
import {
  isEffectivelyOwn,
  RefactorApplyError,
  RefactorHandlerConflictResult,
  type RefactorApplyInfo,
  type RefactorChangeContext,
  type RefactorConflictDetection,
  type RefactorHandler,
  type RefactorTarget,
} from './RefactorHandler';
import type { AssetFullInstanceR } from './AssetFullInstance';
import type { IAppManager } from '../managers/IAppManager';
import DialogManager from '../managers/DialogManager';
import UiManager from '../managers/UiManager';
import RefactorConflictDialog from '../../components/Asset/Editor/RefactorConflictDialog.vue';
import CreatorAssetManager from '../managers/CreatorAssetManager';

type HistoryAction = AssetChangeContent | (() => any);

type HistoryRecord = {
  opId: number;
  assetId: string | null;
  blockRef: string | null;
  blockAnchor: string | null;
  redo: HistoryAction;
  undo: HistoryAction | null; // Will be set during saving
  changeIds?: string[];
  refactorHandler?: RefactorHandler;
};

// checkConflicts result: either a decision or a dialog payload object.
type RefactorConflictResult =
  | RefactorHandlerConflictResult
  | Record<string, any>;

// Save group: changes of one asset sent as a single batch; groups never mix assets.
type SaveGroup = {
  assetId: string;
  records: HistoryRecord[];
};

// Result of slicing pending changes into save groups.
type ChangeGrouping = {
  groups: SaveGroup[];
  // checkConflicts cache — reused in apply() so the dialog is not shown twice.
  conflict_results: Map<HistoryRecord, RefactorConflictResult>;
  // Apply-targets resolved ONCE in Phase 1 (against the pre-save children context, with the ref translated back through this batch's renames). Both checkConflicts and apply read this same list — detection and delivery can never disagree.
  targets: Map<HistoryRecord, RefactorTarget[]>;
};

type UndoRedoResult = {
  success: boolean;
  blockRef: string | null;
  blockAnchor: string | null;
};

export type HistorySaveRequest = {
  assetId: string;
  changes: AssetChangeContent[];
};

export type HistorySaveResponse = {
  originals: AssetForEdit[];
  // changeIds of the sent changes — for rollback and future undo.
  changeIds: string[];
};

export type AssetChangerChangeMainParams = Omit<
  AssetSetDTO,
  'blocks' | 'creatorUserId'
>;

export type AssetChangerChangeBlockParams = Omit<
  AssetBlockParamsDTO,
  'props' | 'type'
>;

export type BlockCursor = {
  blockRef: string;
  blockKey: string;
  offset: number;
};

export abstract class AssetChanger {
  private _history: HistoryRecord[] = [];
  private _historyPointer = 0;
  private _savePointer = 0;
  private _opIdGenerator = 0;
  private _cutUndoForSaved: HistoryRecord[] = [];
  private _newBlockDateIso = new Date().toISOString();
  private _lastSavingJob: Promise<void> = Promise.resolve();
  private _lastUndoRedoJob: Promise<UndoRedoResult> =
    Promise.resolve<UndoRedoResult>({
      blockAnchor: null,
      blockRef: null,
      success: false,
    });
  private _isSaving = false;
  private _isUndoRedoBusy: false | 'undo' | 'redo' = false;

  /**
   * The manager of the session this changer works in — server calls and the
   * changeIds rollback go through it. `null` when there is no session (Dummy,
   * specs): such a changer never reaches the server, so there is nothing to
   * roll back. Implementations that hold a manager override this.
   */
  protected get appManager(): IAppManager | null {
    return null;
  }

  protected abstract _saveChangesImpl(
    request: HistorySaveRequest[],
  ): Promise<HistorySaveResponse>;

  protected _checkHasChildren(_assetId: string): Promise<boolean | null> {
    return Promise.resolve(null);
  }

  protected _loadRefactorContext(
    _assetId: string,
  ): Promise<RefactorChangeContext | null> {
    return Promise.resolve(null);
  }

  private _getPendingRecords(): HistoryRecord[] {
    if (this._savePointer >= this._historyPointer) return [];
    return this._history
      .slice(this._savePointer, this._historyPointer)
      .filter((record) => record.assetId !== null);
  }

  private async _loadRefactorContexts(
    records: HistoryRecord[],
  ): Promise<Map<string, RefactorChangeContext>> {
    const contexts = new Map<string, RefactorChangeContext>();
    const visited = new Set<string>();
    for (const record of records) {
      const assetId = record.assetId;
      if (!assetId || visited.has(assetId)) continue;
      visited.add(assetId);

      let hasChildren: boolean | null = null;
      try {
        hasChildren = await this._checkHasChildren(assetId);
      } catch (err) {
        // The hook is not supposed to throw (the Default override catches and reports), but if it does — the refactor would be skipped for this asset: report it instead of failing silently.
        console.warn(
          'AssetChanger: has-children check failed for',
          assetId,
          err,
        );
        const app_manager = this.appManager;
        if (app_manager) {
          this._notifyError(
            app_manager,
            app_manager.$t('refactor.errors.hasChildren'),
          );
        }
        hasChildren = null;
      }
      if (!hasChildren) continue;

      const has_refactor = records.some(
        (r) => r.assetId === assetId && r.refactorHandler !== undefined,
      );
      if (!has_refactor) continue;

      let context: RefactorChangeContext | null = null;
      try {
        context = await this._loadRefactorContext(assetId);
      } catch (err) {
        console.warn(
          'AssetChanger: refactor context load failed for',
          assetId,
          err,
        );
        const app_manager = this.appManager;
        if (app_manager) {
          this._notifyError(
            app_manager,
            app_manager.$t('refactor.errors.contextLoad'),
          );
        }
        context = null;
      }
      if (context) {
        contexts.set(assetId, context);
      }
      // context === null → children are unavailable for this asset (none found, or loading failed with a report above): the save falls back to the regular path, children are not updated.
    }
    return contexts;
  }

  private async _formChangeGroups(
    records: HistoryRecord[],
    contexts: Map<string, RefactorChangeContext>,
  ): Promise<ChangeGrouping | null> {
    const conflict_results: Map<HistoryRecord, RefactorConflictResult> =
      new Map();
    const targets_map: Map<HistoryRecord, RefactorTarget[]> = new Map();
    // Phase-1 outcome per record: does it need its own group (affects children) or merge into a Group-B batch?
    const affects_map: Map<HistoryRecord, boolean> = new Map();

    // A record ref can be fresh (resolveBlocks() applies pending renames) while children/parent context is pre-save; roll it back through earlier batch renames so the rename propagates instead of a silent APPLY_SELF duplicate block.
    const translateRef = (assetId: string, ref: string): string => {
      let current_ref = ref;
      for (let pass = 0; pass <= records.length; pass++) {
        let changed = false;
        for (const prev of records) {
          if (prev.assetId !== assetId) continue;
          const prev_change = prev.redo;
          if (typeof prev_change === 'function' || !prev_change.blocks) {
            continue;
          }
          for (const [prev_ref, params] of Object.entries(prev_change.blocks)) {
            if (params.name === undefined || params.name === null) continue;
            const parsed = parseAssetNewBlockRef(current_ref);
            if (parsed.blockId) continue; // id-refs are rename-safe
            const { blockName: prev_old_name } =
              parseAssetNewBlockRef(prev_ref);
            if (!prev_old_name || parsed.blockName !== params.name) continue;
            current_ref = prev_ref;
            changed = true;
          }
        }
        if (!changed) break;
      }
      return current_ref;
    };

    // Phase 1 — conflict detection WITHOUT UI: every marked record reports
    // its outcome; blocks never show dialogs, they only return detections.
    const conflicted: {
      record: HistoryRecord;
      detection: RefactorConflictDetection;
    }[] = [];
    for (const record of records) {
      const assetId = record.assetId;
      assert(assetId);

      const handler = record.refactorHandler;
      const context = contexts.get(assetId);

      if (!handler || !context) {
        affects_map.set(record, false);
        continue;
      }

      const change = record.redo;
      assert(typeof change !== 'function');

      // change_ref: the record's fresh ref; source_ref: the same ref rolled back to pre-batch state — used to find the block in the parent (baseline) and in children.
      const change_ref = record.blockRef;
      const source_ref = change_ref
        ? translateRef(assetId, change_ref)
        : change_ref;

      // Apply targets are resolved ONCE, here: source_ref is translated back through this batch's renames, so it matches the pre-save children context. checkConflicts() and apply() both read this same list (ChangeGrouping.targets) — they can never disagree on who is a target.
      assert(
        source_ref,
        'AssetChanger: refactor record has no blockRef to resolve targets with',
      );
      const targets = this._resolveRefactorTargets(
        context.children,
        source_ref,
      );
      targets_map.set(record, targets);

      // Parent block title before the edit — baseline for title-conflict detection; resolved here in the pipeline from the pre-save parent context (block params live under the change's ref key).
      let baselineTitle: string | null | undefined = undefined;
      const block_change = change_ref ? change.blocks?.[change_ref] : undefined;
      if (block_change?.title !== undefined && source_ref) {
        const { blockId, blockName } = parseAssetNewBlockRef(source_ref);
        try {
          const parent = await context.appManager
            .get(CreatorAssetManager)
            .getAssetInstance(assetId);
          const parent_block = parent?.blocks.find((b) =>
            blockName ? b.name === blockName : b.id === blockId,
          );
          if (parent_block) baselineTitle = parent_block.title;
        } catch {
          // fallback: baseline unavailable → undefined → treated as conflict (safe)
        }
      }

      const result = await handler.checkConflicts({
        appManager: context.appManager,
        assetId,
        blockRef: source_ref,
        blockAnchor: record.blockAnchor,
        opId: record.opId,
        changes: [change],
        children: context.children,
        baselineTitle,
        targets,
      });

      if (result === RefactorHandlerConflictResult.CANCEL) {
        return null;
      }
      if (result === RefactorHandlerConflictResult.APPLY_SELF) {
        conflict_results.set(record, result);
        affects_map.set(record, false);
      } else if (result === RefactorHandlerConflictResult.NO_CONFLICTS) {
        conflict_results.set(record, result);
        affects_map.set(record, true);
      } else if (
        result &&
        typeof result === 'object' &&
        Array.isArray((result as RefactorConflictDetection).conflicts)
      ) {
        // Conflicts detected — collect for the single aggregated dialog below.
        conflicted.push({ record, detection: result });
        affects_map.set(record, true); // provisional; flipped to false if the user chooses APPLY_SELF
      } else {
        // Legacy: an already-resolved decision Record — needs no dialog.
        conflict_results.set(record, result);
        affects_map.set(record, true);
      }
    }

    // Phase 1.5 — ONE aggregated dialog for the whole save: union of the
    // conflicting children across all records (deduped by asset id); the
    // decision maps back onto the conflicting records only — non-conflicting
    // affects-records keep propagating.
    if (conflicted.length > 0) {
      const union: AssetFullInstanceR[] = [];
      const seen_ids = new Set<string>();
      for (const { detection } of conflicted) {
        for (const child of detection.conflicts) {
          if (seen_ids.has(child.id)) continue;
          seen_ids.add(child.id);
          union.push(child);
        }
      }

      let answer: RefactorConflictResult =
        RefactorHandlerConflictResult.NO_CONFLICTS;
      if (union.length > 0) {
        // All contexts share one appManager — same instance undo() rolls back with.
        const appManager = contexts.values().next().value!.appManager;
        answer =
          (await appManager
            .get(DialogManager)
            .show(RefactorConflictDialog, { conflictingAssets: union })) ??
          RefactorHandlerConflictResult.CANCEL;
      }
      if (answer === RefactorHandlerConflictResult.CANCEL) {
        return null;
      }

      for (const { record, detection } of conflicted) {
        if (answer === RefactorHandlerConflictResult.APPLY_SELF) {
          conflict_results.set(
            record,
            RefactorHandlerConflictResult.APPLY_SELF,
          );
          affects_map.set(record, false);
          continue;
        }
        // NO_CONFLICTS → propagate (apply receives payload if provided, else null);
        // a Record decision (e.g. {applyToAll:true}) travels to apply merged with payload.
        const decision =
          answer === RefactorHandlerConflictResult.NO_CONFLICTS
            ? (detection.payload ?? RefactorHandlerConflictResult.NO_CONFLICTS)
            : detection.payload && typeof answer === 'object'
              ? { ...detection.payload, ...answer }
              : answer;
        conflict_results.set(record, decision);
        affects_map.set(record, true);
      }
    }

    // Phase 2 — slice into save groups (unchanged rules): Group-B records
    // merge into the open batch; an affects-children record closes it and
    // becomes a single-record group; groups never mix assets.
    const groups: SaveGroup[] = [];
    let current: SaveGroup | null = null;
    for (const record of records) {
      const assetId = record.assetId;
      assert(assetId);

      if (current && current.assetId !== assetId) {
        groups.push(current);
        current = null;
      }

      if (affects_map.get(record) === true) {
        if (current) groups.push(current);
        current = null;
        groups.push({ assetId, records: [record] });
      } else {
        if (!current) current = { assetId, records: [] };
        current.records.push(record);
      }
    }
    if (current) groups.push(current);

    return { groups, conflict_results, targets: targets_map };
  }

  private async _saveGroupsSequentially(
    grouping: ChangeGrouping,
    contexts: Map<string, RefactorChangeContext>,
  ): Promise<void> {
    // All contexts share one appManager — it is also used for rollback.
    const any_context = contexts.values().next().value;
    assert(any_context);
    const appManager = any_context.appManager;

    // Undo-reconstruction of cut records: the groups path must send it separately, otherwise _hasChangesInHistory stays true forever (looping re-saves).
    if (this._cutUndoForSaved.length > 0) {
      const cut_requests = new Map<string, AssetChangeContent[]>();
      for (const record of this._cutUndoForSaved) {
        if (!record.assetId) continue;
        const undo = record.undo;
        assert(undo && typeof undo !== 'function');
        const list = cut_requests.get(record.assetId);
        if (list) list.push(undo);
        else cut_requests.set(record.assetId, [undo]);
      }
      await this._saveChangesImpl(
        [...cut_requests.entries()].map(([assetId, changes]) => ({
          assetId,
          changes,
        })),
      );
      // Cleared only after a successful send — on error the next saveChanges retries it.
      this._cutUndoForSaved = [];
    }

    for (const group of grouping.groups) {
      // LIFO rollback of this group's save failure only (batch + applies); never stored on HistoryRecord — that holds apply changeIds only (see record.changeIds below).
      const group_change_ids: string[] = [];
      try {
        // Step 2.2a: save the group batch
        const batch = new AssetChangeBatch();
        for (const record of group.records) {
          const change = record.redo;
          assert(typeof change !== 'function');
          batch.addChange(change);
        }
        const response = await this._saveChangesImpl([
          { assetId: group.assetId, changes: batch.getBatch() },
        ]);
        group_change_ids.push(...response.changeIds);
        if (response.originals.length === 0) {
          // Default silently skips a request for a foreign assetId — such a silent group loss is unacceptable: fail loudly (rollback + throw).
          throw new Error(
            `AssetChanger: no original for saved asset ${group.assetId}`,
          );
        }

        // Undo props of the group records: original = state BEFORE the group (Default copies it before makeAssetMultipleChange, groups run sequentially), assigned 1:1 per record like the regular path, skipping the batch merge; without them an immediate flush after undo cannot roll back the parent.
        const group_redos: AssetChangeContent[] = [];
        for (const record of group.records) {
          const change = record.redo;
          assert(typeof change !== 'function');
          group_redos.push(change);
        }
        this._applyChangesBatch(
          response.originals[0],
          group_redos,
          group.records,
        );

        // Step 2.2b: run the refactor against child assets
        for (const record of group.records) {
          // By default a record carries no apply changeIds — redo→save must not inherit the previous iteration's value.
          record.changeIds = undefined;
          const handler = record.refactorHandler;
          if (!handler) continue;
          const conflict = grouping.conflict_results.get(record);
          if (conflict === undefined) continue;
          if (
            conflict === RefactorHandlerConflictResult.APPLY_SELF ||
            conflict === RefactorHandlerConflictResult.CANCEL
          ) {
            continue;
          }
          const change = record.redo;
          assert(typeof change !== 'function');
          const context = contexts.get(group.assetId);
          assert(context);
          // Targets were resolved ONCE in Phase 1 — against the pre-save children context, with the ref translated back through this batch's renames (see ChangeGrouping.targets). checkConflicts() and apply() read the same list, so detection and delivery cannot disagree. Resolution is the pipeline's address book; interpreting the targets and delivering to them is the block's job. The change itself keeps its FRESH ref (record.blockRef) — that is the key change.blocks is registered under, and _rebaseBlockChanges maps it onto target.ref.
          const source_ref = record.blockRef;
          assert(source_ref, 'Refactor apply requires the record blockRef');
          const targets = grouping.targets.get(record);
          assert(targets, 'AssetChanger: refactor targets were not resolved');
          const res = await handler.apply(
            {
              appManager: context.appManager,
              assetId: group.assetId,
              blockRef: record.blockRef,
              blockAnchor: record.blockAnchor,
              opId: record.opId,
              changes: [change],
              children: context.children,
              targets,
              sendToTargets: async (send_changes?: AssetChangeContent[]) => {
                const applied: string[] = [];
                for (const target of targets) {
                  const target_changes = this._rebaseBlockChanges(
                    send_changes ?? [change],
                    source_ref,
                    target.ref,
                  );
                  try {
                    const sent = await context.appManager
                      .get(CreatorAssetManager)
                      .makeAssetMultipleChange(
                        { id: [target.child.id] },
                        target_changes,
                      );
                    applied.push(...sent.changeIds);
                  } catch (cause) {
                    throw new RefactorApplyError(applied, cause);
                  }
                }
                return { changeIds: applied };
              },
            },
            conflict === RefactorHandlerConflictResult.NO_CONFLICTS
              ? null
              : conflict,
          );
          // Per-record: only this record's apply changeIds — undo() physically rolls those back; the parent's batch changeId is not stored here (it rolls back via the regular record.undo flush).
          record.changeIds = res.changeIds;
          group_change_ids.push(...res.changeIds);
        }
      } catch (err) {
        // The group is rolled back as a whole — no record of it may keep changeIds (otherwise undo would physically roll back an already rolled-back change).
        for (const record of group.records) {
          record.changeIds = undefined;
        }
        const apply_failed_ids =
          err instanceof RefactorApplyError ? err.changeIds : [];
        await this._rollbackChangeIds(appManager, [
          ...group_change_ids,
          ...apply_failed_ids,
        ]);
        throw err;
      }

      this._advanceSavePointer(group);
    }
  }

  /**
   * Surface a swallowed pipeline error to the user — the refactor code must
   * never fail silently (a skipped context or a failed rollback changes data
   * the user believes is consistent). `app_manager` is the manager of the
   * affected session; when there is none (Dummy/specs) it degrades to console.
   */
  protected _notifyError(
    app_manager: IAppManager | null,
    message: string,
  ): void {
    if (app_manager) {
      app_manager.get(UiManager).showError(message);
    } else {
      console.error('AssetChanger:', message);
    }
  }

  // Rolls back changeIds in reverse order (LIFO); an error on a specific changeId does not stop the rest — but it IS reported (never silent: the change stays applied on the server).
  private async _rollbackChangeIds(
    appManager: IAppManager,
    change_ids: string[],
  ): Promise<void> {
    const creator_asset_manager = appManager.get(CreatorAssetManager);
    const failed: string[] = [];
    for (let i = change_ids.length - 1; i >= 0; i--) {
      const change_id = change_ids[i];
      try {
        await creator_asset_manager.changeAssetsUndo({ changeId: change_id });
      } catch (err) {
        failed.push(change_id);
        console.warn(
          'AssetChanger: rollback failed for change',
          change_id,
          err,
        );
      }
    }
    if (failed.length > 0) {
      this._notifyError(
        appManager,
        appManager.$t('refactor.errors.rollback', { ids: failed.join(', ') }),
      );
    }
  }

  /** Resolve apply targets: own child copies only, addressed by their own name; inherited or missing blocks are not targeted (the server handles those). */
  private _resolveRefactorTargets(
    children: AssetFullInstanceR[],
    source_ref: string,
  ): RefactorTarget[] {
    const { blockId, blockName } = parseAssetNewBlockRef(source_ref);
    const targets: RefactorTarget[] = [];
    for (const child of children) {
      // id-first: id survives renames; name is the fallback
      const matched = child.blocks.find((b) =>
        blockId ? b.id === blockId : b.name === blockName,
      );
      if (!matched) continue; // block missing (deleted) — skip

      // The own copy shares the id of the matched entry (own and inherited entries share one id)
      const own = child.blocks.find((b) => b.id === matched.id && b.own);
      if (!own) continue; // inherited-only copy — the server updates it itself

      targets.push({ child, block: own, ref: own.name ?? `@${own.id}` });
    }
    return targets;
  }

  // Rebase change block keys from the parent ref to the apply-target ref.
  private _rebaseBlockChanges(
    changes: AssetChangeContent[],
    from_ref: string,
    to_ref: string,
  ): AssetChangeContent[] {
    if (from_ref === to_ref) return changes;
    return changes.map((change) => {
      const blocks = change.blocks;
      if (!blocks || blocks[from_ref] === undefined) return change;
      const rebased = { ...blocks };
      delete rebased[from_ref];
      rebased[to_ref] = blocks[from_ref];
      return { ...change, blocks: rebased };
    });
  }

  // A successfully saved group advances the pointer so the next save does not resend it.
  private _advanceSavePointer(group: SaveGroup): void {
    const last_record = group.records[group.records.length - 1];
    if (!last_record) return;
    const index = this._history.indexOf(last_record);
    if (index >= 0) {
      this._savePointer = Math.max(this._savePointer, index + 1);
    }
  }

  discard() {
    if (this._cutUndoForSaved.length > 0) {
      this._history = [
        ...this._history.slice(0, this._savePointer),
        ...this._cutUndoForSaved,
      ];
      this._cutUndoForSaved = [];
      this._savePointer = this._history.length;
    }
    this._historyPointer = this._savePointer;
  }

  get isSaving() {
    return this._isSaving;
  }

  get isUndoRedoBusy() {
    return this._isUndoRedoBusy;
  }

  makeOpId() {
    return ++this._opIdGenerator;
  }

  cutHistory() {
    if (this._historyPointer >= this._history.length) {
      return;
    }
    if (this._savePointer > this._historyPointer) {
      this._cutUndoForSaved = [
        ...this._history.slice(this._historyPointer, this._savePointer),
        ...this._cutUndoForSaved,
      ];
      this._savePointer = this._historyPointer;
    }
    this._history = this._history.slice(0, this._historyPointer);
  }

  registerChange(
    assetId: string,
    change: AssetChangeContent,
    options?: {
      blockRef?: string | null;
      blockAnchor?: string | null;
      opId?: number;
      refactorHandler?: RefactorHandler;
    },
  ) {
    let opId = options?.opId;
    if (!opId) opId = this.makeOpId();
    this.cutHistory();
    this._history.push({
      assetId,
      opId,
      blockRef: options?.blockRef ?? null,
      blockAnchor: options?.blockAnchor ?? null,
      redo: change,
      undo: null,
      refactorHandler: options?.refactorHandler,
    });
    this._historyPointer = this._history.length;
  }

  changeMainParams(
    assetId: string,
    change: AssetChangerChangeMainParams,
    opId?: number,
    refactorHandler?: RefactorHandler,
  ) {
    this.registerChange(assetId, change, { opId, refactorHandler });
  }

  createBlock(
    assetId: string,
    params: AssetBlockParamsDTO,
    opId?: number,
  ): { blockId: string } {
    if (!params.type) throw new Error('Type is not set for new block');
    const blockId = uuidv4();
    const blockRef = `@${blockId}`;

    // Creating a block is Group A: children receive it via server-side inherited propagation, so there is nothing to deliver client-side (APPLY_SELF). The only user-visible risk is a name collision — a child already has its OWN block with this service name; surface that before saving.
    const refactor_handler: RefactorHandler = {
      checkConflicts: async (change_info) => {
        const new_name = params.name;
        if (!new_name) return RefactorHandlerConflictResult.APPLY_SELF;

        const conflicting_children: AssetFullInstanceR[] = [];
        for (const child of change_info.children) {
          const block = child.blocks.find((b) => b.name === new_name);
          // Inherited copies are reconciled by the server; only an own copy is diverging user data.
          if (block && isEffectivelyOwn(block))
            conflicting_children.push(child);
        }
        if (conflicting_children.length === 0) {
          return RefactorHandlerConflictResult.APPLY_SELF;
        }
        // Conflicts found — report them; the pipeline aggregates detections
        // from all records of the save into a single dialog.
        return { conflicts: conflicting_children };
      },
      async apply(
        change_info: RefactorApplyInfo,
        _conflict_result: Record<string, any> | null,
      ): Promise<{ changeIds: string[] }> {
        // The record ref is @uuid of a block children do not have yet, so target resolution finds no targets and the send is a no-op — kept for the pipeline contract (NO_CONFLICTS/Record paths expect apply).
        return change_info.sendToTargets();
      },
    };

    this.registerChange(
      assetId,
      {
        blocks: {
          [blockRef]: params,
        },
      },
      {
        blockRef,
        blockAnchor: null,
        opId,
        refactorHandler: refactor_handler,
      },
    );
    return {
      blockId,
    };
  }

  deleteBlock(assetId: string, blockRef: string, opId?: number) {
    // Deleting a block is Group A (A1: the same semantics for every block), so delegate to changeBlockParams — its built-in RefactorHandler already covers {delete}: conflict = the child's own copy would be lost, otherwise the delete propagates down the chain. The change content is identical ({blocks:{[ref]:{delete:true}}}).
    this.changeBlockParams(assetId, blockRef, { delete: true }, opId);
  }

  resetBlock(assetId: string, blockRef: string, opId?: number) {
    this.registerChange(
      assetId,
      {
        blocks: {
          [blockRef]: {
            reset: true,
          },
        },
      },
      {
        blockRef,
        blockAnchor: null,
        opId,
      },
    );
  }

  changeBlockParams(
    assetId: string,
    blockRef: string,
    change: AssetChangerChangeBlockParams,
    opId?: number,
  ) {
    const asset_change: AssetChangeContent = {
      blocks: {
        [blockRef]: change,
      },
    };

    const refactor_handler: RefactorHandler = {
      checkConflicts: async (change_info) => {
        const { blockId, blockName } = parseAssetNewBlockRef(
          change_info.blockRef ?? blockRef,
        );

        const conflicting_children: AssetFullInstanceR[] = [];

        let has_block_somewhere = false;

        for (const child of change_info.children) {
          const block = child.blocks.find((b) =>
            blockName ? b.name === blockName : b.id === blockId,
          );

          if (!block) continue;

          has_block_somewhere = true;

          let has_conflict = false;

          if (
            change.title !== undefined &&
            // Conflict = child title diverged from the parent baseline before our edit (baseline comes from the pipeline); without a baseline any mismatch with the new title counts as conflict (safe mode).
            (change_info.baselineTitle === undefined ||
              block.title !== change_info.baselineTitle) &&
            block.title !== change.title
          ) {
            has_conflict = true;
          }

          if (
            change.name !== undefined &&
            block.name !== blockName &&
            block.name !== change.name
          ) {
            has_conflict = true;
          }

          if (change.delete && isEffectivelyOwn(block)) {
            has_conflict = true;
          }

          if (has_conflict) conflicting_children.push(child);
        }

        if (conflicting_children.length === 0) {
          const change_affects_children =
            change.title !== undefined ||
            change.name !== undefined ||
            change.delete !== undefined;

          if (!change_affects_children || !has_block_somewhere) {
            return RefactorHandlerConflictResult.APPLY_SELF;
          }
          return RefactorHandlerConflictResult.NO_CONFLICTS;
        }
        // Conflicts found — report them; the pipeline aggregates detections
        // from all records of the save into a single dialog.
        return { conflicts: conflicting_children };
      },
      async apply(
        change_info: RefactorApplyInfo,
        _conflict_result: Record<string, any> | null,
      ): Promise<{ changeIds: string[] }> {
        // Delivery infra (target resolution, ref rebase, send, changeIds, RefactorApplyError) lives in the pipeline; the block only builds change content — for A1 (rename/title/delete) it is identical for all targets, so just send it.
        return change_info.sendToTargets();
      },
    };

    this.registerChange(assetId, asset_change, {
      blockRef,
      blockAnchor: null,
      opId,
      refactorHandler: refactor_handler,
    });
  }

  registerBlockPropsChanges(
    assetId: string,
    blockRef: string,
    blockAnchor: string | null,
    changes: AssetProps[],
    opId?: number,
    refactorHandler?: RefactorHandler,
  ) {
    if (!opId && changes.length > 1) {
      opId = this.makeOpId();
    }
    for (const change of changes) {
      this.registerChange(
        assetId,
        {
          blocks: {
            [blockRef]: {
              props: change,
            },
          },
        },
        {
          blockRef,
          blockAnchor,
          opId,
          refactorHandler,
        },
      );
    }
  }

  setBlockPropKeys(
    assetId: string,
    blockRef: string,
    blockAnchor: string | null,
    props: AssetProps,
    opId?: number,
    refactorHandler?: RefactorHandler,
  ) {
    this.registerChange(
      assetId,
      {
        blocks: {
          [blockRef]: {
            props,
          },
        },
      },
      {
        blockRef,
        blockAnchor,
        opId,
        refactorHandler,
      },
    );
  }

  setBlockPropKey(
    assetId: string,
    blockRef: string,
    blockAnchor: string | null,
    propKey: string,
    value: AssetPropValue,
    opId?: number,
    refactorHandler?: RefactorHandler,
  ) {
    this.setBlockPropKeys(
      assetId,
      blockRef,
      blockAnchor,
      {
        [propKey]: value,
      },
      opId,
      refactorHandler,
    );
  }

  deleteBlockPropKey(
    assetId: string,
    blockRef: string,
    blockAnchor: string | null,
    propKey: string,
    opId?: number,
    refactorHandler?: RefactorHandler,
  ) {
    this.deleteBlockPropKeys(
      assetId,
      blockRef,
      blockAnchor,
      [propKey],
      opId,
      refactorHandler,
    );
  }

  deleteBlockPropKeys(
    assetId: string,
    blockRef: string,
    blockAnchor: string | null,
    propKeys: string[],
    opId?: number,
    refactorHandler?: RefactorHandler,
  ) {
    this.registerChange(
      assetId,
      {
        blocks: {
          [blockRef]: {
            props: makeDeletePropKeys(propKeys),
          },
        },
      },
      {
        blockRef,
        blockAnchor,
        opId,
        refactorHandler,
      },
    );
  }

  renameBlockPropKey(
    assetId: string,
    blockRef: string,
    blockAnchor: string | null,
    oldPropKey: string,
    newPropKey: string,
    opId?: number,
    refactorHandler?: RefactorHandler,
  ) {
    this.registerChange(
      assetId,
      {
        blocks: {
          [blockRef]: {
            props: makeRenamePropKey(oldPropKey, newPropKey),
          },
        },
      },
      {
        blockRef,
        blockAnchor,
        opId,
        refactorHandler,
      },
    );
  }

  renameBlockPropKeys(
    assetId: string,
    blockRef: string,
    blockAnchor: string | null,
    renameMap: { [oldkey: string]: string },
    opId?: number,
    refactorHandler?: RefactorHandler,
  ) {
    this.registerChange(
      assetId,
      {
        blocks: {
          [blockRef]: {
            props: makeRenamePropKeys(renameMap),
          },
        },
      },
      {
        blockRef,
        blockAnchor,
        opId,
        refactorHandler,
      },
    );
  }

  async executeTask(task: () => Promise<() => Promise<any>>, opId?: number) {
    if (!opId) opId = this.makeOpId();
    const record: HistoryRecord = {
      assetId: null,
      opId,
      blockRef: null,
      blockAnchor: null,
      redo: async () => {
        const job = this._lastSavingJob.then(async () => {
          const undo = await task();
          record.undo = async () => {
            const job = this._lastSavingJob.then(async () => {
              await undo();
            });
            this._lastSavingJob = job.then(null, (_err) => {});
            await job;
          };
        });
        this._lastSavingJob = job.then(null, (_err) => {});
        await job;
      },
      undo: null,
    };
    assert(typeof record.redo === 'function');
    await this.saveChanges();
    await record.redo();
    this.cutHistory();
    this._history.push(record);
    this._historyPointer = this._history.length;
    this._savePointer = this._historyPointer;
  }

  get canUndo() {
    return this._historyPointer > 0;
  }

  get canRedo() {
    return this._historyPointer < this._history.length;
  }

  async undo(): Promise<UndoRedoResult> {
    if (!this.canUndo) {
      return {
        success: false,
        blockRef: null,
        blockAnchor: null,
      };
    }
    const execute_undo_task = async (new_p: number) => {
      const task = this._history[new_p].undo;
      assert(task && typeof task === 'function');
      this._historyPointer = new_p + 1;
      await this.saveChanges();
      this._historyPointer = new_p;
      await task();
      this._savePointer = new_p;
    };

    const job = this._lastUndoRedoJob.then(async () => {
      this._isUndoRedoBusy = 'undo';
      try {
        // Do not race an unfinished save: changeIds and undo props must refer to already-saved state.
        await this._lastSavingJob;

        let new_p = this._historyPointer - 1;
        let refactor_touched = false;

        const undo_one = async (p: number) => {
          const record = this._history[p];
          if (typeof record.undo === 'function') {
            // executeTask: its own queue with the save inside — as before.
            await execute_undo_task(p);
            return;
          }
          if (record.changeIds && record.changeIds.length > 0) {
            // Refactor: physically roll back the children's apply changes (LIFO, best-effort — regular and non-regular undo share one mechanism).
            const app_manager = this.appManager;
            assert(app_manager, 'No app manager to roll the changeIds back with');
            await this._rollbackChangeIds(app_manager, record.changeIds);
            // Invalidate, otherwise redo → undo would roll back the same changeIds again (the server is already rolled back).
            record.changeIds = undefined;
            refactor_touched = true;
          }
          // Regular records (no changeIds): no server call — the pointer moves below, pending goes out with the next save.
        };

        await undo_one(new_p);
        const undo_op = this._history[new_p].opId;
        while (new_p > 0 && this._history[new_p - 1].opId === undo_op) {
          new_p--;
          await undo_one(new_p);
        }
        this._historyPointer = new_p;

        if (refactor_touched) {
          // "Pointer rolled back + save ran immediately": the pending reverse batch (parent undo props) is sent to the server right away so parent and children end up rolled back together.
          await this.saveChanges();
        }

        return {
          success: true,
          blockRef: this._history[new_p].blockRef,
          blockAnchor: this._history[new_p].blockAnchor,
        };
      } finally {
        this._isUndoRedoBusy = false;
      }
    });
    this._lastUndoRedoJob = job.then(null, (_err) => {
      return { blockAnchor: null, blockRef: null, success: false };
    });
    return await job;
  }

  async redo(): Promise<UndoRedoResult> {
    if (!this.canRedo) {
      return {
        success: false,
        blockRef: null,
        blockAnchor: null,
      };
    }
    const execute_redo_task = async (new_p: number) => {
      const task = this._history[new_p].redo;
      assert(task && typeof task === 'function');
      this._historyPointer = new_p;
      await this.saveChanges();
      this._historyPointer = new_p + 1;
      await task();
      this._savePointer = new_p + 1;
    };

    const job = this._lastUndoRedoJob.then(async () => {
      this._isUndoRedoBusy = 'redo';
      try {
        let new_p = this._historyPointer + 1;
        if (typeof this._history[new_p - 1].redo === 'function') {
          await execute_redo_task(new_p - 1);
        }
        const redo_op = this._history[new_p - 1].opId;
        while (
          new_p < this._history.length &&
          this._history[new_p].opId === redo_op
        ) {
          new_p++;
          if (typeof this._history[new_p - 1].redo === 'function') {
            await execute_redo_task(new_p - 1);
          }
        }
        this._historyPointer = new_p;
        return {
          success: true,
          blockRef: this._history[new_p - 1].blockRef,
          blockAnchor: this._history[new_p - 1].blockAnchor,
        };
      } finally {
        this._isUndoRedoBusy = false;
      }
    });
    this._lastUndoRedoJob = job.then(null, (_err) => {
      return { blockAnchor: null, blockRef: null, success: false };
    });
    return await job;
  }

  private get _hasChangesInHistory() {
    return (
      this._historyPointer !== this._savePointer ||
      this._cutUndoForSaved.length > 0
    );
  }

  public get hasChangesAny(): boolean {
    return this._hasChangesInHistory;
  }

  hasChanges(_asset: AssetForEdit): boolean {
    return this._hasChangesInHistory;
  }

  getOptimizedSaveBatch(assetId: string): AssetChangeContent[] {
    const batches = this._getBatchedChanges();
    const batch = batches.get(assetId);
    if (!batch) return [];
    return batch.getBatch();
  }

  private _updateComputedBlockProps(exists_block: AssetBlockEntity) {
    exists_block.computed = mergeInheritedProps(
      exists_block.inherited ?? {},
      exists_block.props,
    );
    finishMergeInheritedProps(exists_block.computed);
  }

  private _applyChangesBlockProps(
    exists_block: AssetBlockEntity,
    props_change_batch: AssetPropsParamsDTO[],
  ): { undo: AssetProps[] } {
    const change_result = applyPropsChange(
      exists_block ? exists_block.props : {},
      exists_block.inherited ?? {},
      props_change_batch,
    );

    exists_block.props = change_result.props;
    this._updateComputedBlockProps(exists_block);
    return {
      undo: change_result.undo,
    };
  }

  private _applyChangesBatch(
    resultAsset: AssetForEdit,
    changes: AssetChangeContent[],
    undoRecords?: HistoryRecord[],
  ) {
    if (changes.length === 0) return;

    assert(
      !undoRecords || undoRecords.length === changes.length,
      'Undo records do not match changes length',
    );

    const blocks_map = new Map<string, AssetBlockEntity>();
    for (const block of resultAsset.blocks) {
      blocks_map.set(block.id, block);
    }

    for (let c = 0; c < changes.length; c++) {
      const ch = changes[c];
      let undo_rec: AssetChangeContent | undefined = undefined;
      if (undoRecords) {
        undo_rec = {};
        undoRecords[c].undo = undo_rec;
      }
      if (ch.title !== undefined) {
        if (undo_rec) {
          undo_rec.title = resultAsset.ownTitle;
        }
        resultAsset.title = ch.title;
        resultAsset.ownTitle = ch.title;
      }
      if (ch.icon !== undefined) {
        if (undo_rec) {
          undo_rec.icon = resultAsset.ownIcon;
        }
        resultAsset.icon = ch.icon;
        resultAsset.ownIcon = ch.icon;
      }
      for (const key of [
        'index',
        'isAbstract',
        'name',
        'parentIds',
        'workspaceId',
      ] as (keyof AssetChangerChangeMainParams)[]) {
        if (ch[key] !== undefined) {
          if (undo_rec) {
            undo_rec[key] = (resultAsset as any)[key];
          }
          (resultAsset as any)[key] = ch[key] as any;
        }
      }
      if (ch.blocks !== undefined) {
        for (const [block_ref, block_ch] of Object.entries(ch.blocks)) {
          const parsed_block_ref = parseAssetNewBlockRef(block_ref);
          let exists_block: AssetBlockEntity | undefined;
          if (parsed_block_ref.blockId) {
            exists_block = blocks_map.get(parsed_block_ref.blockId);
          } else {
            exists_block = resultAsset.blocks.find(
              (b) => b.name === parsed_block_ref.blockName,
            );
          }

          let was_new = false;
          let undo_rec_block: AssetBlockParamsDTO | undefined;
          if (undo_rec) {
            if (!undo_rec.blocks) undo_rec.blocks = {};
            undo_rec_block = {};
            if (block_ch.delete && exists_block) {
              undo_rec.blocks[`@${exists_block.id}`] = undo_rec_block;
            } else {
              undo_rec.blocks[block_ref] = undo_rec_block;
            }
          }

          if (!exists_block) {
            if (block_ch.delete) continue;
            assert(block_ch.type, 'New block has no type');

            const block_id = parsed_block_ref.blockId;
            assert(block_id, 'Block changed by name. Its id is not found');
            exists_block = {
              id: block_id,
              computed: {},
              createdAt: this._newBlockDateIso,
              inherited: null,
              props: {},
              own: true,
              ownTitle: block_ch.title !== undefined ? block_ch.title : null,
              updatedAt: this._newBlockDateIso,
              index: block_ch.index !== undefined ? block_ch.index : 0,
              name: block_ch.name !== undefined ? block_ch.name : null,
              title: block_ch.title !== undefined ? block_ch.title : null,
              type: block_ch.type,
              rights: AssetRights.FULL_ACCESS,
            };
            blocks_map.set(block_id, exists_block);
            resultAsset.blocks.push(exists_block);
            was_new = true;
            if (undo_rec_block) {
              undo_rec_block.delete = true;
            }
          } else {
            if (block_ch.delete) {
              const block_ind = resultAsset.blocks.findIndex(
                (b) =>
                  (parsed_block_ref.blockId &&
                    b.id === parsed_block_ref.blockId) ||
                  (parsed_block_ref.blockName &&
                    b.name === parsed_block_ref.blockName),
              );
              if (block_ind >= 0) resultAsset.blocks.splice(block_ind, 1);
              blocks_map.delete(exists_block.id);
              if (undo_rec_block) {
                undo_rec_block.type = exists_block.type;
                undo_rec_block.index = exists_block.index;
                undo_rec_block.name = exists_block.name;
                undo_rec_block.title = exists_block.title;
                undo_rec_block.props = exists_block.props;
              }
              continue;
            } else if (block_ch.reset) {
              if (undo_rec_block) {
                undo_rec_block.type = exists_block.type;
                undo_rec_block.index = exists_block.index;
                undo_rec_block.name = exists_block.name;
                undo_rec_block.title = exists_block.title;
                undo_rec_block.props = exists_block.props;
              }
              exists_block.props = {};
              this._updateComputedBlockProps(exists_block);
              exists_block.own = false;
            }
            for (const key of [
              'index',
              'name',
              'title',
            ] as (keyof AssetChangerChangeBlockParams)[]) {
              if (block_ch[key] !== undefined) {
                if (undo_rec_block && !block_ch.reset) {
                  undo_rec_block[key] = (exists_block as any)[key];
                }
                (exists_block as any)[key] = block_ch[key] as any;
                exists_block.own = true;
              }
            }
          }

          if (block_ch.props) {
            const block_ch_list = Array.isArray(block_ch.props)
              ? block_ch.props
              : [block_ch.props];
            const applied_props = this._applyChangesBlockProps(
              exists_block,
              block_ch_list,
            );
            exists_block.own = true;
            if (undo_rec_block && !was_new && !block_ch.reset) {
              undo_rec_block.props = applied_props.undo;
            }
          }
        }
      }
    }
  }

  // Optimize changes and group them by assetId
  private _getBatchedChanges(
    forAssetId?: string,
  ): Map<string, AssetChangeBatch> {
    const batches = new Map<string, AssetChangeBatch>();

    const add_change = (assetId: string, change: AssetChangeContent) => {
      let batch = batches.get(assetId);
      if (!batch) {
        batch = new AssetChangeBatch();
        batches.set(assetId, batch);
      }
      batch.addChange(change);
    };

    for (const change of [...this._cutUndoForSaved].reverse()) {
      if (!change.assetId) continue;
      if (forAssetId && change.assetId !== forAssetId) {
        continue;
      }
      assert(change.undo);
      assert(typeof change.undo !== 'function');
      add_change(change.assetId, change.undo);
    }

    let changes: HistoryRecord[];
    const need_redo = this._savePointer < this._historyPointer;
    if (need_redo) {
      changes = this._history.slice(this._savePointer, this._historyPointer);
    } else {
      changes = [
        ...this._history.slice(this._historyPointer, this._savePointer),
      ].reverse();
    }
    for (const change of changes) {
      if (!change.assetId) continue;
      if (forAssetId && change.assetId !== forAssetId) {
        continue;
      }
      const action = change[need_redo ? 'redo' : 'undo'];
      assert(action);
      assert(typeof action !== 'function');
      add_change(change.assetId, action);
    }

    return batches;
  }

  applyChanges(asset: AssetForEdit): AssetForEdit {
    if (!this._hasChangesInHistory) {
      return asset;
    }

    const batches = this._getBatchedChanges(asset.id);
    const batch = batches.get(asset.id);
    if (!batch) {
      return asset;
    }

    const result: AssetForEdit = {
      ...asset,
      blocks: asset.blocks.map((block) => {
        return {
          ...block,
          props: {
            ...block.props,
          },
        };
      }),
    };

    this._applyChangesBatch(result, batch.getBatch());

    return result;
  }

  async saveChanges(): Promise<boolean> {
    if (!this._hasChangesInHistory) {
      return false;
    }

    const job = this._lastSavingJob.then(async () => {
      // Re-check AFTER previously queued saves have settled: they may have
      // consumed exactly the changes this call was invoked for, and sending
      // again would re-emit already-persisted ops (and stale undo entries)
      // to the server — e.g. a just-added block being reverted.
      if (!this._hasChangesInHistory) {
        return false;
      }
      const batches = this._getBatchedChanges();
      if (batches.size === 0) return false;

      const history_old = [...this._history];
      const save_pointer_old = this._savePointer;
      const history_pointer_old = this._historyPointer;

      try {
        this._isSaving = true;

        // Refactor path (steps 2.1-2.2): classify the pending changes,
        // split them into save groups and save the groups sequentially.
        const pending = this._getPendingRecords();
        const contexts = await this._loadRefactorContexts(pending);
        if (contexts.size > 0) {
          const grouping = await this._formChangeGroups(pending, contexts);
          if (grouping === null) {
            // The user cancelled the refactor: roll up the whole save.
            // Nothing is sent and the pointers stay untouched, so the
            // changes remain pending in history (undo/redo preserved).
            return false;
          }
          await this._saveGroupsSequentially(grouping, contexts);
          return true;
        }
        // No refactor targets — the regular save path below runs as always.

        const request = [...batches.entries()].map(([assetId, batch]) => ({
          assetId,
          changes: batch.getBatch(),
        }));

        const response = await this._saveChangesImpl(request);

        // Формируем undo
        if (history_pointer_old > save_pointer_old) {
          const history_to_undo = history_old.slice(
            save_pointer_old,
            history_pointer_old,
          );
          for (const original of response.originals) {
            this._applyChangesBatch(
              original,
              history_to_undo.map((x) => {
                assert(typeof x.redo !== 'function');
                return x.redo;
              }),
              history_to_undo,
            );
          }
        }

        // Если история после обновления не совпадает - ищем начало разрыва
        let common_i = -1;
        while (
          common_i < history_old.length - 1 &&
          common_i < this._history.length - 1 &&
          history_old[common_i + 1].opId === this._history[common_i + 1].opId
        ) {
          common_i++;
        }
        this._cutUndoForSaved = history_old.slice(
          common_i + 1,
          history_pointer_old,
        );
        this._savePointer = Math.min(common_i + 1, history_pointer_old);
      } finally {
        this._isSaving = false;
      }

      return true;
    });
    this._lastSavingJob = job.then(null, (_err) => {});
    return job;
  }
}
