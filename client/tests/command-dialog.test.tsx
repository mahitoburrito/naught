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
 fireEvent.click(screen.getByRole('button', { name: 'Show console' }));
 expect(screen.getByTestId('console')).toBeTruthy();
 fireEvent.click(screen.getByRole('button', { name: 'Simple view' })); await flush();
 expect(screen.queryByTestId('console')).toBeNull();
});
it('keeps the full warning, uses versioned option IDs, and sends no keys on render', async () => {
 view.control = { ...ready, phase: 'attention', canSend: false, menu: { version: 'menu-v1', kind: 'setup', title: 'Claude development channel', detail: 'Do not use downloaded channels.', options: [{ id: '1', label: 'I am using this for local development', description: '', selected: true }, { id: '2', label: 'Exit', description: '', selected: false }] } };
 show(); await flush();
 expect(screen.getByText('Do not use downloaded channels.')).toBeTruthy();
 expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method)).toBe(true);
 fireEvent.click(screen.getByRole('button', { name: 'Exit' })); await flush();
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
 show(); await flush(); fireEvent.click(screen.getByRole('button', { name: 'Type a reply' }));
 fireEvent.change(screen.getByRole('textbox', { name: 'Reply to the agent' }), { target: { value: 'saved-reply' } });
 fireEvent.click(screen.getByRole('button', { name: 'Send reply' })); await flush();
 expect((screen.getByRole('textbox', { name: 'Reply to the agent' }) as HTMLInputElement).value).toBe('saved-reply');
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
