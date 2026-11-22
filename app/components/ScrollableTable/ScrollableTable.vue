<template>
  <div
    ref="table"
    class="ScrollableTable"
    :class="{
      'type-has-footer': hasFooter,
    }"
    :style="{
      '--ScrollableTable-columnShift':
        interactWidthResizer && interactWidthResizer.captured
          ? `${interactWidthResizer.shiftX}px`
          : '0px',
      '--ScrollableTable-rowShift':
        interactRowResizer && interactRowResizer.captured
          ? `${interactRowResizer.shiftY}px`
          : '0px',
      '--ScrollableTable-headerReservedSpace': `${tableRealHeaderReservedSpace}px`,
    }"
    @mousemove.passive="onMouseMove"
    @mouseleave="onMouseLeave"
    @mousedown="onMouseDown"
  >
    <div
      v-if="tableRealHeaderReservedSpace > 0"
      class="ScrollableTable-headerReservedSpace"
    ></div>
    <div
      ref="header"
      class="ScrollableTable-header ref-header"
      :style="tableHeaderStyle.value"
      @scroll.passive="onScroll"
      @wheel="onContentMouseWheel"
      @touchmove="onTouchmove"
    >
      <div
        v-for="(col, col_index) of columnsInfo"
        :key="col.column.name"
        class="ScrollableTable-cell"
        data-part="header"
        :data-name="col.column.name"
        :data-col="col_index"
        :data-last-col="col_index === columns.length - 1"
        :data-pin="col.column.pin"
        :style="getHeaderCellStyle(col_index)"
      >
        <slot
          :name="'header-' + col.column.name"
          :column="col"
          :column-index="col_index"
        >
          {{ col.column.name }}
        </slot>
        <div
          v-if="allowResizeColumns && col_index < columns.length - 1"
          class="ScrollableTable-columnResizer"
          :class="{
            'state-interact':
              interactWidthResizer &&
              interactWidthResizer.name === col.column.name,
          }"
          @dblclick.stop="onResizerDblClick(col.column.name)"
        ></div>
      </div>
    </div>
    <div
      ref="body"
      class="ScrollableTable-body ref-body"
      :style="tableBodyStyle"
      @scroll.passive="onScroll"
      @wheel="onContentMouseWheel"
      @touchmove="onTouchmove"
    >
      <template v-for="(row, row_index) of rows" :key="getRowId(row)">
        <div
          v-for="(col, col_index) of columnsInfo"
          :key="col.column.name"
          :data-id="getRowId(row)"
          class="ScrollableTable-cell"
          :style="getBodyCellStyle(row_index, col_index)"
          :class="getResBodyCellClass(row, row_index, col_index)"
          :data-col="col_index"
          :data-row="row_index"
          :data-last-col="col_index === columns.length - 1"
          :data-last-row="row_index === rows.length - 1"
          data-part="body"
          :data-name="col.column.name"
          :data-pin="col.column.pin"
        >
          <slot
            :name="'body-' + col.column.name"
            :column="col"
            :column-index="col_index"
            :row="row"
            :row-index="row_index"
          >
            {{ getRowValue(row, col.column, col_index) }}
          </slot>
          <div
            v-if="allowResizeColumns && col_index < columns.length - 1"
            class="ScrollableTable-columnResizer"
            :class="{
              'state-interact':
                interactWidthResizer &&
                interactWidthResizer.name === col.column.name,
            }"
          ></div>
          <div
            v-if="allowResizeRows"
            class="ScrollableTable-rowResizer"
            :class="{
              'state-interact':
                interactRowResizer && interactRowResizer.id === getRowId(row),
            }"
            @dblclick.stop="onRowResizerDblClick(getRowId(row))"
          ></div>
        </div>
      </template>
    </div>
    <div
      ref="footer"
      class="ScrollableTable-footer ref-footer large-scrollbars"
      :style="tableFooterStyle.value"
      @scroll.passive="onScroll"
      @wheel="onContentMouseWheel"
      @touchmove="onTouchmove"
    >
      <div
        v-for="(col, col_index) of columnsInfo"
        :key="col.column.name"
        class="ScrollableTable-cell"
        :data-col="col_index"
        data-part="footer"
        :data-name="col.column.name"
        :data-last-col="col_index === columns.length - 1"
        :style="getFooterCellStyle(col_index)"
        :data-pin="col.column.pin"
      >
        <slot
          :name="'footer-' + col.column.name"
          :column="col"
          :column-index="col_index"
        ></slot>
      </div>
    </div>
    <div
      v-if="hasHorizontalOverflow"
      ref="hScrollbar"
      class="ScrollableTable-hScrollbar large-scrollbars"
      @scroll.passive="onScroll"
    >
      <div
        class="ScrollableTable-hScrollbar-content"
        :style="{ width: `${hScrollbarContentWidth}px` }"
      ></div>
    </div>
  </div>
