export type FocusLayout = "grid" | "columns" | "rows";

// Six tracks let both two and three chats share a row evenly. The last
// row fills the width too, so five chats become three above two.
export function focusGrid(count: number, width: number) {
  const columns = Math.max(1, Math.min(3, Math.ceil(Math.sqrt(count)), Math.floor(width / 340)));
  const rows = Math.max(1, Math.ceil(count / columns));
  return {
    rows,
    spans: Array.from({ length: count }, (_, index) => {
      const rowStart = Math.floor(index / columns) * columns;
      return 6 / Math.min(columns, count - rowStart);
    }),
  };
}
