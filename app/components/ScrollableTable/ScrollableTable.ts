export type ScrollableTableColumn = {
  name: string;
  width?: number | undefined;
  pin?: 'left' | 'right' | undefined;
};

export type ScrollableTableRow = {
  id: string;
  height?: number | undefined;
};
