import type { Session } from "../types";
import { readCommandView } from "./agentCommandView";

type View = Awaited<ReturnType<typeof readCommandView>>;
type Answer = { action?: unknown; optionId?: unknown; optionIds?: unknown; text?: unknown };
/** Runs inside the session input queue. Every navigation step is checked before submission. */
export async function answerAgentQuestion(session: Session, view: View, body: Answer, command: string, check: () => void) {
  const target = session.pty!;
  const custom = body.action === "answer" && typeof body.text === "string" && Boolean(body.text.trim());
  const text = custom ? (body.text as string).trim() : "";
  if (text.length > 2000 || /[\x00-\x09\x0b-\x1f\x7f]/.test(text)) throw new Error("Enter an answer of up to 2,000 characters.");
  if (custom && !view.inputMode) throw new Error("This question does not accept a typed answer.");
  const other = view.options.find(option => option.input);
  const ids = view.multiSelect && Array.isArray(body.optionIds) ? [...new Set([...body.optionIds, ...(custom ? [other?.id] : [])])] : [custom ? other?.id : body.optionId];
  if (!Array.isArray(ids) || !ids.length || ids.some(id => typeof id !== "string" || !view.options.some(option => option.id === id)) || new Set(ids).size !== ids.length) throw new Error("Choose an answer first.");
  const signature = (value: View, typing = false) => JSON.stringify([value.question, value.progress, value.multiSelect,
    value.options.map(({ selected: _selected, checked: _checked, ...option }) => typing && option.id === other?.id ? { id: option.id } : option)]);
  let typing = false;
  const unchanged = (value: View) => signature(value, typing) === signature(view, typing);
  let currentView = view;
  let current = view.options.findIndex(option => option.selected);
  if (current < 0 && view.submitFocused) current = view.options.length;
  if (current < 0) throw new Error("The question changed. Please choose again.");
  const write = async (input: string) => { check(); target.write(input); await new Promise(resolve => setTimeout(resolve, 85)); check(); };
  const read = async () => { const next = await readCommandView(session, command); check(); return next; };
  const move = async (id: string) => {
    const chosen = view.options.findIndex(option => option.id === id);
    const step = chosen > current ? 1 : -1;
    while (current !== chosen) {
      await write(step > 0 ? "\x1b[B" : "\x1b[A");
      currentView = await read(); current += step;
      if (!unchanged(currentView) || !currentView.options[current]?.selected) throw new Error("The choices changed. Please choose again.");
    }
  };
  if (view.multiSelect) {
    for (const option of view.options) {
      if (custom && option.id === other?.id) continue;
      const wanted = ids.includes(option.id);
      if (currentView.options.find(item => item.id === option.id)?.checked === wanted) continue;
      await move(option.id); await write(" "); currentView = await read();
      if (!unchanged(currentView) || currentView.options.find(item => item.id === option.id)?.checked !== wanted) throw new Error("The choices changed. Please choose again.");
    }
  } else await move(ids[0]);
  if (custom) {
    await move(other!.id);
    // Codex opens notes with Tab. Claude's Other row is already a text field.
    if (view.inputMode === "notes") {
      await write("\t"); currentView = await read();
      if (!unchanged(currentView)) throw new Error("The question changed. Please choose again.");
    }
    await write("\x15");
    await write(`\x1b[200~${text}\x1b[201~`);
    typing = true;
    currentView = await read();
    if (!unchanged(currentView) || (view.multiSelect && !currentView.options.find(option => option.id === other?.id)?.checked)) throw new Error("The question changed. Your answer was not submitted.");
  }
  if (view.multiSelect) {
    // Claude has a separate Submit row after the checkboxes. Enter on a
    // checkbox toggles it, so reach and verify that row before pressing it.
    await move(view.options.at(-1)!.id);
    await write("\x1b[B"); currentView = await read();
    if (!unchanged(currentView) || !currentView.submitFocused) throw new Error("The submit button changed. Please try again.");
  }
  check(); target.write("\r");
  session.lastInputTime = Date.now();
  session.firstInputBuffer = "";
}
