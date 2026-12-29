import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react';
import { createInstance } from 'i18next';
import { createElement, type ComponentProps } from 'react';
import type { DropzoneInputProps, DropzoneRootProps } from 'react-dropzone';
import { I18nextProvider } from 'react-i18next';

import { defaultProjectPermissions } from '../../../hooks/useProjectPermissions';
import english from '../../../i18n/locales/en/chat.json';
import korean from '../../../i18n/locales/ko/chat.json';

import ChatComposer from './ChatComposer';

type ComposerProps = ComponentProps<typeof ChatComposer>;

const i18n = createInstance();
await i18n.init({ lng: 'en', resources: { en: { chat: english }, ko: { chat: korean } } });

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function composerProps(overrides: Partial<ComposerProps> = {}): ComposerProps {
  return {
    pendingPermissionRequests: [],
    handlePermissionDecision() {},
    isLoading: false,
    onAbortSession() {},
    sessionState: null,
    onShowTokenUsage() {},
    onSubmit() {},
    onSteer() {},
    isDragActive: false,
    queuedDrafts: [],
    onEditQueuedDraft() {},
    onDeleteQueuedDraft() {},
    onMoveQueuedDraft() {},
    attachedImages: [],
    onRemoveImage() {},
    attachmentNotice: null,
    onDismissAttachmentNotice() {},
    showFileDropdown: false,
    filteredFiles: [],
    selectedFileIndex: 0,
    onSelectFile() {},
    filteredCommands: [],
    skillCommands: [{ name: '/skill:review', type: 'skill' }],
    selectedCommandIndex: 0,
    onCommandSelect() {},
    onCloseCommandMenu() {},
    isCommandMenuOpen: false,
    frequentCommands: [],
    getRootProps: <T extends DropzoneRootProps>(props?: T) => props ?? ({} as T),
    getInputProps: <T extends DropzoneInputProps>(props?: T) => props ?? ({} as T),
    openImagePicker() {},
    inputHighlightRef: { current: null },
    renderInputWithMentions: (text) => text,
    textareaRef: { current: null },
    input: '',
    onInputChange() {},
    onTextareaClick() {},
    onTextareaKeyDown() {},
    onTextareaPaste() {},
    onTextareaScrollSync() {},
    onTextareaInput() {},
    placeholder: 'Message Gajae Code',
    isTextareaExpanded: false,
    sendByCtrlEnter: true,
    modelPreset: 'openai-codex/gpt-6-astra',
    modelPresetOptions: [{ value: 'current', label: 'Current' }],
    modelOptions: [{ value: 'openai-codex/gpt-6-astra', label: 'Astra' }],
    reasoningEffort: 'xhigh',
    permissions: defaultProjectPermissions('project-one'),
    ...overrides,
  };
}

function composer(props: ComposerProps) {
  return createElement(I18nextProvider, { i18n }, createElement(ChatComposer, props));
}

test('the chat toolbar does not expose a project or worktree selector', async () => {
  await i18n.changeLanguage('en');
  const view = render(composer(composerProps()));
  assert.equal(view.queryByRole('button', { name: english.sessionWorktree.label }), null);
  assert.equal(view.queryByText(english.sessionWorktree.newWorktree), null);
  assert.equal(view.queryByText(english.sessionWorktree.project, { exact: true }), null);
});

function slot(container: HTMLElement, name: string) {
  const element = container.querySelector<HTMLElement>(`[data-slot="prompt-input${name ? `-${name}` : ''}"]`);
  assert.ok(element, `missing prompt input ${name || 'form'}`);
  return element;
}