</template>

<script lang="ts" setup>
import {
  computed,
  onMounted,
  onUnmounted,
  onUpdated,
  ref,
  useTemplateRef,
  type PropType,
} from 'vue';
import type {
  ScrollableTableColumn,
  ScrollableTableRow,
} from './ScrollableTable';
import type { AssetPropValue } from '../../logic/types/Props';
import { useSlots } from 'vue';
import {
  trackElementBounds,
  type TrackElementBoundsHandler,
} from '../../logic/utils/trackElementBounds';

const MIN_COLUMN_WIDTH = 20;
const DEFAULT_COLUMN_WIDTH = 100;
const MIN_ROW_HEIGHT = 30;

export type ScrollableTableColumnInfo = {
  column: ScrollableTableColumn;
  offsetLeft: number;
  offsetRight: number;
  width: number;
};

const $slots = useSlots();

const $emit = defineEmits<{
  resizeColumn: [{ name: string; width: number }];
  resetColumnWidth: [{ name: string }];
  resizeRow: [{ id: string; height: number }];
  resetRowHeight: [{ id: string }];
}>();

const props = defineProps({
  columns: { type: Array<ScrollableTableColumn>, required: true },
  rows: { type: Array<any>, required: true },
  rowIdKey: {
    type: [String, Function] as PropType<string | ((row: any) => string)>,
    default: 'id',
  },
  getRowValue: {
    type: Function as PropType<
      (row: any, col: ScrollableTableColumn, colIndex: number) => AssetPropValue
    >,
    default: () => (row: any, col: ScrollableTableColumn) => row[col.name],
  },
  getBodyCellClass: {
    type: [Function, null] as PropType<
      (
        row: any,
        row_index: number,
        col_index: number,
      ) => string | string[] | Record<string, boolean> | null
    >,
    default: null,
  },
  workspaceId: { type: String, default: null },
  allowResizeColumns: { type: Boolean, default: false },
  allowResizeRows: { type: Boolean, default: false },
});

let _scrollLeft = 0;
let touchScroll = null as null | { clientX: number; time: number };
const highlightedId = ref<null | string>(null);
const interactWidthResizer = ref<null | {
  name: string;
  captured: boolean;
  shiftX: number;
}>(null);
const interactRowResizer = ref<null | {
  id: string;
  captured: boolean;
  shiftY: number;
}>(null);

const tableBodyStyle = computed(() => {
  const grid_parts: string[] = [];
  if (fillerColumnIndex.value > 0) {
    grid_parts.push(`repeat(${fillerColumnIndex.value}, auto)`);
  }
  grid_parts.push('1fr');
  if (props.columns.length - 1 - fillerColumnIndex.value > 0) {
    grid_parts.push(
      `repeat(${props.columns.length - 1 - fillerColumnIndex.value}, auto)`,
    );
  }
  return {
    gridTemplateColumns: grid_parts.join(' '),
  };
});

const tableHeaderStyle = computed(() => {
  return tableBodyStyle;
});

