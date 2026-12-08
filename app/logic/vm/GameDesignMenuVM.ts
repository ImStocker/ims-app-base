import CreatorAssetManager from '../managers/CreatorAssetManager';
import {
  WORKSPACE_TYPE_COLLECTION,
  type ChangeWorkspaceRequest,
  type Workspace,
} from '../types/Workspaces';
import type {
  AssetForEdit,
  AssetForSelection,
  AssetShort,
  AssetWhereParams,
} from '../types/AssetsType';
import DialogManager from '../managers/DialogManager';
import UiManager from '../managers/UiManager';
import PromptDialog from '../../components/Common/PromptDialog.vue';
import FastCreateAssetDialog from '../../components/Asset/FastCreateAssetDialog.vue';
import { markRaw, reactive, unref, watch } from 'vue';
import ProjectManager from '../managers/ProjectManager';
import { assert } from '../utils/typeUtils';
import type { ProjectTreeSelectedItem } from './IProjectTreePresenterVM';
import ConfirmDialog from '../../components/Common/ConfirmDialog.vue';
import { openProjectLink } from '../router/routes-helpers';
import { convertTranslatedTitle } from '../utils/assets';
import { DISCUSSION_ASSET_ID } from '../constants';
import {
  MIN_ASSET_RIGHTS_TO_READ,
  MIN_WORKSPACE_RIGHTS_TO_ADD_CONTENT,
  MIN_WORKSPACE_RIGHTS_TO_CHANGE,
  MIN_WORKSPACE_RIGHTS_TO_READ,
  MIN_WORKSPACE_RIGHTS_TO_RENAME,
} from '../types/Rights';
import type { ExtendedMenuListItem, MenuListItem } from '../types/MenuList';
import SetUpAccessDialog from '../../components/Asset/Rights/SetUpAccessDialog.vue';
import AssetLinksDialog from '../../components/Asset/AssetLinksDialog.vue';
import AssetSettingsDialog from '../../components/Asset/AssetSettingsDialog.vue';
import CreateWorkspaceDialog from '../../components/Asset/CreateWorkspaceDialog.vue';
import type {
  AssetProps,
  AssetPropValueAsset,
  AssetPropValueSelection,
} from '../types/Props';
import type { AssetPropWhere } from '../types/PropsWhere';
import {
  convertFilterExprToPropWhere,
  parseFilterExpression,
  splitTopLevelQuery,
} from '../expression/filter/filterExpression';
import ChangeCollectionTypeDialog from '../../components/Asset/ChangeCollectionTypeDialog.vue';
import SelectAssetIconDialog from '../../components/Asset/SelectAssetIconDialog.vue';
import SelectAssetColorDialog from '../../components/Asset/SelectAssetColorDialog.vue';
import {
  getWorkspaceColorName,
  getWorkspaceIconName,
} from '../utils/workspaceAppearance';
import { isWorkspaceInsideCollection } from '../../components/GameDesign/workspaceUtils';
import ProjectContentManager from '../managers/ProjectContentManager';
import {
  getDefaultProjectTreePresenterVMOptions,
  ProjectTreePresenterVM,
  type ProjectTreePresenterVMOptions,
} from '../../components/Asset/ProjectTree/ProjectTreePresenterVM';
import type { IAppManager } from '../managers/IAppManager';
import {
  TREE_PRESENTER_ROOT_STATE_ID,
  type TreePresenterItem,
} from '../../components/Common/TreePresenter/TreePresenter';
import type { ProjectTreeItemPayload } from '../../components/Asset/ProjectTree/ProjectTreePresenterBaseVM';
import SetUpNotificationsDialog from '#components/Asset/Rights/SetUpNotificationsDialog.vue';

export class GameDesignMenuVM extends ProjectTreePresenterVM {
  private _searchValue: AssetPropValueSelection | null = null;
  private _selectionState = reactive({
    items: [] as ProjectTreeSelectedItem[],
  });
  private _stopRouteWatch: (() => void) | null = null;
  public replaceMode = false;
  public replaceFindText = '';
  public replaceWholeProp = false;
  public replaceMatchCase = false;

  constructor(
    appManager: IAppManager,
    public rootWorkspaceId: string | null,
  ) {
    super(appManager, getDefaultProjectTreePresenterVMOptions());
    this.setOptions(this._getTreePresenterOptions());
    this._stopRouteWatch = watch(
      () => unref(this.appManager.getRouter().currentRoute),
      () => {
        this._selectionState.items = [];
      },
    );
  }

  override destroy() {
    if (this._stopRouteWatch) {
      this._stopRouteWatch();
      this._stopRouteWatch = null;
    }
    super.destroy();
  }

  public get searchValue(): AssetPropValueSelection | null {
    return this._searchValue;
  }

  public set searchValue(val: AssetPropValueSelection | null) {
    this._searchValue = val;
    this.setOptions(this._getTreePresenterOptions());
  }

  private _parseWhereExpr(expr: string): AssetPropWhere {
    const source = (expr ?? '').trim();
    if (!source) return {};
    try {
      const parsed = parseFilterExpression(source);
      if (parsed) return convertFilterExprToPropWhere(parsed);
    } catch {
      return { query: source };
    }
    return { query: source };
  }

