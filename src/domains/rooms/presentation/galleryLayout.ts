export type GalleryGridOptions = {
  mobile?: boolean;
  gap?: number;
  aspectRatio?: number;
  minCardWidth?: number;
  minCardHeight?: number;
};

export type GalleryGridLayout = {
  columns: number;
  rows: number;
  cardHeight: number;
  scrollable: boolean;
};

/**
 * Computes an adaptive grid layout for the expanded participant gallery.
 * Maximizes card size when all participants fit within minimum readable bounds,
 * and falls back to bounded-height scrollable rows for larger meetings.
 */
export function computeGalleryGridLayout(
  count: number,
  width: number,
  height: number,
  options: GalleryGridOptions = {},
): GalleryGridLayout {
  const mobile = options.mobile ?? false;
  const gap = options.gap ?? (mobile ? 8 : 12);
  const aspectRatio = options.aspectRatio ?? 16 / 9;
  const minCardWidth = options.minCardWidth ?? (mobile ? Math.min(136, Math.max(120, width)) : 196);
  const minCardHeight = options.minCardHeight ?? (mobile ? 96 : 120);

  if (count <= 0) {
    return { columns: 1, rows: 1, cardHeight: minCardHeight, scrollable: false };
  }

  if (width <= 0 || height <= 0) {
    const columns = mobile ? Math.min(count, 2) : Math.min(count, 3);
    return {
      columns: Math.max(1, columns),
      rows: Math.ceil(count / Math.max(1, columns)),
      cardHeight: minCardHeight,
      scrollable: count > columns,
    };
  }

  const maxCols = Math.max(1, Math.min(count, Math.floor((width + gap) / (minCardWidth + gap))));
  let bestLayout: GalleryGridLayout | null = null;
  let bestArea = 0;

  for (let cols = 1; cols <= maxCols; cols += 1) {
    const rows = Math.ceil(count / cols);
    const cellWidth = (width - (cols - 1) * gap) / cols;
    const cellHeight = (height - (rows - 1) * gap) / rows;
    if (cellWidth < minCardWidth || cellHeight < minCardHeight) continue;

    const cardWidth = Math.min(cellWidth, cellHeight * aspectRatio);
    const cardHeight = cardWidth / aspectRatio;
    if (cardWidth < minCardWidth || cardHeight < minCardHeight) continue;

    const area = cardWidth * cardHeight;
    if (area > bestArea) {
      bestArea = area;
      bestLayout = {
        columns: cols,
        rows,
        cardHeight: Math.round(cardHeight),
        scrollable: false,
      };
    }
  }

  if (bestLayout) {
    return bestLayout;
  }

  const columns = Math.max(1, Math.min(maxCols, mobile ? 2 : 5));
  const rows = Math.ceil(count / columns);
  const cellWidth = (width - (columns - 1) * gap) / columns;
  const cardHeight = Math.max(minCardHeight, Math.round(cellWidth / aspectRatio));

  return {
    columns,
    rows,
    cardHeight,
    scrollable: true,
  };
}