for (const language of ['en', 'ko']) {
  test(`${language} draft storage failure exposes a real retry action without sending`, async () => {
    await i18n.changeLanguage(language);
    let retries = 0;
    let sends = 0;
    const view = render(composer(composerProps({
      draftPersistence: { phase: 'error', reason: 'conflict' },
      onRetryDraftPersistence: async () => { retries += 1; return true; },
      onSubmit: () => { sends += 1; },
      queuedDrafts: [{ id: 'recovered', content: 'Review me', images: [], requiresReview: true }],
    })));
    const warning = view.getByRole('alert');
    assert.ok(warning.textContent?.includes(i18n.t('input.draftPersistence.failed', { ns: 'chat' })));
    const retry = within(warning).getByRole('button', { name: i18n.t('input.draftPersistence.retry', { ns: 'chat' }) });
    await act(async () => { fireEvent.click(retry); });
    assert.equal(retries, 1);
    assert.equal(sends, 0);
    assert.ok(view.getByText(`· ${i18n.t('input.queue.reviewBeforeSending', { ns: 'chat' })}`));
    assert.equal(view.queryByText(i18n.t('input.queue.willSend', { ns: 'chat' })), null);
  });
}

// happy-dom does not calculate flex geometry. These assertions protect the
// layout structure and sizing rules; native WebKit QA measures the real bounds.
for (const language of ['en', 'ko']) {
  test(`the long ${language} Ctrl+Enter hint stays outside toolbar sizing while typing and clearing`, async () => {
    await i18n.changeLanguage(language);
    const props = composerProps();
    const view = render(composer(props));
    const form = slot(view.container, '');
    const footer = slot(form, 'footer');
    const tools = slot(footer, 'tools');
    const hint = within(form).getByText(i18n.t('input.hintText.ctrlEnter', { ns: 'chat' }));
    const send = within(footer).getByRole('button', { name: i18n.t('input.send', { ns: 'chat' }) });
    const actions = send.parentElement!;
    const toolsMarkup = tools.outerHTML;
    const actionClasses = actions.className;
    const hintClasses = hint.className.replace(/opacity-(0|100)/, '');

    assert.ok((hint.textContent?.length ?? 0) > 50, 'exercise the full translated shortcut help');
    assert.equal(hint.parentElement?.getAttribute('data-slot'), 'prompt-input', 'hint must occupy its own form row');
    assert.equal(footer.nextElementSibling === hint, true, 'hint must follow, not compete with, the toolbar');
    assert.equal(footer.children.length, 2, 'toolbar contains only tools and actions');
    assert.equal(actions.contains(hint), false);
    assert.ok(hint.classList.contains('wrap-anywhere'), 'long localized text must wrap within its row');
    assert.ok(footer.classList.contains('flex-wrap'), 'a narrow pane can wrap the action group');
    assert.ok(footer.classList.contains('items-end'), 'Send/Stop stays at the bottom of wrapped tools');
    assert.ok(tools.classList.contains('flex-wrap'), 'narrow panes must keep trailing tools reachable');
    assert.equal(tools.classList.contains('overflow-hidden'), false);

    for (const input of ['Draft message', '   ', 'Another draft', '']) {
      view.rerender(composer({ ...props, input }));
      const currentHint = within(form).getByText(i18n.t('input.hintText.ctrlEnter', { ns: 'chat' }));
      assert.equal(currentHint === hint, true, 'typing must keep the hint row mounted');
      assert.equal(hint.className.replace(/opacity-(0|100)/, ''), hintClasses, 'typing only changes hint opacity');
      assert.ok(hint.classList.contains(input.trim() ? 'opacity-0' : 'opacity-100'));
      assert.equal(hint.hidden, false);
      assert.equal(hint.style.display, '');
      assert.equal(slot(footer, 'tools') === tools, true);
      assert.equal(tools.outerHTML, toolsMarkup, 'typing does not change tool slots or widths');
      assert.equal(send.parentElement === actions, true);
      assert.equal(actions.className, actionClasses);
      assert.equal(send.hasAttribute('disabled'), !input.trim());
    }
  });
}

