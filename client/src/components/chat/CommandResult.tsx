const visible = new Set(['Model', 'Permissions', 'Context window', '5h limit', 'Weekly limit', 'Credits']);
const known = new Set([...visible, 'Server', 'Model provider', 'Directory', 'Agents.md', 'Account', 'Thread name', 'Collaboration mode', 'Session']);

/** Recognize only the complete known status shape. Unknown text stays visible. */
export function statusFields(text: string) {
  const lines = text.split('\n');
  if (/^[›❯>] /.test(lines[0])) lines.shift(); // Codex's collapsed chat title.
  const fields: { label: string; value: string }[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const match = line.match(/^\s*([\w .]+):\s+(.+)$/);
    if (match && known.has(match[1])) fields.push({ label: match[1], value: match[2] });
    else if (/^\s+\(resets .+\)$/.test(line) && fields.length) fields[fields.length - 1].value += ' ' + line.trim();
    else return null;
  }
  return fields.some(field => field.label === 'Model') && fields.length >= 3 ? fields : null;
}

export function CommandResult({ command, text }: { command: string; text: string }) {
  const fields = command === '/status' ? statusFields(text) : null;
  if (!fields) return <div className="chat-command-result">{text}</div>;
  const rows = (items: typeof fields) => <dl className="chat-command-facts">{items.map((field, index) => <div key={index}><dt>{field.label}</dt><dd>{field.value.replace(/\[[█░▓▒ ]+\]\s*/g, '')}</dd></div>)}</dl>;
  const details = fields.filter(field => !visible.has(field.label));
  return <>{rows(fields.filter(field => visible.has(field.label)))}{!!details.length && <details className="chat-command-details"><summary>Details</summary>{rows(details)}</details>}</>;
}
