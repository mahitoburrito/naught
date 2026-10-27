/** The same three panes as the app icon, tinted for the current theme. */
export function PaneMark({ className = "" }: { className?: string }) {
  return <span className={`pane-mark ${className}`} aria-hidden="true" />;
}