for (const sendByCtrlEnter of [false, true]) {
  test(`a spoken draft during a run shows queue help without growing the composer with Ctrl+Enter ${sendByCtrlEnter}`, async () => {
    await i18n.changeLanguage('en');
    const view = render(composer(composerProps({ input: 'spoken text', isLoading: true, sendByCtrlEnter })));
    const form = slot(view.container, '');
    const footer = slot(form, 'footer');
    const hint = view.getByText(english.input.hintText.queue);

    assert.equal(form.contains(hint), false, 'queue help must not add a row inside the composer');
    assert.equal(hint.parentElement === form.parentElement, true, 'queue help lives beside the form');
    assert.ok(hint.classList.contains('absolute'), 'queue help must not participate in layout height');
    assert.ok(hint.classList.contains('top-full'), 'queue help uses the existing bottom padding');
    if (!sendByCtrlEnter) {
      assert.equal(footer.nextElementSibling, null, 'default Enter mode keeps the form height unchanged');
    }
    assert.ok(within(footer).getByRole('button', { name: english.input.queue.sendNext }));
  });
}

test('pasted absolute paths offer the ordinary send or queue buttons, not Run command', async () => {
  await i18n.changeLanguage('en');
  const path = '/mnt/cache/downloads/shows/The Last Man on Earth (2015) S01-S04 (1080p AMZN WEB-DL x265 10bit EAC3 5.1 Celdra) [QxR]';
  const props = composerProps({ input: path });
  const view = render(composer(props));
  assert.ok(view.getByRole('button', { name: english.input.send }));
  assert.equal(view.queryByRole('button', { name: 'Run command' }), null);
  assert.equal(view.container.querySelector('[data-command-chip]'), null);

  view.rerender(composer({ ...props, isLoading: true }));
  assert.ok(view.getByRole('button', { name: english.input.queue.sendNext }));
  assert.ok(view.getByRole('button', { name: english.input.queue.steerNow }));
  assert.equal(view.queryByRole('button', { name: 'Run command' }), null);
});

test('model and permission slots retain bounded sizing as metadata loads beside a hidden hint', async () => {
  await i18n.changeLanguage('en');
  const props = composerProps({ input: 'Draft message' });
  const view = render(composer({
    ...props, modelPreset: 'default', modelOptions: [], modelPresetOptions: [], modelPresetsLoading: true, permissions: null,
  }));
  const tools = slot(view.container, 'tools');
  const model = within(tools).getByRole('button', { name: 'Model and reasoning settings' });
  const modelSlot = model.parentElement!;
  const permissionSlot = tools.children[3];
  const skills = within(tools).getByRole('button', { name: english.input.skills.label });

  assert.ok(modelSlot.classList.contains('w-fit'));
  assert.ok(modelSlot.classList.contains('max-w-full'), 'model slot must fit a narrow tools row');
  assert.ok(modelSlot.classList.contains('sm:max-w-56'));
  assert.equal(modelSlot.classList.contains('w-40'), false);
  assert.equal(modelSlot.classList.contains('sm:w-56'), false);
  assert.ok(modelSlot.classList.contains('shrink-0'));
  assert.ok(model.querySelector('.w-24'), 'loading model slot must keep a visible skeleton width');
  assert.ok(permissionSlot.classList.contains('w-28'));
  assert.ok(permissionSlot.classList.contains('shrink-0'));
  assert.equal(permissionSlot.getAttribute('aria-hidden'), 'true');
  assert.equal(model.hasAttribute('disabled'), true);

  view.rerender(composer({ ...props, modelPresetsLoading: false }));
  assert.equal(within(tools).getByRole('button', { name: 'Model and reasoning settings' }) === model, true);
  assert.equal(model.parentElement === modelSlot, true);
  assert.equal(model.hasAttribute('disabled'), false);
  const permissions = within(tools).getByRole('button', { name: 'Permission mode' }).parentElement!;
  assert.equal(tools.children[3] === permissions, true);
  assert.ok(permissions.classList.contains('w-28'));
  assert.ok(permissions.classList.contains('shrink-0'));
  assert.equal(within(tools).getByRole('button', { name: english.input.skills.label }) === skills, true);
});