const tableFooterStyle = computed(() => {
  return tableBodyStyle;
});

const hasFooter = computed(() => {
  return props.columns.some((col) => $slots['footer-' + col.name]);
});

const columnsInfo = computed<ScrollableTableColumnInfo[]>(() => {
  const res: ScrollableTableColumnInfo[] = [];
  let offset = 0;
  for (const column of props.columns) {
    const width =
      column.width === undefined
        ? DEFAULT_COLUMN_WIDTH
        : Math.max(column.width, MIN_COLUMN_WIDTH);
    res.push({
      column,
      offsetLeft: offset,
      offsetRight: 0,
      width,
    });
    offset += width;
  }
  offset = 0;
  for (let col_ind = res.length - 1; col_ind >= 0; col_ind--) {
    res[col_ind].offsetRight = offset;
    offset += res[col_ind].width;
  }
  return res;
});

const fillerColumnIndex = computed(() => {
  let ind = props.columns.length - 1;
  while (ind > 0 && props.columns[ind].pin === 'right') {
    ind--;
  }
  return ind;
});

const headerRef = useTemplateRef('header');
const bodyRef = useTemplateRef<HTMLElement>('body');
const footerRef = useTemplateRef('footer');
const tableRef = useTemplateRef('table');
const hScrollbarRef = useTemplateRef<HTMLElement>('hScrollbar');

const hasHorizontalOverflow = ref(false);
const hScrollbarContentWidth = ref(0);

function getHeaderCellStyle(colIndex: number) {
  const res: Record<string, string> = {};

  const col = columnsInfo.value[colIndex];
  if (!col) return res;

  if (colIndex !== fillerColumnIndex.value) {
    res.width = `${col.width}px`;
  } else {
    res.minWidth = `${col.width}px`;
  }

  if (col.column.pin) {
    res['position'] = 'sticky';
    res['zIndex'] = '20';
    if (col.column.pin === 'left') {
      res['left'] = `${col.offsetLeft}px`;
    } else {
      res['right'] = `${col.offsetRight}px`;
    }
  }
  return res;
}
function getFooterCellStyle(colIndex: number) {
  return getHeaderCellStyle(colIndex);
}
function getBodyCellStyle(rowIndex: number, colIndex: number) {
  const res = getHeaderCellStyle(colIndex);

  const row = props.rows[rowIndex];
  const height = row ? row.height : null;
  if (typeof height === 'number' && isFinite(height)) {
    const fixed = Math.max(height, MIN_ROW_HEIGHT);
    res.height = `${fixed}px`;
    res.minHeight = `${fixed}px`;
  }

  return res;
}
function getRowId(row: any) {
  return typeof props.rowIdKey === 'function'
    ? props.rowIdKey(row)
    : row[props.rowIdKey];
}
function getResBodyCellClass(row: any, row_index: number, col_index: number) {
  const cell_cl = props.getBodyCellClass
    ? props.getBodyCellClass(row, row_index, col_index)
    : null;
  const res: { [cl: string]: boolean } = {
    'state-row-hightlight': highlightedId.value === row.id,
  };
  if (cell_cl) {
    if (Array.isArray(cell_cl)) {
      for (const rc of cell_cl) {
        res[rc] = true;
      }
    } else if (typeof cell_cl === 'object') {
      Object.assign(res, cell_cl);
    } else res[cell_cl] = true;
  }
  return res;
}
function updateScroll() {
  const contents = [
    headerRef.value,
    bodyRef.value,
    footerRef.value,
    hScrollbarRef.value,
  ] as (HTMLElement | null)[];
  for (const content of contents) {
    if (!content) continue;
    if (Math.abs(content.scrollLeft - _scrollLeft) >= 0.001) {
      content.scrollLeft = _scrollLeft;
    }
  }
}
function setScrollX(val: number) {
  _scrollLeft = val;
  if (tableRef.value) {
    tableRef.value.style.setProperty(
      '--ScrollableTable-scrollLeft',
      `${_scrollLeft}px`,
    );
  }
  updateScroll();
}

