export function presentationGridColumns(count: number, width: number, height: number): number {
  if (count <= 1 || width < 600) return 1;
  if (count === 2) return 2;
  let columns = 1;
  let bestSize = 0;
  for (let candidate = 1; candidate <= Math.min(count, 4); candidate++) {
    const rows = Math.ceil(count / candidate);
    const cellWidth = (width - (candidate - 1) * 12) / candidate;
    const cellHeight = (height - (rows - 1) * 12) / rows - 44;
    const contentHeight = Math.min(cellHeight, cellWidth * 9 / 16);
    if (contentHeight > bestSize) {
      bestSize = contentHeight;
      columns = candidate;
    }
  }
  return columns;
}