test('Quick Chat keeps Stop usable alongside disabled Steer and promotes only local text drafts', async () => {
  await i18n.changeLanguage('en');
  const actions: string[] = [];
  const draft = { id: 'local', content: 'adjust the plan', images: [] };
  const props = composerProps({
    chatMode: true, isLoading: true,
    onAbortSession() { actions.push('stop'); },
    onSteer(_, id) { actions.push(id ?? 'composer'); },
    queuedDrafts: [draft, { ...draft, id: 'transfer', handingOff: true }, { ...draft, id: 'review', requiresReview: true }],
  });
  const view = render(composer(props));
  const [queued, steer] = view.getAllByRole('button', { name: english.input.queue.steerNow });
  assert.equal(steer.hasAttribute('disabled'), true);
  fireEvent.click(queued);
  fireEvent.click(view.getByRole('button', { name: `${english.input.stop} · Esc` }));
  view.rerender(composer({ ...props, input: 'new direction', queuedDrafts: [] }));
  fireEvent.click(view.getByRole('button', { name: english.input.queue.steerNow }));
  assert.deepEqual(actions, ['local', 'stop', 'composer']);
  view.rerender(composer({ ...props, input: 'new direction', queuedDrafts: [], composerFrozen: true }));
  assert.ok(view.getByRole('button', { name: english.input.queue.steerNow }).hasAttribute('disabled'));
  view.rerender(composer({ ...props, capabilities: { queue: false } }));
  assert.equal(view.queryByRole('button', { name: english.input.queue.steerNow }), null);
});

for (const sendByCtrlEnter of [false, true]) {
  test(`Send, Stop, Queue and Steer retain their native button roles with Ctrl+Enter ${sendByCtrlEnter}`, async () => {
    await i18n.changeLanguage('en');
    const props = composerProps({ sendByCtrlEnter });
    const view = render(composer(props));
    const form = slot(view.container, '');
    const footer = slot(form, 'footer');

    for (const state of [
      { isLoading: false, input: '', labels: [english.input.send] },
      { isLoading: false, input: 'Draft message', labels: [english.input.send] },
      { isLoading: true, input: '', labels: [english.input.queue.steerNow, `${english.input.stop} · Esc`] },
      { isLoading: true, input: 'Draft message', labels: [english.input.queue.steerNow, english.input.queue.sendNext, `${english.input.stop} · Esc`] },
      { isLoading: true, input: '/help', labels: [english.input.queue.steerNow, 'Run command', `${english.input.stop} · Esc`] },
      { isLoading: true, input: '/cost', labels: [english.input.queue.steerNow, 'Run command', `${english.input.stop} · Esc`] },
      { isLoading: true, input: '/compact', labels: [english.input.queue.steerNow, 'Run command', `${english.input.stop} · Esc`] },
      { isLoading: true, input: '/btw question', labels: [english.input.queue.steerNow, english.btw.title, `${english.input.stop} · Esc`] },
    ]) {
      view.rerender(composer({ ...props, isLoading: state.isLoading, input: state.input }));
      const actions = footer.lastElementChild as HTMLElement;
      const buttons = within(actions).getAllByRole('button');
      assert.deepEqual(buttons.map((button) => button.getAttribute('aria-label')), state.labels);
      assert.deepEqual(buttons.map((button) => button.getAttribute('type')), state.labels.map(() => state.isLoading ? 'button' : 'submit'));
      assert.deepEqual(buttons.map((button) => button.hasAttribute('disabled')),
        state.labels.map((_, index) => index === 0 && (!state.input || state.input.startsWith('/'))));

      if (sendByCtrlEnter) {
        const hint = within(form).getByText(english.input.hintText.ctrlEnter);
        assert.equal(hint.parentElement?.getAttribute('data-slot'), 'prompt-input', 'shortcut help must not consume action width either');
        assert.equal(footer.nextElementSibling === hint, true);
        assert.equal(hint.classList.contains(state.input.trim() ? 'opacity-0' : 'opacity-100'), true);
      } else {
        assert.equal(footer.nextElementSibling, null, 'default Enter mode keeps its existing idle appearance');
      }
    }
  });
}