  private _getSearchParts(): { findText: string; where: AssetPropWhere } {
    const raw = this.searchValue?.Str ?? '';
    const { find, where } = splitTopLevelQuery(raw);
    const findText = (this.replaceMode ? this.replaceFindText : find).trim();
    const whereExpr = (this.replaceMode ? raw : where).trim();
    return { findText, where: this._parseWhereExpr(whereExpr) };
  }

  public getSearchFindProps(): AssetProps | null {
    const { findText } = this._getSearchParts();
    return findText ? { '': findText } : null;
  }

  public getSearchFindOptions(): { wholeProp?: boolean; ignoreCase?: boolean } {
    if (!this.replaceMode) {
      return { wholeProp: false, ignoreCase: true };
    }
    return {
      wholeProp: this.replaceWholeProp,
      ignoreCase: !this.replaceMatchCase,
    };
  }

  public splitCurrentSearch(): { find: string; where: string } {
    return splitTopLevelQuery(this.searchValue?.Str ?? '');
  }

  public setReplaceState(state: {
    mode: boolean;
    find: string;
    wholeProp: boolean;
    matchCase: boolean;
  }) {
    this.replaceMode = state.mode;
    this.replaceFindText = state.find;
    this.replaceWholeProp = state.wholeProp;
    this.replaceMatchCase = state.matchCase;
    this.setOptions(this._getTreePresenterOptions());
  }

  public getSearchWhere(): AssetPropWhere {
    const { where } = this._getSearchParts();
    return {
      ...where,
      issystem: false,
      workspaceids: this.rootWorkspaceId,
    };
  }

  public setSearchFromExpression(expr: string) {
    const source = (expr ?? '').trim();
    if (!source) {
      this.searchValue = null;
      return;
    }
    let where: AssetPropWhere = { query: source };
    try {
      const parsed = parseFilterExpression(source);
      if (parsed) where = convertFilterExprToPropWhere(parsed);
    } catch {
      where = { query: source };
    }
    this.searchValue = { Str: source, Where: where } as AssetPropValueSelection;
  }

  public canOpenReplaceInSearch(): boolean {
    const root_workspace = this.rootWorkspaceCached;
    if (!root_workspace) return false;
    return root_workspace.rights >= MIN_WORKSPACE_RIGHTS_TO_CHANGE;
  }

  public canReplaceInSearch(find: string, replace: string): boolean {
    if (!this.canOpenReplaceInSearch()) return false;
    return find.trim().length > 0 && replace.trim().length > 0;
  }

  public async replaceAllInSearch(
    find: string,
    replace_value: string,
    options?: { wholeProp?: boolean; ignoreCase?: boolean },
  ): Promise<boolean> {
    const find_text = find.trim();
    if (!find_text || !replace_value.trim()) return false;

    const where = this.getSearchWhere();
    const find_pattern: AssetProps = { '': find_text };

    const find_options = options ?? this.getSearchFindOptions() ?? undefined;

    // Preview: ask the database how many matches the replace would touch
    const preview = await this.appManager.get(UiManager).doTask(() =>
      this.appManager.get(CreatorAssetManager).findAssets({
        where,
        find: find_pattern,
        options: find_options,
      }),
    );
    if (!preview.success) return false;

    const found_num = preview.result.ids.length;
    if (found_num === 0) {
      this.appManager
        .get(UiManager)
        .showSuccess(this.appManager.$t('gddPage.menu.replaceNothing'));
      return true;
    }

    const confirmed = await this.appManager
      .get(DialogManager)
      .show(ConfirmDialog, {
        header: this.appManager.$t('gddPage.menu.replaceConfirmHeader'),
        message: this.appManager.$t(
          preview.result.more
            ? 'gddPage.menu.replaceConfirmMore'
            : 'gddPage.menu.replaceConfirm',
          { num: found_num },
        ),
        yesCaption: this.appManager.$t('gddPage.menu.replaceAll'),
      });
    if (!confirmed) return false;

    const res = await this.appManager.get(UiManager).doTask(() =>
      this.appManager.get(CreatorAssetManager).changeAssetsReplace({
        where,
        find: find_pattern,
        replace: { '': replace_value },
        options: find_options,
      }),
    );
    if (!res.success) return false;

    const change_id = res.result.changeId;
    const changed_num = res.result.ids.length;
    if (changed_num > 0 && change_id) {
      this.appManager
        .get(UiManager)
        .showSuccess(
          this.appManager.$t('gddPage.menu.replaceDone', { num: changed_num }),
          {
            action: this.appManager.$t('gddPage.menu.replaceUndo'),
            onAction: () => {
              this.appManager
                .get(UiManager)
                .doTask(() =>
                  this.appManager
                    .get(CreatorAssetManager)
                    .changeAssetsUndo({ changeId: change_id }),
                );
            },
          },
        );
    } else {
      this.appManager
        .get(UiManager)
        .showSuccess(this.appManager.$t('gddPage.menu.replaceNothing'));
    }
    return true;
  }

  private _getTreePresenterOptions(): ProjectTreePresenterVMOptions {
    const { findText, where } = this._getSearchParts();
    const hasSearch = !!(findText || (this.searchValue?.Str ?? '').trim());
    return {
      showWorkspaceTree: !hasSearch,
      assetWhere: {
        ...where,
        ...(findText ? { query: findText } : {}),
        issystem: false,
        workspaceids: this.rootWorkspaceId,
      },
      find: findText ? { '': findText } : null,
      findOptions: this.getSearchFindOptions(),
      allowDragChange: true,
      additionalOptions: [],
      allowSelectWorkspaces: true,
      hideNonAlternativeWorkspaces: false,
      showAssetInheritance: false,
      showAssetContent: this.type === 'gdd',
      hideEmptyWorkspaces: false,
    };
  }