function measureHorizontalOverflow() {
  const body = bodyRef.value;
  if (!body) return;

  const content_width = body.scrollWidth;
  const visible_width = body.clientWidth;
  const overflow = content_width > visible_width + 1;
  const next_content_width = Math.max(content_width, visible_width);

  if (hasHorizontalOverflow.value !== overflow) {
    hasHorizontalOverflow.value = overflow;
  }
  if (hScrollbarContentWidth.value !== next_content_width) {
    hScrollbarContentWidth.value = next_content_width;
  }

  if (!overflow) {
    if (Math.abs(_scrollLeft) >= 0.001) {
      setScrollX(0);
    }
    return;
  }

  const bar = hScrollbarRef.value;
  if (bar && Math.abs(bar.scrollLeft - _scrollLeft) >= 0.001) {
    updateScroll();
  }
}

function onTouchmove(e: TouchEvent) {
  if (!e.currentTarget) return;
  if (!tableRef.value) return;
  if (e.changedTouches.length === 0) return;

  const touch = e.changedTouches[0];
  const now = Date.now();

  if (touchScroll && now - touchScroll.time < 200) {
    const dx = touchScroll.clientX - touch.clientX;

    e.preventDefault();
    const new_scroll_x = (e.currentTarget as HTMLElement).scrollLeft + dx;
    setScrollX(new_scroll_x);
  }

  touchScroll = {
    time: now,
    clientX: touch.clientX,
  };
}

function onContentMouseWheel(e: WheelEvent) {
  if (!e.currentTarget) return;
  if (!tableRef.value) return;

  let scroll_delta = e.deltaX;
  if (e.shiftKey) scroll_delta = e.deltaY;
  if (scroll_delta === 0) return;

  e.preventDefault();
  const new_scroll_x =
    (e.currentTarget as HTMLElement).scrollLeft + scroll_delta;
  setScrollX(new_scroll_x);
}
function onScroll(e: Event) {
  if (!e.currentTarget) return;
  if (!tableRef.value) return;

  const new_scroll_x = (e.currentTarget as HTMLElement).scrollLeft;
  setScrollX(new_scroll_x);
}
function onMouseMove(e: MouseEvent) {
  if (!e.target) return;
  if (!tableRef.value) return;

  const column_resizer = (e.target as HTMLElement).closest<HTMLElement>(
    '.ScrollableTable-columnResizer',
  );
  const row_resizer = (e.target as HTMLElement).closest<HTMLElement>(
    '.ScrollableTable-rowResizer',
  );
  const cell = (e.target as HTMLElement).closest<HTMLElement>(
    '.ScrollableTable-cell',
  );

  if (cell && cell.dataset.id) {
    highlightedId.value = cell.dataset.id;
  }

  if (
    (interactWidthResizer.value && interactWidthResizer.value.captured) ||
    (interactRowResizer.value && interactRowResizer.value.captured)
  ) {
    // Do nothing
  } else {
    if (column_resizer && cell && cell.dataset.part === 'header') {
      interactWidthResizer.value = {
        name: cell.dataset.name ?? '',
        captured: false,
        shiftX: 0,
      };
      interactRowResizer.value = null;
    } else if (row_resizer && cell && cell.dataset.part === 'body') {
      interactRowResizer.value = {
        id: cell.dataset.id ?? '',
        captured: false,
        shiftY: 0,
      };
      interactWidthResizer.value = null;
    } else {
      interactWidthResizer.value = null;
      interactRowResizer.value = null;
    }
  }
}
function onMouseLeave(_e: MouseEvent) {
  highlightedId.value = null;
  interactWidthResizer.value = null;
  interactRowResizer.value = null;
}
function onMouseDown(e: MouseEvent) {
  if (interactWidthResizer.value) {
    columnResizerCapture(true, e.screenX);
  } else if (interactRowResizer.value) {
    // Measure at drag start: the rendered height is the only source that is
    // correct for both fixed and auto-height rows (see rowResizerCapture).
    const cell = (e.target as HTMLElement).closest<HTMLElement>(
      '.ScrollableTable-cell',
    );
    rowResizerCapture(
      true,
      e.screenY,
      cell ? cell.getBoundingClientRect().height : undefined,
    );
  }
}

