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
  const write = (input: string) => { check(); target.write(input); };
  const read = async () => { const next = await readCommandView(session, command); check(); return next; };
  // PTY writes do not acknowledge a React/Ink paint. Wait for the actual cursor
  // or checkbox state instead of guessing that 85 ms was long enough.
  const waitFor = async (accept: (next: View) => boolean, error: string) => {
    const deadline = Date.now() + 2000;
    do {
      await new Promise(resolve => setTimeout(resolve, 40));
      const next = await read();
      if (accept(next)) return next;
    } while (Date.now() < deadline);
    throw new Error(error);
  };
  const move = async (id: string) => {
    const chosen = view.options.findIndex(option => option.id === id);
    const step = chosen > current ? 1 : -1;
    while (current !== chosen) {
      write(step > 0 ? "\x1b[B" : "\x1b[A");
      current += step;
      currentView = await waitFor(next => unchanged(next) && !!next.options[current]?.selected, "The choices changed. Please choose again.");
    }
  };
  if (view.multiSelect) {
    for (const option of view.options) {
      if (custom && option.id === other?.id) continue;
      const wanted = ids.includes(option.id);
      if (currentView.options.find(item => item.id === option.id)?.checked === wanted) continue;
      await move(option.id); write(" ");
      currentView = await waitFor(next => unchanged(next) && next.options.find(item => item.id === option.id)?.checked === wanted, "The choices changed. Please choose again.");
    }
  } else await move(ids[0]);
  if (custom) {
    await move(other!.id);
    // Codex opens notes with Tab. Claude's Other row is already a text field.
    if (view.inputMode === "notes") {
      write("\t");
      currentView = await waitFor(next => unchanged(next) && /(?:Add notes|^[ \t]*[›❯>]\s*(?!\d+[.)]))/m.test(next.text), "The question changed. Please choose again.");
    }
    write("\x15");
    write(`\x1b[200~${text}\x1b[201~`);
    typing = true;
    currentView = await waitFor(next => unchanged(next)
      && (!view.multiSelect || !!next.options.find(option => option.id === other?.id)?.checked)
      && next.text.replace(/\s+/g, " ").includes(text.replace(/\s+/g, " ")),
    "The agent has not shown your typed answer yet. Please check the question before retrying.");
  }
  if (view.multiSelect) {
    // Claude has a separate Submit row after the checkboxes. Enter on a
    // checkbox toggles it, so reach and verify that row before pressing it.
    await move(view.options.at(-1)!.id);
    write("\x1b[B");
    currentView = await waitFor(next => unchanged(next) && next.submitFocused, "The submit button changed. Please try again.");
  }
  write("\r");
  session.lastInputTime = Date.now();
  session.firstInputBuffer = "";
  await waitFor(next => {
    // An empty intermediate paint is not an acknowledgement. A new question,
    // or the live agent returning to work/chat, is.
    if (next.options.length) return !unchanged(next);
    return next.control.phase === "working" || next.control.phase === "ready";
  }, "The agent has not accepted the answer yet. Your choice is saved; check the question and try again.");
}
