import CreatorAssetManager from '../managers/CreatorAssetManager';
import type { RefactorChangeContext } from './RefactorHandler';
import type { IAppManager } from '../managers/IAppManager';
import {
  AssetChanger,
  type HistorySaveRequest,
  type HistorySaveResponse,
} from './AssetChanger';
import {
  copyAssetFullData,
  type AssetFullInstanceR,
} from './AssetFullInstance';

export class AssetChangerDefault extends AssetChanger {
  private readonly _appManager: IAppManager;

  constructor(
    appManager: IAppManager,
    private _assetFull: AssetFullInstanceR | null,
    private _customProjectId: string | null = null,
  ) {
    super();
    this._appManager = appManager;
  }

  protected override get appManager(): IAppManager {
    return this._appManager;
  }

  protected override async _checkHasChildren(
    assetId: string,
  ): Promise<boolean | null> {
    try {
      return await this.appManager
        .get(CreatorAssetManager)
        .checkHasChildrenViaCache(assetId);
    } catch (err) {
      // The refactor would be skipped for this asset from here on — report it instead of failing silently (children stay stale otherwise).
      this._notifyError(
        this.appManager,
        this.appManager.$t('refactor.errors.hasChildren'),
      );
      console.warn('AssetChanger: has-children check failed for', assetId, err);
      return null;
    }
  }

  protected override async _loadRefactorContext(
    assetId: string,
  ): Promise<RefactorChangeContext | null> {
    try {
      const creator_asset_manager = this.appManager.get(CreatorAssetManager);
      const res = await creator_asset_manager.getAssetInstancesList({
        where: { typeids: assetId },
      });
      const children = res.list.filter((child) =>
        creator_asset_manager.canChangeAsset(child),
      );
      if (children.length === 0) return null;
      return { appManager: this.appManager, children };
    } catch (err) {
      // The refactor would be skipped for this asset from here on — report it instead of failing silently (children stay stale otherwise).
      this._notifyError(
        this.appManager,
        this.appManager.$t('refactor.errors.contextLoad'),
      );
      console.warn(
        'AssetChanger: refactor context load failed for',
        assetId,
        err,
      );
      return null;
    }
  }

  protected override async _saveChangesImpl(
    requests: HistorySaveRequest[],
  ): Promise<HistorySaveResponse> {
    const response: HistorySaveResponse = {
      originals: [],
      changeIds: [],
    };
    if (!this._assetFull) {
      // Changes exist (the caller only saves when there are any) but the
      // editor is gone — the save pointers still advance, so without a
      // trace these changes would be dropped completely silently.
      console.warn(
        'AssetChanger: dropping save for asset',
        requests.map((r) => r.assetId).join(', '),
        '— editor is not bound to an asset',
      );
      return response;
    }
    const options = this._customProjectId ? { pid: this._customProjectId } : {};
    for (const request of requests) {
      if (request.assetId !== this._assetFull.id) {
        // The save pointers still advance past these changes — without a
        // trace they would be dropped completely silently.
        console.warn(
          'AssetChanger: dropping save request for asset',
          request.assetId,
          '— editor is bound to',
          this._assetFull.id,
        );
        continue;
      }
      const original = copyAssetFullData(this._assetFull);
      response.originals.push(original);

      const res = await this.appManager
        .get(CreatorAssetManager)
        .makeAssetMultipleChange(
          { id: [original.id] },
          request.changes,
          options,
        );
      response.changeIds.push(...res.changeIds);
    }
    return response;
  }
}
