import React from 'react';
import { afterEach, it, expect } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { CommandResult, statusFields } from '../src/components/chat/CommandResult';
afterEach(cleanup);
const status = '› Saved chat title\n\n  Model: GPT-6\n  Permissions: Workspace\n  Session: private-id\n  5h limit: [░░░░] 0% left\n             (resets tomorrow)';
it('keeps useful status rows up front and puts internal IDs in closed details', () => {
 render(<CommandResult command="/status" text={status} />);
 expect(screen.getByText('GPT-6')).toBeTruthy();
 expect(screen.getByText('0% left (resets tomorrow)')).toBeTruthy();
 expect(screen.getByText('private-id').closest('details')?.open).toBe(false);
});
it('leaves unfamiliar output and warnings fully visible', () => {
 expect(statusFields(status + '\nWARNING: Action required')).toBeNull();
 render(<CommandResult command="/status" text={status + '\nWARNING: Action required'} />);
 expect(screen.getByText(/WARNING: Action required/).closest('details')).toBeNull();
});
it('keeps resumed Codex server details out of the main status view', () => {
 const resumed = status.replace('\n\n', '\n  Server: ws://127.0.0.1:12345/ (v0.162.1)\n\n');
 render(<CommandResult command="/status" text={resumed} />);
 expect(screen.getByText('GPT-6')).toBeTruthy();
 expect(screen.getByText('ws://127.0.0.1:12345/ (v0.162.1)').closest('details')?.open).toBe(false);
});