  get rootWorkspaceCached() {
    if (this.rootWorkspaceId === null) return null;
    return this.appManager
      .get(CreatorAssetManager)
      .getWorkspaceByIdViaCacheSync(this.rootWorkspaceId);
  }

  get rootWorkspaceCachedParents(): string[] {
    const res: string[] = [];
    const recursive = (w: Workspace) => {
      res.unshift(w.id);
      if (w.parentId) {
        const parent = this.appManager
          .get(CreatorAssetManager)
          .getWorkspaceByIdViaCacheSync(w.parentId);
        if (parent) recursive(parent);
      }
    };
    if (this.rootWorkspaceCached) {
      recursive(this.rootWorkspaceCached);
    }
    return res;
  }

  get type(): 'gdd' | 'discussions' {
    const discussions_workspace_id = this.appManager
      .get(ProjectManager)
      .getWorkspaceIdByName('discussions');
    const parents = this.rootWorkspaceCachedParents;
    if (
      discussions_workspace_id &&
      parents.includes(discussions_workspace_id)
    ) {
      return 'discussions';
    } else {
      return 'gdd';
    }
  }

  private _routeSelection(): ProjectTreeSelectedItem[] {
    const selectedAssetId = unref(this.appManager.getRouter().currentRoute)
      .params.assetId;
    if (selectedAssetId) {
      const id = Array.isArray(selectedAssetId)
        ? selectedAssetId[0]
        : selectedAssetId;
      return [{ id: id, type: 'asset' }];
    }
    const selectedWorkspaceId = unref(this.appManager.getRouter().currentRoute)
      .params.workspaceId;
    if (selectedWorkspaceId) {
      const id = Array.isArray(selectedWorkspaceId)
        ? selectedWorkspaceId[0]
        : selectedWorkspaceId;
      return [{ id: id, type: 'workspace' }];
    }
    return [];
  }

  get selection(): ProjectTreeSelectedItem[] {
    if (this._selectionState.items.length > 0) {
      return this._selectionState.items;
    }
    return this._routeSelection();
  }

  set selection(val: ProjectTreeSelectedItem[]) {
    this._selectionState.items = [...val];
    if (val.length !== 1) return;
    if (val[0].type === 'asset') {
      openProjectLink(this.appManager, this.getProjectInfo(), {
        name: 'project-asset-by-id',
        params: {
          assetId: val[0].id,
        },
      });
    } else if (val[0].type === 'workspace') {
      openProjectLink(this.appManager, this.getProjectInfo(), {
        name: 'project-workspace-by-id',
        params: {
          workspaceId: val[0].id,
        },
      });
    }
  }

  setMultiSelection(val: ProjectTreeSelectedItem[]) {
    this._selectionState.items = [...val];
  }