test('long drafts can expand and collapse the same scrolling textarea without submitting', async () => {
  await i18n.changeLanguage('en');
  let sends = 0;
  const draft = '1. First item\n2. Second item\n3. Third item';
  const props = composerProps({ input: draft, isTextareaExpanded: true, onSubmit: () => { sends += 1; } });
  const view = render(composer(props));
  const form = slot(view.container, '');
  const textarea = slot(form, 'textarea') as HTMLTextAreaElement;
  assert.ok(form.classList.contains('max-h-[50dvh]'));
  assert.ok(textarea.classList.contains('overflow-y-auto'));
  assert.ok(textarea.classList.contains('overscroll-contain'));
  fireEvent.click(view.getByRole('button', { name: 'Expand editor' }));
  assert.ok(form.classList.contains('h-[80dvh]'));
  assert.equal(slot(form, 'textarea'), textarea);
  assert.equal(textarea.value, draft);
  assert.equal(view.getByRole('button', { name: 'Collapse editor' }).getAttribute('aria-expanded'), 'true');
  fireEvent.click(view.getByRole('button', { name: 'Collapse editor' }));
  assert.ok(form.classList.contains('max-h-[50dvh]'));
  assert.equal(slot(form, 'textarea'), textarea);
  assert.equal(textarea.value, draft);
  assert.equal(sends, 0);
  fireEvent.click(view.getByRole('button', { name: 'Expand editor' }));
  view.rerender(composer({ ...props, input: '', isTextareaExpanded: false }));
  assert.ok(form.classList.contains('max-h-[50dvh]'));
  assert.equal(view.queryByRole('button', { name: 'Expand editor' }), null);
  assert.equal(view.queryByRole('button', { name: 'Collapse editor' }), null);
});


test('pasted text blocks keep the textarea compact and enable paste-only sending', async () => {
  const removed: string[] = [];
  const view = render(composer(composerProps({
    input: '',
    pastedTextBlocks: [{ id: 'paste-1', text: 'log\n'.repeat(20) }],
    onRemovePastedText: (id) => { removed.push(id); },
  })));
  assert.ok(view.getByText(/Pasted text/));
  const editor = view.getByRole('button', { name: english.input.send });
  assert.equal(editor.hasAttribute('disabled'), false);
  fireEvent.click(view.getByRole('button', { name: 'Remove pasted text' }));
  assert.deepEqual(removed, ['paste-1']);
});


test('known slash commands are highlighted in the composer without changing the typed value', async () => {
  await i18n.changeLanguage('en');
  const props = composerProps({ input: '/compact focus on tests', recognizedCommands: [{ name: '/compact' }] });
  const view = render(composer(props));
  const chip = view.container.querySelector('[data-command-chip]');
  assert.equal(chip?.textContent, '/compact');
  assert.equal((view.container.querySelector('textarea') as HTMLTextAreaElement).value, props.input);
  view.rerender(composer({ ...props, input: '/compactx focus on tests' }));
  assert.equal(view.container.querySelector('[data-command-chip]'), null);
  view.rerender(composer({ ...props, input: '/btw quick question' }));
  assert.equal(view.container.querySelector('[data-command-chip]')?.textContent, '/btw');
});


