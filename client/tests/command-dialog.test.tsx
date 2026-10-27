import React from 'react';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CommandDialog } from '../src/components/chat/CommandDialog';
vi.mock('../src/components/Terminal', () => ({ Terminal: () => <div data-testid="console" /> }));
let view: any;
const ready = { phase: 'ready', canSend: true, canStop: false, canResume: false };
const flush = async () => { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); };
const show = () => render(<CommandDialog sessionId="test" command="/status" agentName="Codex" color="blue" cwd="/tmp" onClose={vi.fn()} />);
beforeEach(() => {
 vi.useFakeTimers();
 HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
 view = { version: 'v1', control: ready, text: 'Usage: 12%', commands: [], query: '', browsing: false, canReply: false, canBack: false, navigation: false };
 vi.stubGlobal('fetch', vi.fn(async (_url, init) => ({ ok: true, json: async () => init?.method === 'POST' ? { success: true } : view })));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it('shows command results without mounting a console; advanced view is reversible', async () => {
 show(); await flush();
 expect(screen.getByText('Usage: 12%')).toBeTruthy();
 expect(screen.queryByTestId('console')).toBeNull();
 expect(screen.queryByRole('button', { name: 'Choose highlighted option' })).toBeNull();
 fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
 expect(screen.getByTestId('console')).toBeTruthy();
 fireEvent.click(screen.getByRole('button', { name: 'Back to question' })); await flush();
 expect(screen.queryByTestId('console')).toBeNull();
});
it('keeps the full warning, uses versioned option IDs, and sends no keys on render', async () => {
 view.control = { ...ready, phase: 'attention', canSend: false, menu: { version: 'menu-v1', kind: 'setup', title: 'Claude development channel', detail: 'Do not use downloaded channels.', options: [{ id: '1', label: 'I am using this for local development', description: '', selected: true }, { id: '2', label: 'Exit', description: '', selected: false }] } };
 show(); await flush();
 expect(screen.getByText('Do not use downloaded channels.')).toBeTruthy();
 expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method)).toBe(true);
 fireEvent.click(screen.getByRole('radio', { name: 'Exit' })); await flush();
 expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method)).toBe(true);
 fireEvent.click(screen.getByRole('button', { name: 'Submit' })); await flush();
 const call = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')!;
 expect(call[0]).toBe('/api/sessions/test/menu');
 expect(JSON.parse(call[1]!.body as string)).toEqual({ version: 'menu-v1', optionId: '2' });
});
it('runs a native custom command and prevents a second click while sending', async () => {
 view = { ...view, browsing: true, query: '/', commands: [{ name: '/plugin:custom', description: 'Custom skill' }] };
 show(); await flush();
 const choice = screen.getByRole('button', { name: /\/plugin:custom/ });
 fireEvent.click(choice); fireEvent.click(choice); await flush();
 const calls = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST');
 expect(calls).toHaveLength(1);
 expect(JSON.parse(calls[0][1]!.body as string)).toEqual({ version: 'v1', command: '/status', action: 'command', text: '/plugin:custom' });
});
it('keeps a reply when the current screen has changed', async () => {
 view = { ...view, control: { ...ready, phase: 'attention', canSend: false }, text: 'Enter your code:', canReply: true };
 vi.stubGlobal('fetch', vi.fn(async (_url, init) => ({ ok: init?.method !== 'POST', json: async () => init?.method === 'POST' ? { error: 'The choices changed. Please choose again.' } : view })));
 show(); await flush();
 fireEvent.change(screen.getByRole('textbox', { name: 'Your answer' }), { target: { value: 'saved-reply' } });
 fireEvent.click(screen.getByRole('button', { name: 'Submit' })); await flush();
 expect((screen.getByRole('textbox', { name: 'Your answer' }) as HTMLInputElement).value).toBe('saved-reply');
 expect(screen.getByRole('alert').textContent).toContain('choices changed');
});
it('searches the native catalogue without running the typed command', async () => {
 view = { ...view, browsing: true, query: '/', commands: [{ name: '/model', description: 'Model choices' }] };
 show(); await flush();
 fireEvent.change(screen.getByRole('textbox', { name: 'Find a command' }), { target: { value: '/stat' } });
 await act(async () => { await vi.advanceTimersByTimeAsync(310); });
 const calls = vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST');
 expect(calls).toHaveLength(1);
 expect(JSON.parse(calls[0][1]!.body as string)).toMatchObject({ action: 'search', text: '/stat' });
});

