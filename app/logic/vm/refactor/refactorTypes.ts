import type { AssetPropValue } from '../../types/Props';

export type RefactorKeyChange = {
  kind: 'key';
  blockRef: string;
  blockType: string;
  from: string;
  to: string | null;
};

export type RefactorBlockChange = {
  kind: 'block';
  blockRef: string;
  blockType: string;
  from: string;
  newName: string | null;
  delete: boolean;
  /** Менялось ли служебное имя блока (для title-only изменений — false). */
  nameChanged: boolean;
  /** Новый тайтл блока (null = снят); равен `oldTitle`, если не менялся. */
  title: string | null;
  /** Тайтл блока до изменения — опорная точка для пропагации. */
  oldTitle: string | null;
};

export type RefactorPrimaryChange = {
  kind: 'primary';
  blockRef: string;
  blockType: string;
  value: AssetPropValue;
};

export type RefactorEnumChange = {
  kind: 'enum';
  oldName: string;
  newName: string;
  oldTitle: string | null;
  newTitle: string | null;
};

export type RefactorChange =
  | RefactorKeyChange
  | RefactorBlockChange
  | RefactorPrimaryChange
  | RefactorEnumChange;

export type RefactorInheritanceChange = Exclude<
  RefactorChange,
  RefactorEnumChange
>;