function onResizerDblClick(name: string) {
  columnResizerCapture(false);
  $emit('resetColumnWidth', { name });
}

function onRowResizerDblClick(id: string) {
  rowResizerCapture(false);
  $emit('resetRowHeight', { id });
}

let _columnResizerCaptureMove = null as null | ((e: MouseEvent) => void);
let _columnResizeCaptureMouseUp = null as null | ((e: MouseEvent) => void);
let _columnResizerCaptureRelease = null as null | (() => void);

function columnResizerCapture(val: boolean, startX?: number) {
  if (_columnResizerCaptureRelease) {
    _columnResizerCaptureRelease();
  }

  if (!val) return;

  const get_rel_coord = (screen_x: number) => {
    if (!tableRef.value) return 0;
    const bounds = tableRef.value.getBoundingClientRect();
    return screen_x - bounds.x - _scrollLeft;
  };

  const start_x_rel = get_rel_coord(startX ?? 0);

  const resizer = interactWidthResizer.value;
  if (!resizer) return;
  if (resizer.captured) return;

  resizer.captured = true;

  _columnResizerCaptureMove = (e: MouseEvent) => {
    const new_x_rel = get_rel_coord(e.screenX);
    const new_shift = new_x_rel - start_x_rel;
    const col = props.columns.find((c) => c.name === resizer.name);
    if (!col) return;
    resizer.shiftX = Math.max(new_shift, MIN_COLUMN_WIDTH - (col.width ?? 0));
  };
  _columnResizeCaptureMouseUp = (_e: MouseEvent) => {
    const col = props.columns.find((c) => c.name === resizer.name);
    if (col && resizer.shiftX !== 0) {
      const new_width = Math.max(
        MIN_COLUMN_WIDTH,
        (col.width ?? 0) + resizer.shiftX,
      );
      $emit('resizeColumn', {
        name: resizer.name,
        width: new_width,
      });
    }

    if (_columnResizerCaptureRelease) {
      _columnResizerCaptureRelease();
    }
  };

  _columnResizerCaptureRelease = () => {
    document.body.classList.remove('ScrollableTable-columnResizerCaptured');
    if (_columnResizeCaptureMouseUp) {
      document.body.removeEventListener('mouseup', _columnResizeCaptureMouseUp);
    }
    if (_columnResizerCaptureMove) {
      document.body.removeEventListener('mousemove', _columnResizerCaptureMove);
    }
    _columnResizerCaptureMove = null;
    _columnResizeCaptureMouseUp = null;
    _columnResizerCaptureRelease = null;
    interactWidthResizer.value = null;
  };

  document.body.classList.add('ScrollableTable-columnResizerCaptured');
  document.body.addEventListener('mouseup', _columnResizeCaptureMouseUp);
  document.body.addEventListener('mousemove', _columnResizerCaptureMove);
}

let _rowResizerCaptureMove = null as null | ((e: MouseEvent) => void);
let _rowResizerCaptureMouseUp = null as null | ((e: MouseEvent) => void);
let _rowResizerCaptureRelease = null as null | (() => void);

