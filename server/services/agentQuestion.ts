/** Only live, visibly interactive prompts become forms. Prose lists never do. */
export interface QuestionOption {
  id: string; label: string; description: string; selected: boolean;
  checked?: boolean; input?: boolean;
}
const numbered = /^\s*([›❯>])?\s*(\d+)[.)]\s+(?:(\[[ xX✓✔]\]|[☐☑◻◼])\s*)?(.+)$/;
const footer = /^\s*(?:(?:enter|press enter|esc|escape|tab|↑|↓|←|→|space|ctrl\+|option \d+\/\d+).*(?:select|submit|confirm|cancel|navigate|notes|back|toggle|switch|question|interrupt)|[↑↓←→ /]+\s*(?:to )?(?:select|navigate)).*$/i;
export function parseAgentQuestion(text: string, agentId: string) {
  let lines = text.split("\n");
  // The tab strip is the boundary of Claude's question card. Old messages may
  // contain numbered lists too; those must never become answer choices.
  const tabs = agentId.includes("claude") ? lines.map(line => /^\s*←.*✔\s*Submit.*→\s*$/.test(line)).lastIndexOf(true) : -1;
  const steps = tabs >= 0 ? [...lines[tabs].matchAll(/[☐☒]/g)].map(match => match[0]) : [];
  if (tabs >= 0) lines = lines.slice(tabs + 1);
  // Status hooks and animated timers below the controls are not part of the
  // question. Keep every warning above the footer in the form and its version.
  const end = lines.findIndex(line => /^\s*(?:Enter to (?:select|submit|confirm)|tab to add notes)\b/i.test(line));
  if (end >= 0) lines = lines.slice(0, end + 1);
  const progressLine = agentId.includes("codex") ? lines.map(line => /^\s*Question \d+\/\d+/.test(line)).lastIndexOf(true) : -1;
  if (progressLine >= 0) lines = lines.slice(progressLine);
  const focused = lines.findIndex(line => /^\s*[›❯>]\s*(?:\d+[.)]\s+|(?:Submit|Next)\s*$)/.test(line));
  // Claude keeps the conversation above a ruled question card. Keep the card,
  // including its complete warning, instead of duplicating the old chat.
  if (focused >= 0) {
    const firstRow = lines.findIndex(line => numbered.test(line));
    const boundary = lines.slice(0, Math.min(focused, firstRow < 0 ? focused : firstRow)).map(line => /^\s*[─━-]{6,}\s*$/.test(line)).lastIndexOf(true);
    if (boundary >= 0) lines = lines.slice(boundary + 1);
  }
  lines = lines.filter(line => !/^\s*[─━-]{6,}\s*$/.test(line));
  text = lines.join("\n");
  const review = /Review your answers/.test(text) && /Ready to submit your answers\?/.test(text) && /^\s*[›❯>]?\s*1\. Submit answers\s*$/m.test(text) && /^\s*[›❯>]?\s*2\. Cancel\s*$/m.test(text);
  const navigation = review || /enter.*(?:select|confirm|submit)|↑.*↓|arrow keys.*navigate|space.*(?:select|toggle)/i.test(text);
  let rows = navigation ? lines.flatMap((line, index) => {
    const match = line.match(numbered);
    return match ? [{ index, id: match[2], selected: Boolean(match[1]), checkbox: match[3] as string | undefined, text: match[4] }] : [];
  }) : [];
  // Claude's confirmations ("Yes, I trust this folder" / "No, exit") list their
  // choices without numbers: one row holds the cursor, the rest line up under
  // its text. Only that unbroken block counts, so prose is never a choice.
  if (navigation && !rows.length && agentId.includes("claude")) {
    const cursor = lines.findIndex(line => /^\s*[›❯]\s+\S/.test(line));
    if (cursor >= 0) {
      const column = lines[cursor].search(/[›❯]/) + 2;
      const aligned = (line: string | undefined) => !!line && line.length > column && !line.slice(0, column).trim() && /\S/.test(line[column]) && !footer.test(line);
      let first = cursor, last = cursor;
      while (aligned(lines[first - 1])) first--;
      while (aligned(lines[last + 1])) last++;
      if (last > first && last - first < 8) {
        rows = lines.slice(first, last + 1).map((line, offset) => ({ index: first + offset, id: String(offset + 1), selected: first + offset === cursor, checkbox: undefined, text: line.slice(column).trim() }));
      }
    }
  }
  const submitFocused = /^\s*[›❯>]\s*(?:Submit|Next)\s*$/m.test(text);
  const checkboxRows = rows.filter(row => row.checkbox);
  const isMultiple = checkboxRows.length >= 2;
  const candidates = isMultiple ? checkboxRows : rows;
  const valid = candidates.length >= 1 && candidates.length <= 20 && (candidates.filter(row => row.selected).length === 1 || (isMultiple && submitFocused)) && new Set(candidates.map(row => row.id)).size === candidates.length;
  const descriptionLines = new Set<number>();
  const options: QuestionOption[] = valid ? candidates.map((row, index) => {
    const [label, ...rest] = row.text.trim().split(/\s{2,}/);
    const following = lines.slice(row.index + 1, candidates[index + 1]?.index ?? lines.length);
    const description = [...rest];
    for (const [offset, line] of following.entries()) {
      if (!/^\s{4,}\S/.test(line) || numbered.test(line) || footer.test(line) || /^\s*(?:Add notes|Type your answer|Submit|Next|Chat about this|[─━]{3})/i.test(line)) break;
      description.push(line.trim()); descriptionLines.add(row.index + 1 + offset);
    }
    return { id: row.id, label, description: description.join(" "), selected: row.selected,
      ...(row.checkbox ? { checked: /[xX✓✔☑◼]/.test(row.checkbox) } : {}),
      ...(/^(?:Type something\.?|Other(?:\s*\(.*\))?|None of the above)$/i.test(label) ? { input: true } : {}) };
  }) : [];
  const progress = text.match(/\bQuestion (\d+)\/(\d+)\b/i);
  const claudeProgress = steps.length ? { current: Math.min(steps.filter(step => step === "☒").length + 1, steps.length), total: steps.length } : undefined;
  const codexQuestion = agentId.includes("codex") && Boolean(progress);
  const other = options.find(option => option.input);
  // These two CLIs expose different text fields: Codex notes, Claude's Other row.
  const inputMode = other ? codexQuestion ? "notes" : agentId.includes("claude") ? "inline" : undefined : undefined;
  const editorStart = codexQuestion ? lines.findIndex((line, index) => index > (rows.at(-1)?.index ?? -1) && /^\s*[›❯>]\s*(?!\d+[.)])/.test(line)) : -1;
  const editorEnd = editorStart >= 0 ? lines.findIndex((line, index) => index > editorStart && footer.test(line)) : -1;
  const multiSelect = options.length > 0 && options.every(option => option.checked !== undefined);
  const rowIndices = new Set(rows.map(row => row.index));
  const question = lines.filter((line, index) => !(editorStart >= 0 && index >= editorStart && (editorEnd < 0 || index < editorEnd)) && !rowIndices.has(index) && !descriptionLines.has(index) && !footer.test(line)
    && !/^\s*(?:Question \d+\/\d+|←.*Submit.*→|[›❯>]?\s*(?:Submit|Next|Add notes|Type your answer(?: \(optional\))?)\s*$)/i.test(line)).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { question, options, multiSelect, inputMode, submitFocused,
    ...(progress ? { progress: { current: Number(progress[1]), total: Number(progress[2]) } } : claudeProgress ? { progress: claudeProgress } : {}),
    // Never infer a text field from an arbitrary stalled/working screen.
    textEntry: !options.length && /(?:enter (?:your |the )?(?:code|password|token|answer|reply)|type your (?:answer|response)|paste (?:your |the )?(?:code|token))\s*(?:\(optional\))?\s*:?/i.test(text),
    review,
  };
}