  getAssetMenu(asset: AssetShort): ExtendedMenuListItem[] {
    const assetActions = [] as ExtendedMenuListItem[];
    const is_desktop = this.appManager.$appConfiguration.isDesktop;
    assetActions.push({
      title: this.appManager.$t('common.contextMenu.openPageInNewTab'),
      action: () =>
        openProjectLink(
          this.appManager,
          this.getProjectInfo(),
          {
            name: 'project-asset-by-id',
            params: {
              assetId: asset.id,
            },
          },
          true,
        ),
      icon: 'newTab',
    });
    if (is_desktop) {
      assetActions.push({
        title: this.appManager.$t(
          'mainMenu.' +
            (typeof process !== 'undefined' && process.platform === 'darwin'
              ? 'showInFinder'
              : 'showInExplorer'),
        ),
        icon: 'ri-folder-open-line',
        action: async () => {
          const asset_local_path = is_desktop
            ? await this.appManager
                .get(CreatorAssetManager)
                .getAssetLocalPath(asset.id)
            : null;
          if (asset_local_path) {
            await window.imshost.shell.showItemInFolder(asset_local_path);
          }
        },
      });
    }
    assetActions.push({
      type: 'separator',
    });
    if (
      this.appManager.get(ProjectManager).isAdmin() &&
      this.rootWorkspaceCached &&
      this.rootWorkspaceCached.rights >= MIN_WORKSPACE_RIGHTS_TO_CHANGE &&
      !is_desktop
    ) {
      assetActions.push({
        title: this.appManager.$t('gddPage.setUpAccess'),
        action: () =>
          this.appManager.get(DialogManager).show(SetUpAccessDialog, {
            assetId: asset.id,
          }),
        icon: 'ri-lock-fill',
      });
    }
    if (!is_desktop) {
      assetActions.push({
        title: this.appManager.$t('gddPage.setUpNotifications'),
        action: () =>
          this.appManager.get(DialogManager).show(SetUpNotificationsDialog, {
            assetId: asset.id,
          }),
        icon: 'ri-notification-fill',
      });
    }
    const asset_is_discussion =
      asset.typeIds && asset.typeIds.includes(DISCUSSION_ASSET_ID);
    if (this.appManager.get(CreatorAssetManager).canChangeAsset(asset)) {
      assetActions.push({
        title: this.appManager.$t('gddPage.settings'),
        icon: 'settings',
        action: () =>
          this.appManager.get(DialogManager).show(AssetSettingsDialog, {
            assetIds: [asset.id],
          }),
      });
    }
    if (asset.rights >= MIN_ASSET_RIGHTS_TO_READ) {
      assetActions.push({
        title: this.appManager.$t('gddPage.showLinks'),
        icon: 'links',
        action: () =>
          this.appManager.get(DialogManager).show(AssetLinksDialog, {
            assetIds: [asset.id],
          }),
      });
    }
    if (
      this.appManager.get(CreatorAssetManager).canCreateAsset() &&
      this.rootWorkspaceCached &&
      this.rootWorkspaceCached.rights >= MIN_WORKSPACE_RIGHTS_TO_ADD_CONTENT &&
      !asset_is_discussion
    ) {
      assetActions.push({
        title: this.appManager.$t('common.dialogs.duplicate'),
        action: () => this.copyElement(asset),
        icon: 'copy',
      });
      assetActions.push({
        title: this.appManager.$t('asset.createInstance'),
        action: () => this.createAsset(asset.workspaceId, asset.id),
      });
    }
    if (this.appManager.get(CreatorAssetManager).canRenameAsset(asset)) {
      assetActions.push({
        title: this.appManager.$t('common.dialogs.rename'),
        action: () => this.renameElement(asset),
        icon: 'edit',
      });
    }
    if (!asset_is_discussion) {
      assetActions.push({
        title: this.appManager.$t('gddPage.export'),
        icon: 'export',
        children: [
          {
            title: this.appManager.$t('gddPage.exportToMD'),
            action: async () =>
              await this.appManager
                .get(ProjectContentManager)
                .exportToDocumentAsset(asset, 'md'),
          },
          {
            title: this.appManager.$t('gddPage.exportToPDF'),
            action: async () =>
              await this.appManager
                .get(ProjectContentManager)
                .exportToDocumentAsset(asset, 'pdf'),
          },
          {
            title: this.appManager.$t('gddPage.exportToJSON'),
            action: async () =>
              await this.appManager
                .get(ProjectContentManager)
                .exportToJSONAsset(asset),
          },

          {
            title: this.appManager.$t('gddPage.exportWithCustomFormat'),
            action: () =>
              this.appManager
                .get(ProjectContentManager)
                .exportAssetWithCustomFormat(asset),
          },
          ...(is_desktop
            ? [
                {
                  type: 'separator',
                },
                {
                  title: this.appManager.$t('autoExport.setupAutoExport'),
                  action: () => {
                    openProjectLink(this.appManager, this.getProjectInfo(), {
                      name: 'project-autoexport',
                    });
                  },
                },
              ]
            : []),
        ].filter((x) => x) as MenuListItem[],
      });
    }
    if (this.appManager.get(CreatorAssetManager).canDeleteAsset(asset)) {
      const multi = this._multiSelectionContext({
        type: 'asset',
        id: asset.id,
      });
      const count = multi ? multi.length : 0;
      const suffix = count > 1 ? ` (${count})` : '';
      assetActions.push({
        title:
          count > 1
            ? this.appManager.$t('common.dialogs.delete') + suffix
            : this.appManager.$t('sourcePage.elements.delete'),
        action: () =>
          count > 1
            ? this.deleteSelectionMenu(multi!)
            : this.deleteAssetMenu(asset),
        icon: 'delete',
        danger: true,
      });
    }
    return assetActions;
  }
  getWorkspaceMenu(workspace: Workspace): ExtendedMenuListItem[] {
    const workspaceActions = [] as ExtendedMenuListItem[];
    const has_parent = !!workspace.parentId;
    const is_desktop = this.appManager.$appConfiguration.isDesktop;
    workspaceActions.push({
      title: this.appManager.$t('common.contextMenu.openPageInNewTab'),
      action: () =>
        openProjectLink(
          this.appManager,
          this.getProjectInfo(),
          {
            name: 'project-workspace-by-id',
            params: {
              workspaceId: workspace.id,
            },
          },
          true,
        ),
      icon: 'newTab',
    });
    if (is_desktop) {
      workspaceActions.push({
        title: this.appManager.$t(
          'mainMenu.' +
            (typeof process !== 'undefined' && process.platform === 'darwin'
              ? 'openInFinder'
              : 'openInExplorer'),
        ),
        icon: 'ri-folder-open-line',
        action: async () => {
          const workspace_local_path = is_desktop
            ? await this.appManager
                .get(CreatorAssetManager)
                .getWorkspaceLocalPath(workspace.id)
            : null;
          if (workspace_local_path) {
            const workspace_exists =
              await window.imshost.fs.exists(workspace_local_path);
            if (workspace_exists) {
              await window.imshost.shell.showFolder(workspace_local_path);
            }
          }
        },
      });
    }
    workspaceActions.push({
      type: 'separator',
    });
    if (
      this.appManager.get(ProjectManager).isAdmin() &&
      workspace.rights >= MIN_WORKSPACE_RIGHTS_TO_CHANGE &&
      !is_desktop
    ) {
      workspaceActions.push({
        title: this.appManager.$t('gddPage.setUpAccess'),
        action: () =>
          this.appManager.get(DialogManager).show(SetUpAccessDialog, {
            workspaceId: workspace.id,
          }),
        icon: 'ri-lock-fill',
      });
    }
    const is_member = this.appManager
      .get(ProjectManager)
      .getUserRoleInProject();
    if (
      workspace.rights >= MIN_WORKSPACE_RIGHTS_TO_READ &&
      is_member &&
      !is_desktop
    ) {
      workspaceActions.push({
        title: this.appManager.$t('gddPage.setUpNotifications'),
        action: () =>
          this.appManager.get(DialogManager).show(SetUpNotificationsDialog, {
            workspaceId: workspace.id,
          }),
        icon: 'ri-notification-fill',
      });
    }

    if (workspace.rights >= MIN_WORKSPACE_RIGHTS_TO_ADD_CONTENT) {
      let create_element_menu_item: ExtendedMenuListItem = {
        icon: 'ri-file-add-fill',
        isMain: true,
      };
      if (
        this.type === 'discussions' ||
        workspace.props.type === 'collection'
      ) {
        create_element_menu_item = {
          ...create_element_menu_item,
          title: this.appManager.$t(
            'sourcePage.' +
              (this.type === 'discussions' ? 'discussions' : 'elements') +
              '.create',
          ),
          action: () => {
            let base_type = undefined as string | undefined;
            if (
              workspace.props.type === 'collection' &&
              workspace.props.asset
            ) {
              if ((workspace.props.asset as AssetPropValueAsset).AssetId) {
                base_type = (workspace.props.asset as AssetPropValueAsset)
                  .AssetId;
              }
            }
            this.createAsset(workspace.id, base_type);
          },
        };
      } else {
        create_element_menu_item = {
          ...create_element_menu_item,
          title: this.appManager.$t('sourcePage.elements.create'),
          children: [
            {
              name: 'createElement',
            },
          ],
        };
      }
      workspaceActions.push(create_element_menu_item);

      let create_folder_menu_item: ExtendedMenuListItem = {
        icon: 'ri-folder-add-line',
        isMain: true,
      };
      if (
        this.type === 'discussions' ||
        workspace.props.type === 'collection'
      ) {
        create_folder_menu_item = {
          ...create_folder_menu_item,
          title: this.appManager.$t('sourcePage.folders.create'),
          action: () => {
            this.createFolder({
              parentId: workspace.id,
              type:
                workspace.props.type === 'collection'
                  ? workspace.props.type
                  : undefined,
              props: {
                asset: workspace.props.asset,
              },
              fixedCollection: workspace.props.type === 'collection',
            });
          },
        };
      } else {
        create_folder_menu_item = {
          ...create_folder_menu_item,
          title: this.appManager.$t('sourcePage.folders.create'),
          children: [
            {
              name: 'createFolder',
            },
          ],
        };
      }

      workspaceActions.push(create_folder_menu_item);
    }
    if (workspace.rights >= MIN_WORKSPACE_RIGHTS_TO_RENAME && has_parent) {
      workspaceActions.push({
        title: this.appManager.$t('common.dialogs.rename'),
        action: () => this.renameWorkspace(workspace),
        icon: 'edit',
      });
      if (
        workspace.props.type === WORKSPACE_TYPE_COLLECTION &&
        !isWorkspaceInsideCollection(this.appManager, workspace.id)
      ) {
        workspaceActions.push({
          title: this.appManager.$t(
            'sourcePage.folders.collection.changeCollectionType',
          ),
          action: () => this.changeCollectionType(workspace),
          icon: 'settings',
        });
      }
      workspaceActions.push({
        title: this.appManager.$t('assetEditor.blockMenu.setServiceName'),
        action: () => this.setServiceName(workspace),
        icon: 'serviceName',
      });
    }
    if (workspace.rights >= MIN_WORKSPACE_RIGHTS_TO_CHANGE) {
      workspaceActions.push({
        title: this.appManager.$t('assetEditor.changeIcon'),
        action: () => this.changeWorkspaceIcon(workspace),
        icon: 'ri-image-2-line',
      });
      workspaceActions.push({
        title: this.appManager.$t('assetEditor.changeColor'),
        action: () => this.changeWorkspaceColor(workspace),
        icon: 'ri-palette-line',
      });
    }
    if (
      workspace.rights >= MIN_WORKSPACE_RIGHTS_TO_READ &&
      this.type !== 'discussions'
    ) {
      workspaceActions.push({
        title: this.appManager.$t('gddPage.export'),
        icon: 'export',
        children: [
          {
            title: this.appManager.$t('gddPage.exportToMD'),
            action: () =>
              this.appManager
                .get(ProjectContentManager)
                .exportWorkspaceToDocument(workspace, 'md'),
          },
          {
            title: this.appManager.$t('gddPage.exportToPDF'),
            action: () =>
              this.appManager
                .get(ProjectContentManager)
                .exportWorkspaceToDocument(workspace, 'pdf'),
          },
          {
            title: this.appManager.$t('gddPage.exportToJSON'),
            action: () =>
              this.appManager
                .get(ProjectContentManager)
                .exportWorkspaceToJSON(workspace),
          },
          ...(workspace.props.type == 'collection'
            ? [
                {
                  title: this.appManager.$t('gddPage.exportWithCustomFormat'),
                  action: () =>
                    this.appManager
                      .get(ProjectContentManager)
                      .exportCollectionWithCustomFormat(workspace),
                },
              ]
            : []),
          ...(is_desktop
            ? [
                {
                  type: 'separator',
                },
                {
                  title: this.appManager.$t('autoExport.setupAutoExport'),
                  action: () => {
                    openProjectLink(this.appManager, this.getProjectInfo(), {
                      name: 'project-autoexport',
                    });
                  },
                },
              ]
            : []),
        ].filter((x) => x) as MenuListItem[],
      });
    }
    if (
      workspace.rights >= MIN_WORKSPACE_RIGHTS_TO_ADD_CONTENT &&
      this.type !== 'discussions' &&
      !is_desktop
    ) {
      workspaceActions.push({
        title: this.appManager.$t('gddPage.import'),
        action: () =>
          this.appManager.get(ProjectContentManager).importAsset(workspace),
        icon: 'import',
      });
    }
    if (
      this.appManager.get(CreatorAssetManager).canDeleteWorkspace(workspace) &&
      has_parent
    ) {
      const multi = this._multiSelectionContext({
        type: 'workspace',
        id: workspace.id,
      });
      const count = multi ? multi.length : 0;
      const suffix = count > 1 ? ` (${count})` : '';
      workspaceActions.push({
        title:
          count > 1
            ? this.appManager.$t('common.dialogs.delete') + suffix
            : this.appManager.$t('sourcePage.folders.delete'),
        action: () =>
          count > 1
            ? this.deleteSelectionMenu(multi!)
            : this.deleteWorkspaceMenu(workspace),
        danger: true,
        icon: 'delete',
      });
    }

    return workspaceActions;
  }