test('GitHub draft previews retain the original editable URL and do not submit', () => {
  const input = 'Review https://github.com/websterwh/gajae-code-app/pull/67';
  const view = render(composer(composerProps({ input })));
  assert.equal((view.container.querySelector('textarea') as HTMLTextAreaElement).value, input);
  const badge = view.getByRole('link', { name: 'https://github.com/websterwh/gajae-code-app/pull/67' });
  assert.equal(badge.getAttribute('href'), 'https://github.com/websterwh/gajae-code-app/pull/67');
  assert.ok(badge.querySelector('svg'));
});

test('speech paints new words immediately in the mirror while keeping the real editable text', () => {
  const view = render(composer(composerProps({ input: 'before spoken after', voiceRange: { start: 7, end: 13, revision: 1 } })));
  assert.equal(view.getByPlaceholderText('Message Gajae Code').textContent, 'before spoken after');
  assert.equal(view.container.querySelector('[data-voice-words]')?.textContent, 'spoken');
  view.rerender(composer(composerProps({ input: 'before spoken words after', voiceRange: { start: 7, end: 19, revision: 2 } })));
  assert.equal(view.container.querySelector('[data-voice-words]')?.textContent, 'words');
});

test('the speech shortcut captures delivered browser keys and provides an alternate chord', async () => {
  const previousFetch = globalThis.fetch;
  const previousMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  let starts = 0;
  localStorage.setItem('uiPreferences', JSON.stringify({ voiceEnabled: true }));
  globalThis.fetch = (async () => new Response(JSON.stringify({ configured: true }))) as typeof fetch;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => { throw new Error('fixture permission denied'); } } });
  try {
    const view = render(composer(composerProps({ onVoiceTranscript() {}, onVoiceStart() { starts++; } })));
    await waitFor(() => assert.ok(view.getByRole('button', { name: english.voice.input })));
    const mic = view.getByRole('button', { name: english.voice.input });
    fireEvent.mouseEnter(mic.parentElement!);
    await waitFor(() => assert.ok(view.getByText('Ctrl+D', { exact: true })));
    fireEvent.mouseLeave(mic.parentElement!);
    // Availability renders the button before React installs the new global listener.
    await act(async () => {});
    for (const modifiers of [{ ctrlKey: true, shiftKey: true }, { metaKey: true, shiftKey: true }]) {
      const other = new KeyboardEvent('keydown', { key: 'd', ...modifiers, bubbles: true, cancelable: true });
      act(() => { window.dispatchEvent(other); });
      assert.equal(other.defaultPrevented, false);
      assert.equal(starts, 0);
    }
    assert.equal(view.getByRole('button', { name: english.voice.input }).getAttribute('aria-keyshortcuts'), 'Control+D Meta+D Alt+Shift+V');
    const primary = new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(primary); });
    assert.equal(primary.defaultPrevented, true);
    await waitFor(() => assert.equal(starts, 1));
    await act(async () => {});
    const mac = new KeyboardEvent('keydown', { key: 'd', metaKey: true, bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(mac); });
    assert.equal(mac.defaultPrevented, true);
    assert.equal(starts, 2);
    await act(async () => {});
    const alternate = new KeyboardEvent('keydown', { key: 'V', altKey: true, shiftKey: true, bubbles: true, cancelable: true });
    act(() => { window.dispatchEvent(alternate); });
    assert.equal(alternate.defaultPrevented, true);
    assert.equal(starts, 3);
  } finally {
    cleanup();
    globalThis.fetch = previousFetch;
    if (previousMedia) Object.defineProperty(navigator, 'mediaDevices', previousMedia);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  }
});