function rowResizerCapture(
  val: boolean,
  startY?: number,
  startHeight?: number,
) {
  if (_rowResizerCaptureRelease) {
    _rowResizerCaptureRelease();
  }

  if (!val) return;

  const get_rel_coord = (screen_y: number) => {
    if (!tableRef.value) return 0;
    const bounds = tableRef.value.getBoundingClientRect();
    return screen_y - bounds.y;
  };

  const start_y_rel = get_rel_coord(startY ?? 0);

  const resizer = interactRowResizer.value;
  if (!resizer) return;
  if (resizer.captured) return;

  resizer.captured = true;

  // Baseline comes from the DOM, not from `row.height`: that prop may be null
  // (auto height — the default for a new row) and it also excludes the
  // MIN_ROW_HEIGHT clamp applied by the body cell style, so props alone cannot
  // describe what the user is actually looking at. Fall back to the prop only
  // when the cell could not be measured.
  const start_height = Math.max(
    MIN_ROW_HEIGHT,
    startHeight ??
      props.rows.find((c) => getRowId(c) === resizer.id)?.height ??
      MIN_ROW_HEIGHT,
  );

  _rowResizerCaptureMove = (e: MouseEvent) => {
    const new_y_rel = get_rel_coord(e.screenY);
    const new_shift = new_y_rel - start_y_rel;
    resizer.shiftY = Math.max(new_shift, MIN_ROW_HEIGHT - start_height);
  };
  _rowResizerCaptureMouseUp = (_e: MouseEvent) => {
    if (resizer.shiftY !== 0) {
      const new_height = Math.max(
        MIN_ROW_HEIGHT,
        start_height + resizer.shiftY,
      );
      $emit('resizeRow', {
        id: resizer.id,
        height: new_height,
      });
    }

    if (_rowResizerCaptureRelease) {
      _rowResizerCaptureRelease();
    }
  };

  _rowResizerCaptureRelease = () => {
    document.body.classList.remove('ScrollableTable-rowResizerCaptured');
    if (_rowResizerCaptureMouseUp) {
      document.body.removeEventListener('mouseup', _rowResizerCaptureMouseUp);
    }
    if (_rowResizerCaptureMove) {
      document.body.removeEventListener('mousemove', _rowResizerCaptureMove);
    }
    _rowResizerCaptureMove = null;
    _rowResizerCaptureMouseUp = null;
    _rowResizerCaptureRelease = null;
    interactRowResizer.value = null;
  };

  document.body.classList.add('ScrollableTable-rowResizerCaptured');
  document.body.addEventListener('mouseup', _rowResizerCaptureMouseUp);
  document.body.addEventListener('mousemove', _rowResizerCaptureMove);
}

let elementsBoundsTracker: TrackElementBoundsHandler | null = null;
const tableRealHeaderReservedSpace = ref(0);
onMounted(() => {
  if (footerRef.value) {
    setScrollX(footerRef.value.scrollLeft);
  }
  measureHorizontalOverflow();
  if (tableRef.value) {
    elementsBoundsTracker = trackElementBounds(tableRef.value, (bbox) => {
      measureHorizontalOverflow();
      if (!tableRef.value) {
        tableRealHeaderReservedSpace.value = 0;
        return;
      }
      let headerSpace = parseInt(
        window
          .getComputedStyle(tableRef.value)
          .getPropertyValue('--header-reserved-space'),
      );
      if (isNaN(headerSpace)) headerSpace = 0;
      tableRealHeaderReservedSpace.value = Math.max(
        Math.min(headerSpace - bbox.y, Math.min(headerSpace, bbox.bottom)),
        0,
      );
    });
  }
});

onUpdated(() => {
  measureHorizontalOverflow();
});

onUnmounted(() => {
  columnResizerCapture(false);
  rowResizerCapture(false);
  if (elementsBoundsTracker) {
    elementsBoundsTracker.cancel();
    elementsBoundsTracker = null;
  }
});
</script>

<style lang="scss" rel="stylesheet/scss" scoped>
.ScrollableTable {
  --table-border: var(--local-border-color);
  --table-border-width: 1px;
  --table-bg: var(--local-bg-color);
  --table-real-header-reserved-space: 0px;
  --table-border-radius: 4px;
  --table-resizer-hit-size: 10px;
  display: flex;
  flex-direction: column;
  overflow: clip;
  border: var(--table-border-width) solid var(--table-border);
  border-radius: var(--table-border-radius);
}