  getProjectInfo() {
    const res = this.appManager.get(ProjectManager).getProjectInfo();
    assert(res);
    return res;
  }

  private async _openNewElement(id: string) {
    const project_info = this.appManager.get(ProjectManager).getProjectInfo();
    if (!project_info) return;
    openProjectLink(this.appManager, project_info, {
      name: 'project-asset-by-id',
      params: {
        assetId: id,
      },
    });
  }

  async createAsset(
    parent_workspace_id?: string | null,
    parent_asset_id?: string,
  ): Promise<void> {
    await this.appManager.get(UiManager).doTask(async () => {
      let fast_create_dialog;
      if (this.type === 'gdd') {
        fast_create_dialog = markRaw(
          this.appManager.get(DialogManager).create(FastCreateAssetDialog, {
            set: {
              workspaceId: parent_workspace_id,
              parentIds: parent_asset_id ? [parent_asset_id] : [],
            },
          }),
        );
      } else {
        fast_create_dialog = markRaw(
          this.appManager.get(DialogManager).create(FastCreateAssetDialog, {
            set: {
              workspaceId: parent_workspace_id,
              parentIds: [DISCUSSION_ASSET_ID],
            },
            disableChangeType: true,
            disableChangeWorkspace: true,
          }),
        );
      }
      const new_asset = await fast_create_dialog.open();
      if (new_asset) {
        await this._openNewElement(new_asset.id);
      }
    });
  }