const question = () => ({ ...view, control: { ...ready, phase: 'attention', canSend: false }, question: 'Which view should open first?', text: 'Which view should open first?', options: [{ id: '1', label: 'Canvas', description: 'See all chats', selected: true }, { id: '2', label: 'Focus', selected: false }, { id: '3', label: 'Type something.', selected: false, input: true }], inputMode: 'inline' });
it('keeps choices local, preserves them across polling, and submits only once', async () => {
 view = question(); show(); await flush();
 expect((screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(screen.getByRole('radio', { name: 'Focus' }));
 view = { ...view, version: 'v2' };
 await act(async () => { await vi.advanceTimersByTimeAsync(710); });
 expect((screen.getByRole('radio', { name: 'Focus' }) as HTMLInputElement).checked).toBe(true);
 expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method)).toBe(true);
 fireEvent.click(screen.getByRole('button', { name: 'Submit' })); fireEvent.click(screen.getByRole('button', { name: 'Submit' })); await flush();
 await act(async () => { await vi.advanceTimersByTimeAsync(900); });
 expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
 expect((screen.getByRole('button', { name: 'Submit' }) as HTMLButtonElement).disabled).toBe(true);
});
it('sends the typed answer with the keyboard without approving the highlighted default', async () => {
 view = question(); show(); await flush();
 const input = screen.getByRole('textbox', { name: 'Or write your own answer' });
 fireEvent.change(input, { target: { value: 'Canvas first\nFocus is optional' } });
 fireEvent.keyDown(input, { key: 'Enter', metaKey: true }); await flush();
 const call = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')!;
 expect(JSON.parse(call[1]!.body as string)).toMatchObject({ action: 'answer', text: 'Canvas first\nFocus is optional' });
});
it('supports several checkboxes together with a typed answer', async () => {
 view = { ...question(), multiSelect: true }; show(); await flush();
 fireEvent.click(screen.getByRole('checkbox', { name: /Canvas/ }));
 fireEvent.click(screen.getByRole('checkbox', { name: 'Focus' }));
 fireEvent.change(screen.getByRole('textbox', { name: 'Add your own answer' }), { target: { value: 'Tiny status dots' } });
 fireEvent.click(screen.getByRole('button', { name: 'Submit' })); await flush();
 const call = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'POST')!;
 expect(JSON.parse(call[1]!.body as string)).toMatchObject({ action: 'answer', optionIds: ['1','2'], text: 'Tiny status dots' });
});
it('clears the previous selection when the next question arrives', async () => {
 view = { ...question(), progress: { current: 1, total: 2 } }; show(); await flush();
 fireEvent.click(screen.getByRole('radio', { name: 'Focus' }));
 view = { ...view, question: 'Which details should show?', progress: { current: 2, total: 2 } };
 await act(async () => { await vi.advanceTimersByTimeAsync(710); });
 expect(screen.getByText('Question 2 of 2')).toBeTruthy();
 expect((screen.getByRole('radio', { name: 'Focus' }) as HTMLInputElement).checked).toBe(false);
});
it('returns to chat after the agent accepts the final answer', async () => {
 const close = vi.fn(); view = question();
 render(<CommandDialog sessionId="test" command="Command" agentName="Codex" color="blue" cwd="/tmp" onClose={close} />); await flush();
 fireEvent.click(screen.getByRole('radio', { name: 'Focus' }));
 fireEvent.click(screen.getByRole('button', { name: 'Submit' })); await flush();
 view = { version:'done', control:ready, text:'Old terminal output',commands:[],browsing:false,query:'',navigation:false,canReply:false,canBack:false };
 await act(async () => { await vi.advanceTimersByTimeAsync(900); });
 expect(close).toHaveBeenCalled();
});

it('renders in the conversation without a modal or trapping focus', async () => {
 view = question(); const { container } = show(); await flush();
 expect(container.querySelector('.chat-command-panel')).toBeTruthy();
 expect(document.querySelector('dialog')).toBeNull();
 expect(screen.getByRole('region', { name:'Codex question' })).toBeTruthy();
 expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method)).toBe(true);
});
