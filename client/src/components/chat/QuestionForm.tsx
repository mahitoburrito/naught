import { useId, useState } from "react";
import { Codicon } from "../Codicon";

export type AnswerOption = { id: string; label: string; description?: string; input?: boolean; checked?: boolean };
/** Selection is a local draft. Only Submit sends anything to the agent. */
export function QuestionForm({ question, options, canWrite, multiple, secret, busy, progress, onSubmit }: {
  question: string; options: AnswerOption[]; canWrite?: boolean; multiple?: boolean; secret?: boolean; busy: boolean;
  progress?: { current: number; total: number };
  onSubmit: (answer: { optionId?: string; optionIds?: string[]; text?: string }) => void;
}) {
  const id = useId();
  const [chosen, setChosen] = useState<string[]>([]);
  const [text, setText] = useState("");
  const [writing, setWriting] = useState(!options.length);
  const choices = options.filter(option => !option.input || !canWrite);
  const valid = multiple ? chosen.length > 0 || Boolean(text.trim()) : writing ? Boolean(text.trim()) : chosen.length > 0;
  const submit = () => { if (!busy && valid) onSubmit(multiple ? { optionIds: chosen, ...(text.trim() ? { text } : {}) } : writing ? { text } : { optionId: chosen[0] }); };
  return <form className="chat-question-form" aria-labelledby={`${id}-prompt`} onSubmit={event => { event.preventDefault(); submit(); }} onKeyDown={event => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); }
  }}>
    {progress && progress.total > 1 && <p className="chat-question-progress">Question {progress.current} of {progress.total}</p>}
    <div id={`${id}-prompt`} className="chat-question-prompt">{question}</div>
    {!!choices.length && <fieldset disabled={busy} aria-label={multiple ? "Choose answers" : "Choose an answer"}>
      <legend className={multiple ? undefined : "sr-only"}>{multiple ? "Choose all that apply" : "Choose one"}</legend>
      {choices.map(option => <label key={option.id} className="chat-question-option" data-selected={(!writing || Boolean(multiple)) && chosen.includes(option.id)}>
        <input type={multiple ? "checkbox" : "radio"} name={id} value={option.id} checked={(!writing || Boolean(multiple)) && chosen.includes(option.id)} onChange={() => {
          setWriting(false); setChosen(previous => multiple ? previous.includes(option.id) ? previous.filter(id => id !== option.id) : [...previous, option.id] : [option.id]);
        }} />
        <span><strong>{option.label.replace(/\s*\((?:current|session)\)/, "")}</strong>{option.description && <small>{option.description}</small>}</span>
      </label>)}
    </fieldset>}
    {canWrite && <div className="chat-question-write" data-active={writing}>
      <label htmlFor={id}>{choices.length ? multiple ? "Add your own answer" : "Or write your own answer" : "Your answer"}</label>
      {secret ? <input id={id} type="password" autoComplete="off" value={text} maxLength={2000} disabled={busy} onFocus={() => setWriting(true)} onChange={event => { setWriting(true); setText(event.target.value); }} />
        : <textarea id={id} placeholder="Type your answer…" rows={2} maxLength={2000} value={text} disabled={busy} onFocus={() => setWriting(true)} onChange={event => { setWriting(true); setText(event.target.value); }} />}
    </div>}
    <div className="chat-question-submit"><small>{busy ? "Sending…" : "⌘ Enter to submit"}</small><button type="submit" disabled={busy || !valid}>{progress && progress.current < progress.total ? "Next" : "Submit"}<Codicon name="arrow-right" size={15} /></button></div>
  </form>;
}