  async renameAsset(id: string, title: string) {
    await this.appManager.get(CreatorAssetManager).changeAssets({
      where: {
        id: id,
      },
      set: {
        title,
      },
    });
  }

  async copyAsset(full: AssetForEdit | null, title: string) {
    const res = await this.appManager
      .get(CreatorAssetManager)
      .copyAsset(full, title);
    await this._openNewElement(res.ids[0]);
  }

  async deleteAsset(params: { where: AssetWhereParams }) {
    await this.appManager.get(CreatorAssetManager).deleteAssets(params);
  }

  async copyElement(asset: AssetShort) {
    let title = asset.title ?? '';
    if (title) title += ' - 2';
    const new_title = (
      (await this.appManager.get(DialogManager).show(PromptDialog, {
        header: this.appManager.$t('sourcePage.elements.copy', {
          element: convertTranslatedTitle(asset.title ?? '', (...args) =>
            this.appManager.$t(...args),
          ),
        }),
        message: this.appManager.$t('sourcePage.elements.inputElementName'),
        yesCaption: this.appManager.$t('common.dialogs.copy'),
        value: title,
      })) ?? ''
    ).trim();
    if (new_title) {
      await this.appManager.get(UiManager).doTask(async () => {
        const full = await this.appManager
          .get(CreatorAssetManager)
          .getAssetInstance(asset.id);
        await this.copyAsset(full, new_title);
      });
    }
  }

  async renameElement(asset: AssetShort) {
    const new_title = (
      (await this.appManager.get(DialogManager).show(PromptDialog, {
        header: this.appManager.$t('sourcePage.elements.rename', {
          element: convertTranslatedTitle(asset.title ?? '', (...args) =>
            this.appManager.$t(...args),
          ),
        }),
        message: this.appManager.$t('sourcePage.elements.inputElementName'),
        yesCaption: this.appManager.$t('common.dialogs.rename'),
        value: asset?.title ?? '',
      })) ?? ''
    ).trim();
    if (new_title) {
      await this.appManager.get(UiManager).doTask(async () => {
        await this.appManager.get(CreatorAssetManager).changeAssets({
          where: {
            id: asset.id,
          },
          set: {
            title: new_title,
          },
        });
      });
    }
  }

