/** A hidden pane must keep its last size; fitting it would make the PTY 2×1. */
export function fitVisibleTerminal(element: HTMLElement, addon: { fit(): void }): boolean {
  const bounds = element.getBoundingClientRect();
  if (bounds.width < 20 || bounds.height < 20) return false;
  addon.fit();
  return true;
}
