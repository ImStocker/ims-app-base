import type { IAppManager } from '../managers/IAppManager';
import type { AssetFullInstanceR } from './AssetFullInstance';
import type { AssetChangeContent, AssetLink } from './AssetsType';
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
  baselineTitle?: string | null;
  targets: RefactorTarget[];
};

export type RefactorTarget = {
  child: AssetFullInstanceR;
  block: AssetBlockEntity;
  ref: string;
};

export type RefactorApplyInfo = RefactorChangeInfo & {
  sendToTargets: (
    changes?: AssetChangeContent[],
  ) => Promise<{ changeIds: string[] }>;
};

export type RefactorConflictDetection = {
  conflicts: Array<AssetFullInstanceR | AssetLink>;
  payload?: Record<string, any>;
};

export type RefactorCheckConflictsResult =
  | RefactorHandlerConflictResult
  | RefactorConflictDetection;

export type RefactorContextScope = 'children' | 'project';

export type RefactorHandler = {
  contextScope?: RefactorContextScope;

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

export function isEffectivelyOwn(block: AssetBlockEntity): boolean {
  if (!block.own) return false;
  const hasInherited =
    !!block.inherited && Object.keys(block.inherited).length > 0;
  const hasOwnProps = !!block.props && Object.keys(block.props).length > 0;
  if (hasInherited && !hasOwnProps) return false;
  return true;
}