  async deleteAssetMenu(asset: AssetShort) {
    const answer = await this.appManager
      .get(DialogManager)
      .show(ConfirmDialog, {
        header: this.appManager.$t('sourcePage.elements.delete') + '?',
        message: this.appManager.$t(
          'sourcePage.elements.deleteElementConfirm',
          {
            element: convertTranslatedTitle(asset.title ?? '', (...args) =>
              this.appManager.$t(...args),
            ),
          },
        ),
        yesCaption: this.appManager.$t('common.dialogs.delete'),
        danger: true,
      });
    if (answer) {
      await this.appManager.get(UiManager).doTask(async () => {
        this.deleteAsset({
          where: {
            id: [asset.id],
          },
        });
        this.deleteItemInState(`asset:${asset.id}`);
      });
      return true;
    }
  }

  private _multiSelectionContext(
    clicked: ProjectTreeSelectedItem,
  ): ProjectTreeSelectedItem[] | null {
    const selection = this.selection;
    if (selection.length <= 1) return null;
    const in_selection = selection.some(
      (s) => s.type === clicked.type && s.id === clicked.id,
    );
    if (!in_selection) return null;
    return this._collectTopLevelDeletable(selection);
  }

  private _collectTopLevelDeletable(
    selection: ProjectTreeSelectedItem[],
  ): ProjectTreeSelectedItem[] {
    const asset_manager = this.appManager.get(CreatorAssetManager);

    const deletable_workspaces = new Set<string>();
    for (const item of selection) {
      if (item.type !== 'workspace') continue;
      const workspace = asset_manager.getWorkspaceByIdViaCacheSync(item.id);
      if (
        workspace &&
        workspace.parentId &&
        asset_manager.canDeleteWorkspace(workspace)
      ) {
        deletable_workspaces.add(workspace.id);
      }
    }

    const has_deletable_ancestor = (
      workspace_id: string | null | undefined,
    ): boolean => {
      const visited = new Set<string>();
      let current_id = workspace_id ?? null;
      while (current_id && !visited.has(current_id)) {
        visited.add(current_id);
        if (deletable_workspaces.has(current_id)) return true;
        const workspace =
          asset_manager.getWorkspaceByIdViaCacheSync(current_id);
        current_id = workspace?.parentId ?? null;
      }
      return false;
    };

    const res: ProjectTreeSelectedItem[] = [];
    for (const item of selection) {
      if (item.type === 'asset') {
        const asset = asset_manager.getAssetShortViaCacheSync(item.id);
        if (!asset || !asset_manager.canDeleteAsset(asset)) continue;
        if (has_deletable_ancestor(asset.workspaceId)) continue;
        res.push(item);
      } else if (item.type === 'workspace') {
        if (!deletable_workspaces.has(item.id)) continue;
        const workspace = asset_manager.getWorkspaceByIdViaCacheSync(item.id);
        if (!workspace) continue;
        if (has_deletable_ancestor(workspace.parentId)) continue;
        res.push(item);
      }
    }
    return res;
  }

  async deleteSelectionMenu(items: ProjectTreeSelectedItem[]) {
    const asset_ids = items.filter((i) => i.type === 'asset').map((i) => i.id);
    const workspace_ids = items
      .filter((i) => i.type === 'workspace')
      .map((i) => i.id);
    const count = asset_ids.length + workspace_ids.length;
    if (count === 0) return;
    const suffix = count > 1 ? ` (${count})` : '';
    const answer = await this.appManager
      .get(DialogManager)
      .show(ConfirmDialog, {
        header: this.appManager.$t('common.dialogs.delete') + suffix + '?',
        message: this.appManager.$t('sourcePage.deleteSelectedItemsConfirm', {
          count,
        }),
        yesCaption: this.appManager.$t('common.dialogs.delete'),
        danger: true,
      });
    if (answer) {
      await this.appManager.get(UiManager).doTask(async () => {
        if (asset_ids.length > 0) {
          await this.deleteAsset({
            where: {
              id: asset_ids,
            },
          });
          for (const id of asset_ids) {
            this.deleteItemInState(`asset:${id}`);
          }
        }
        for (const id of workspace_ids) {
          await this.deleteWorkspace(id);
        }
      });
      this.setMultiSelection([]);
      return true;
    }
    return false;
  }

  //-------------------------workspaces actions---------------------------------

  async createFolder(options?: {
    title?: string;
    parentId?: string | null;
    type?: 'folder' | 'collection';
    props?: AssetProps;
    fixedCollection?: boolean;
  }): Promise<void> {
    const parentId =
      options?.parentId ??
      this.appManager.get(ProjectManager).getWorkspaceIdByName('gdd');
    const res = await this.appManager
      .get(DialogManager)
      .show(CreateWorkspaceDialog, {
        ...(options ?? {}),
        parentId,
        allowedTypes: this.type === 'discussions' ? ['folder'] : undefined,
      });
    if (res && res.type === WORKSPACE_TYPE_COLLECTION) {
      openProjectLink(this.appManager, this.getProjectInfo(), {
        name: 'project-workspace-by-id',
        params: {
          workspaceId: res.entity.id,
        },
      });
    }
  }

  async editWorkspace(workspace_id: string, params: ChangeWorkspaceRequest) {
    await this.appManager
      .get(CreatorAssetManager)
      .changeWorkspace(workspace_id, params);
  }