.ScrollableTable-header,
.ScrollableTable-body,
.ScrollableTable-footer {
  display: grid;
  overflow: hidden;
}

.ScrollableTable-footer {
  overflow-x: auto;
}

.ScrollableTable-hScrollbar {
  flex-shrink: 0;
  overflow-x: auto;
  overflow-y: hidden;
  background: var(--table-bg);
}

.ScrollableTable-hScrollbar-content {
  height: 1px;
}

.ScrollableTable-header-center,
.ScrollableTable-row-center {
  display: flex;
  overflow: hidden;
}
.ScrollableTable-footer-center {
  display: flex;
  overflow: hidden;
  overflow-x: auto;
}
.ScrollableTable-cell {
  position: relative;
  background: var(--table-bg);
  word-break: break-word;
  flex-shrink: 0;
  &:last-child {
    flex-grow: 1;
  }

  // Match on value, not presence: Vue renders `:data-last-col="false"` as "false", so every cell carries the attribute.
  &:not([data-last-col='true']) {
    border-right: var(--table-border-width) solid var(--table-border);
  }

  &[data-part='body']:not([data-last-row='true']) {
    border-bottom: var(--table-border-width) solid var(--table-border);
  }

  &[data-part='header'] {
    border-bottom: var(--table-border-width) solid var(--table-border);
  }

  &[data-pin='right'] {
    box-shadow: inset 1px 0 0 var(--table-border);
  }
}

// The footer element renders even with no footer slots, collapsing to zero height, so its border is gated on a real footer existing.
.ScrollableTable.type-has-footer .ScrollableTable-cell[data-part='footer'] {
  border-top: var(--table-border-width) solid var(--table-border);
}

.ScrollableTable-header {
  z-index: 60;
  position: sticky;
  top: var(--header-reserved-space, 0px);
}

.ScrollableTable-footer {
  z-index: 50;
  position: sticky;
  bottom: 0px;
}

.ScrollableTable-columnResizer {
  position: absolute;
  top: -1px;
  bottom: -1px;
  z-index: 80;
  width: 4px;
  right: -2px;
  background: #eee;
  transition: opacity 0.3s;
  opacity: 0;
  pointer-events: none;

  &:before {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: 50%;
    width: var(--table-resizer-hit-size);
    transform: translateX(-50%);
  }

  &.state-interact {
    opacity: 1;
    transform: translateX(var(--ScrollableTable-columnShift));
  }
}

.ScrollableTable-rowResizer {
  position: absolute;
  left: -1px;
  right: -1px;
  z-index: 80;
  height: 4px;
  bottom: -2px;
  background: #eee;
  transition: opacity 0.3s;
  opacity: 0;
  pointer-events: none;

  &:before {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: 50%;
    height: var(--table-resizer-hit-size);
    transform: translateY(-50%);
  }

  &.state-interact {
    opacity: 1;
    transform: translateY(var(--ScrollableTable-rowShift));
  }
}

.ScrollableTable-cell[data-part='header'] .ScrollableTable-columnResizer {
  cursor: w-resize;
  pointer-events: all;
}

.ScrollableTable-cell[data-part='body'] .ScrollableTable-rowResizer {
  cursor: n-resize;
  pointer-events: all;
}

.ScrollableTable-cell[data-last-row='true'] .ScrollableTable-rowResizer {
  bottom: 0;
}

.ScrollableTable-cell.state-row-editing {
  height: auto !important;
}

.ScrollableTable-headerReservedSpace {
  width: 100%;
  height: var(--ScrollableTable-headerReservedSpace, 0px);
  background: var(--local-bg-color);
  z-index: 59;
  position: sticky;
  top: 0;
  margin-bottom: calc(0px - var(--ScrollableTable-headerReservedSpace, 0px));
}
</style>

<style>
.ScrollableTable-columnResizerCaptured {
  cursor: w-resize;
  user-select: none;
}
.ScrollableTable-rowResizerCaptured {
  cursor: n-resize;
  user-select: none;
}
</style>