test('speech keys stay consumed while microphone permission is pending and while the key repeats', async () => {
  const previousFetch = globalThis.fetch;
  const previousMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  let rejectMicrophone!: (error: Error) => void;
  let starts = 0;
  localStorage.setItem('uiPreferences', JSON.stringify({ voiceEnabled: true }));
  globalThis.fetch = (async () => Response.json({ configured: true })) as typeof fetch;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: () => new Promise((_resolve, reject) => { rejectMicrophone = reject; }) } });
  try {
    const view = render(composer(composerProps({ onVoiceTranscript() {}, onVoiceStart() { starts++; } })));
    await waitFor(() => assert.ok(view.getByRole('button', { name: english.voice.input })));
    await act(async () => {});
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', ctrlKey: true, cancelable: true })); });
    await act(async () => {});
    for (const repeat of [false, true]) {
      const key = new KeyboardEvent('keydown', { code: 'KeyD', key: 'd', ctrlKey: true, repeat, cancelable: true });
      act(() => { window.dispatchEvent(key); });
      assert.equal(key.defaultPrevented, true);
    }
    assert.equal(starts, 1);
    await act(async () => { rejectMicrophone(new Error('fixture cancellation')); });
  } finally {
    cleanup(); globalThis.fetch = previousFetch;
    if (previousMedia) Object.defineProperty(navigator, 'mediaDevices', previousMedia);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  }
});

test('Enter finalizes active dictation once instead of submitting while capture continues', async () => {
  const previousFetch = globalThis.fetch;
  const previousMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  const previousRecorder = Object.getOwnPropertyDescriptor(globalThis, 'MediaRecorder');
  let trackStops = 0; let prematureSends = 0;
  const finals: Array<[string, boolean | undefined]> = [];
  class Recorder {
    static instances: Recorder[] = [];
    static isTypeSupported() { return true; }
    state = 'inactive'; mimeType = 'audio/webm'; stops = 0;
    ondataavailable: ((event: { data: Blob }) => void) | null = null;
    onstop: (() => void | Promise<void>) | null = null;
    onerror: (() => void) | null = null;
    constructor() { Recorder.instances.push(this); }
    start() { this.state = 'recording'; }
    stop() { this.stops++; this.state = 'inactive'; }
  }
  localStorage.setItem('uiPreferences', JSON.stringify({ voiceEnabled: true, voiceStreaming: false }));
  globalThis.fetch = (async () => Response.json({ configured: true, text: 'final spoken words' })) as typeof fetch;
  Object.defineProperty(globalThis, 'MediaRecorder', { configurable: true, value: Recorder });
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [{ stop() { trackStops++; } }] }) } });
  try {
    const view = render(composer(composerProps({ input: 'partial words', sendByCtrlEnter: false,
      onVoiceTranscript: (text, send) => { finals.push([text, send]); },
      onTextareaKeyDown: (event, beforeSubmit) => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); if (!beforeSubmit?.()) prematureSends++; } },
    })));
    const mic = await view.findByRole('button', { name: english.voice.input });
    fireEvent.click(mic);
    await waitFor(() => assert.equal(Recorder.instances[0]?.state, 'recording'));
    const recorder = Recorder.instances[0];
    const input = view.getByPlaceholderText('Message Gajae Code');
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
    assert.equal(recorder.stops, 0, 'newline does not stop recording');
    fireEvent.keyDown(input, { key: 'Enter' });
    assert.equal(recorder.stops, 1);
    fireEvent.keyDown(input, { key: 'Enter' });
    assert.equal(recorder.stops, 1, 'repeat send waits for the existing finalization');
    assert.equal(prematureSends, 0);
    await act(async () => {
      recorder.ondataavailable?.({ data: new Blob([new Uint8Array(1024)], { type: 'audio/webm' }) });
      await recorder.onstop?.();
    });
    assert.deepEqual(finals, [['final spoken words', true]]);
    assert.equal(trackStops, 1);
  } finally {
    cleanup(); globalThis.fetch = previousFetch;
    if (previousMedia) Object.defineProperty(navigator, 'mediaDevices', previousMedia); else Reflect.deleteProperty(navigator, 'mediaDevices');
    if (previousRecorder) Object.defineProperty(globalThis, 'MediaRecorder', previousRecorder); else Reflect.deleteProperty(globalThis, 'MediaRecorder');
  }
});
