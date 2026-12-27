import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { useRef, useState } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

import { useSlashCommands } from './useSlashCommands';

const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });
test('Enter uses the current slash token before the debounced menu catches up', async () => {
  globalThis.fetch = (async () => Response.json({ success: true, data: { commands: [], skills: [] } })) as typeof fetch;
  const invoked: string[] = [];
  let loaded = 0;
  function Probe() {
    const [input, setInput] = useState('');
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const commands = useSlashCommands({ selectedProject: { projectId: 'qa', fullPath: '/qa', displayName: 'QA' }, provider: 'gjc', input, setInput, textareaRef, onAppCommand: command => { invoked.push(command.name); } });
    loaded = commands.slashCommands.length;
    return <textarea aria-label="Composer" ref={textareaRef} value={input} onChange={event => { setInput(event.target.value); commands.handleCommandInputChange(event.target.value, event.target.value.length); }} onKeyDown={commands.handleCommandMenuKeyDown} />;
  }
  const view = render(<Probe />);
  await waitFor(() => assert.ok(loaded > 0));
  const composer = view.getByRole('textbox', { name: 'Composer' });
  fireEvent.change(composer, { target: { value: '/tree', selectionStart: 5 } });
  fireEvent.keyDown(composer, { key: 'Enter' });
  assert.deepEqual(invoked, ['/tree']);
});

test('absolute paths close slash commands while /goal still opens command suggestions', async () => {
  globalThis.fetch = (async () => Response.json({ success: true, data: { commands: [], skills: [] } })) as typeof fetch;
  let open = false;
  function Probe() {
    const [input, setInput] = useState('');
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const commands = useSlashCommands({
      selectedProject: { projectId: 'qa', fullPath: '/qa', displayName: 'QA' },
      provider: 'gjc', input, setInput, textareaRef,
    });
    open = commands.showCommandMenu;
    return <textarea aria-label="Composer" ref={textareaRef} value={input}
      onChange={event => {
        setInput(event.target.value);
        commands.handleCommandInputChange(event.target.value, event.target.value.length);
      }} />;
  }
  const view = render(<Probe />);
  const composer = view.getByRole('textbox', { name: 'Composer' });
  fireEvent.change(composer, { target: { value: '/goal' } });
  await waitFor(() => assert.equal(open, true));
  fireEvent.change(composer, { target: { value: '/mnt/cache/file.txt' } });
  await waitFor(() => assert.equal(open, false));
  fireEvent.change(composer, { target: { value: '/run' } });
  await waitFor(() => assert.equal(open, true));
});

test('typing a path argument after /move does not reopen the slash command menu', async () => {
  globalThis.fetch = (async () => Response.json({ success: true, data: { commands: [], skills: [] } })) as typeof fetch;
  let open = false;
  function Probe() {
    const [input, setInput] = useState('');
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const commands = useSlashCommands({
      selectedProject: { projectId: 'qa', fullPath: '/qa', displayName: 'QA' },
      provider: 'gjc', input, setInput, textareaRef,
    });
    open = commands.showCommandMenu;
    return <textarea aria-label="Composer" ref={textareaRef} value={input}
      onChange={event => {
        setInput(event.target.value);
        commands.handleCommandInputChange(event.target.value, event.target.value.length);
      }} />;
  }
  const view = render(<Probe />);
  const composer = view.getByRole('textbox', { name: 'Composer' });
  fireEvent.change(composer, { target: { value: '/move' } });
  await waitFor(() => assert.equal(open, true));
  fireEvent.change(composer, { target: { value: '/move /' } });
  await waitFor(() => assert.equal(open, false));
  fireEvent.change(composer, { target: { value: '/move /Users/app' } });
  await waitFor(() => assert.equal(open, false));
});