  async deleteWorkspace(workspace_id: string) {
    await this.appManager
      .get(CreatorAssetManager)
      .deleteWorkspace(workspace_id);
    this.deleteItemInState(`workspace:${workspace_id}`);
  }
  async deleteWorkspaceMenu(workspace: Workspace) {
    const answer = await this.appManager
      .get(DialogManager)
      .show(ConfirmDialog, {
        header: this.appManager.$t('sourcePage.folders.delete') + '?',
        message: this.appManager.$t(
          'sourcePage.folders.deleteWorkspaceConfirm',
          {
            workspace: convertTranslatedTitle(
              workspace.title ?? '',
              (...args) => this.appManager.$t(...args),
            ),
          },
        ),
        yesCaption: this.appManager.$t('common.dialogs.delete'),
        danger: true,
      });
    if (answer) {
      await this.appManager.get(UiManager).doTask(async () => {
        this.deleteWorkspace(workspace.id);
      });
      return true;
    }
    return false;
  }
  async setServiceName(workspace: Workspace) {
    const new_name = await this.appManager
      .get(DialogManager)
      .show(PromptDialog, {
        header: this.appManager.$t('sourcePage.folders.edit', {
          workspace: convertTranslatedTitle(workspace.title ?? '', (...args) =>
            this.appManager.$t(...args),
          ),
        }),
        message: this.appManager.$t('assetEditor.blockMenu.inputServiceName'),
        yesCaption: this.appManager.$t('common.dialogs.rename'),
        value: workspace.name ?? '',
      });
    if (new_name !== undefined) {
      await this.appManager.get(UiManager).doTask(async () => {
        await this.appManager
          .get(CreatorAssetManager)
          .changeWorkspace(workspace.id, {
            name: new_name ? new_name : null,
          });
      });
    }
  }
  async renameWorkspace(workspace: Workspace) {
    const new_title = await this.appManager
      .get(DialogManager)
      .show(PromptDialog, {
        header: this.appManager.$t('sourcePage.folders.edit', {
          workspace: convertTranslatedTitle(workspace.title ?? '', (...args) =>
            this.appManager.$t(...args),
          ),
        }),
        message: this.appManager.$t('sourcePage.folders.inputFolderName'),
        yesCaption: this.appManager.$t('common.dialogs.rename'),
        value: workspace.title ?? '',
      });
    if (new_title) {
      await this.appManager.get(UiManager).doTask(async () => {
        await this.appManager
          .get(CreatorAssetManager)
          .changeWorkspace(workspace.id, {
            title: new_title,
          });
      });
    }
  }

  async changeWorkspaceIcon(workspace: Workspace) {
    const new_icon = await this.appManager
      .get(DialogManager)
      .show(SelectAssetIconDialog, {
        value: getWorkspaceIconName(workspace.props),
      });
    if (new_icon === undefined) return;
    await this.appManager.get(UiManager).doTask(async () => {
      await this.appManager
        .get(CreatorAssetManager)
        .changeWorkspaceAppearance(workspace.id, { icon: new_icon });
    });
  }
  async changeWorkspaceColor(workspace: Workspace) {
    const new_color = await this.appManager
      .get(DialogManager)
      .show(SelectAssetColorDialog, {
        value: getWorkspaceColorName(workspace.props),
      });
    if (new_color === undefined) return;
    await this.appManager.get(UiManager).doTask(async () => {
      await this.appManager
        .get(CreatorAssetManager)
        .changeWorkspaceAppearance(workspace.id, { color: new_color });
    });
  }

  async changeCollectionType(workspace: Workspace) {
    let current_type: AssetForSelection | null = null;
    if ((workspace.props.asset as any)?.AssetId) {
      const collection_type = await this.appManager
        .get(CreatorAssetManager)
        .getAssetShortViaCache((workspace.props.asset as any)?.AssetId);
      if (collection_type) {
        current_type = {
          id: collection_type.id,
          title: collection_type.title,
          name: collection_type.name,
          icon: collection_type.icon,
        };
      }
    }
    await this.appManager.get(DialogManager).show(ChangeCollectionTypeDialog, {
      workspaceId: workspace.id,
      collectionType: current_type,
    });
  }

  async expandWorkspaceIds(ids: string[]) {
    if (ids.length === 0) {
      return;
    }

    if (!this.isLoaded) {
      await this.load();
    }

    const workspaces = await Promise.all(
      ids.map((id) =>
        this.appManager.get(CreatorAssetManager).getWorkspaceByIdViaCache(id),
      ),
    );
    const loading_items: TreePresenterItem<ProjectTreeItemPayload>[] = [];
    for (const workspace of workspaces) {
      if (!workspace) continue;
      if (workspace.id === this.loadedRootWorkspaceId) continue;
      const workspace_item = this.makeItemForWorkspace(workspace);
      loading_items.push(workspace_item);
      this.setExpanded(workspace_item.id, true);
    }

    await Promise.all(
      loading_items.map((item) => {
        return this.requestChildren(item, false);
      }),
    );
  }

  isLoaded() {
    const node = this.getState(TREE_PRESENTER_ROOT_STATE_ID);
    return node ? node.loaded : false;
  }

  async load() {
    this.setOptions(this._getTreePresenterOptions());
    await this.requestChildren(null, false);
  }
}
