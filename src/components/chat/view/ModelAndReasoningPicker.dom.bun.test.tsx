import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { createElement, type ComponentProps } from 'react';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';

import '../../../i18n/config';
import { useEscapeToAbort } from '../hooks/useEscapeToAbort';

import ModelAndReasoningPicker, { RECENT_MODELS_STORAGE_KEY } from './ModelAndReasoningPicker';
import type { ReasoningEffort } from './reasoningEffort';

afterEach(() => { cleanup(); localStorage.removeItem(RECENT_MODELS_STORAGE_KEY); });

const searchName = 'Search providers and models';
type PickerProps = ComponentProps<typeof ModelAndReasoningPicker>;

function renderPicker(overrides: Partial<PickerProps> = {}) {
  return render(createElement(ModelAndReasoningPicker, {
    value: 'openai-codex/astra',
    presetOptions: [],
    modelOptions: [{
      value: 'openai-codex/astra',
      label: 'Astra',
      effort: { values: [{ value: 'xhigh' }] },
    }],
    onSelect() {},
    reasoningEffort: 'xhigh',
    onSelectReasoningEffort() {},
    ...overrides,
  }));
}

async function openPicker() {
  const selectedModels: string[] = [];
  const selectedEfforts: ReasoningEffort[] = [];
  const view = render(createElement(ModelAndReasoningPicker, {
    value: 'openai-codex/astra',
    presetOptions: [],
    modelOptions: [{
      value: 'openai-codex/astra',
      label: 'Astra',
      effort: { values: [{ value: 'xhigh' }] },
    }],
    onSelect: (modelId) => { selectedModels.push(modelId); },
    reasoningEffort: 'xhigh',
    onSelectReasoningEffort: (effort) => { selectedEfforts.push(effort); },
  }));
  const trigger = screen.getByRole('button', { name: 'Model and reasoning settings' });
  fireEvent.click(trigger);
  const search = screen.getByRole<HTMLInputElement>('textbox', { name: searchName });
  await waitFor(() => assert.equal(document.activeElement === search, true));
  return { ...view, trigger, search, selectedModels, selectedEfforts };
}

function assertDismissed(trigger: HTMLElement) {
  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(screen.queryByRole('textbox', { name: searchName }) === null, true);
  assert.equal(document.activeElement === trigger, true);
}

function AbortProbe({ canAbort, onAbort }: { canAbort: boolean; onAbort: () => void }) {
  useEscapeToAbort(canAbort, onAbort);
  return null;
}

test('short model labels size the trigger naturally without growing the model slot', () => {
  const view = renderPicker();
  const trigger = screen.getByRole('button', { name: 'Model and reasoning settings' });
  const root = trigger.parentElement!;
  const model = screen.getByText('Astra');
  const reasoning = screen.getByText('Extra high');

  assert.ok(root.classList.contains('w-fit'));
  assert.ok(root.classList.contains('max-w-full'));
  assert.ok(root.classList.contains('sm:max-w-56'));
  assert.ok(root.classList.contains('shrink-0'));
  assert.ok(trigger.classList.contains('w-fit'));
  assert.ok(trigger.classList.contains('max-w-full'));
  assert.ok(model.classList.contains('min-w-0'));
  assert.ok(model.classList.contains('truncate'));
  assert.equal(model.classList.contains('flex-1'), false);
  assert.ok(reasoning.classList.contains('shrink-0'));
  assert.ok(reasoning.classList.contains('whitespace-nowrap'));
  assert.match(trigger.textContent ?? '', /Astra.*·.*Extra high/);

  view.unmount();
});

test('long model labels retain ellipsis while reasoning stays readable', () => {
  const longLabel = 'Astra with an intentionally long model name for narrow panes';
  const view = renderPicker({
    value: 'openai-codex/long-astra',
    modelOptions: [{
      value: 'openai-codex/long-astra',
      label: longLabel,
      effort: { values: [{ value: 'xhigh' }] },
    }],
  });
  const trigger = screen.getByRole('button', { name: 'Model and reasoning settings' });
  const model = screen.getByText(longLabel);
  const reasoning = screen.getByText('Extra high');

  assert.ok(model.classList.contains('min-w-0'));
  assert.ok(model.classList.contains('truncate'));
  assert.equal(model.classList.contains('flex-1'), false);
  assert.ok(reasoning.classList.contains('shrink-0'));
  assert.ok(reasoning.classList.contains('whitespace-nowrap'));
  assert.match(trigger.textContent ?? '', /Extra high/);

  view.unmount();
});

test('loading keeps a visible fixed-width model skeleton in the content-sized trigger', () => {
  const view = renderPicker({
    value: 'default',
    modelOptions: [],
    loading: true,
  });
  const trigger = screen.getByRole('button', { name: 'Model and reasoning settings' });
  const skeleton = trigger.querySelector('span.bg-muted');

  assert.equal(trigger.getAttribute('aria-busy'), 'true');
  assert.equal(trigger.hasAttribute('disabled'), true);
  assert.ok(skeleton);
  assert.ok(skeleton.classList.contains('w-24'));
  assert.equal(skeleton.classList.contains('w-full'), false);

  view.unmount();
});

test('Escape from an empty search dismisses the portal, restores trigger focus, and allows reopening', async () => {
  const { trigger, search, selectedModels, selectedEfforts } = await openPicker();

  fireEvent.keyDown(search, { key: 'Escape' });

  assertDismissed(trigger);
  assert.deepEqual(selectedModels, []);
  assert.deepEqual(selectedEfforts, []);

  const closedEscape = createEvent.keyDown(trigger, { key: 'Escape' });
  fireEvent(trigger, closedEscape);
  assert.equal(closedEscape.defaultPrevented, false, 'the closed picker releases Escape');

  fireEvent.click(trigger);
  const reopenedSearch = screen.getByRole('textbox', { name: searchName });
  await waitFor(() => assert.equal(document.activeElement === reopenedSearch, true));
  fireEvent.keyDown(reopenedSearch, { key: 'Escape' });
  assertDismissed(trigger);
});

for (const query of ['astra', 'no-such-model']) {
  test(`Escape first clears the search "${query}" without dismissing, then dismisses on the next press`, async () => {
    const { trigger, search } = await openPicker();
    fireEvent.change(search, { target: { value: query } });
    assert.equal(search.value, query);

    fireEvent.keyDown(search, { key: 'Escape' });

    assert.equal(search.value, '');
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(document.activeElement === search, true);
    assert.equal(screen.queryByRole('option', { name: 'Astra' }) !== null, true);

    fireEvent.keyDown(search, { key: 'Escape' });
    assertDismissed(trigger);
  });
}

for (const optionName of ['ChatGPT', 'Astra', 'Extra high']) {
  test(`Escape from the focused "${optionName}" option dismisses and restores trigger focus`, async () => {
    const { trigger, selectedModels, selectedEfforts } = await openPicker();
    const option = screen.getByRole('option', { name: optionName });
    option.focus();
    assert.equal(document.activeElement === option, true);

    fireEvent.keyDown(option, { key: 'Escape' });

    assertDismissed(trigger);
    assert.deepEqual(selectedModels, []);
    assert.deepEqual(selectedEfforts, []);
  });
}

test('Escape outside the search restores trigger focus even when the filter has no matches', async () => {
  const { trigger, search } = await openPicker();
  fireEvent.change(search, { target: { value: 'no-such-model' } });
  assert.equal(trigger.hasAttribute('disabled'), false);
  const defaultOption = screen.getByRole('button', { name: /Keep current configuration/ });
  defaultOption.focus();
  assert.equal(document.activeElement === defaultOption, true);

  fireEvent.keyDown(defaultOption, { key: 'Escape' });

  assert.equal(trigger.hasAttribute('disabled'), false);
  assertDismissed(trigger);
});

for (const query of ['', 'astra']) {
  test(`an already-prevented Escape leaves the picker and search "${query}" alone`, async () => {
    const { trigger, search } = await openPicker();
    fireEvent.change(search, { target: { value: query } });
    const escape = createEvent.keyDown(search, { key: 'Escape' });
    escape.preventDefault();

    fireEvent(search, escape);

    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(search.value, query);
    assert.equal(document.activeElement === search, true);
  });

  test(`global Stop owns Escape with search "${query}" until the run is no longer stoppable`, async () => {
    const { trigger, search } = await openPicker();
    fireEvent.change(search, { target: { value: query } });
    let aborts = 0;
    const onAbort = () => { aborts++; };
    // Register the real capture listener after the popup's bubble listener.
    const abortView = render(createElement(AbortProbe, { canAbort: true, onAbort }));
    const escape = createEvent.keyDown(search, { key: 'Escape' });

    fireEvent(search, escape);

    assert.equal(aborts, 1);
    assert.equal(escape.defaultPrevented, true);
    assert.equal(trigger.getAttribute('aria-expanded'), 'true');
    assert.equal(search.value, query);
    assert.equal(document.activeElement === search, true);

    abortView.rerender(createElement(AbortProbe, { canAbort: false, onAbort }));
    if (query) {
      fireEvent.keyDown(search, { key: 'Escape' });
      assert.equal(search.value, '');
      assert.equal(trigger.getAttribute('aria-expanded'), 'true');
      assert.equal(document.activeElement === search, true);
    }
    fireEvent.keyDown(search, { key: 'Escape' });
    assertDismissed(trigger);
    assert.equal(aborts, 1);
  });
}

test('closing the picker hands the keyboard back to the chat composer', async () => {
  render(createElement('div', { 'data-composer-root': '' }, createElement('textarea', { 'aria-label': 'Composer' })));
  const { trigger, search } = await openPicker();
  fireEvent.change(search, { target: { value: 'astra' } });

  fireEvent.keyDown(search, { key: 'Escape' });
  fireEvent.keyDown(search, { key: 'Escape' });

  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(document.activeElement, screen.getByLabelText('Composer'));
});

test('other keys leave the popup open and outside clicks dismiss without stealing focus', async () => {
  const { trigger, search } = await openPicker();
  fireEvent.keyDown(search, { key: 'ArrowDown' });
  assert.equal(trigger.getAttribute('aria-expanded'), 'true');

  render(createElement('button', null, 'Outside'));
  const outside = screen.getByRole('button', { name: 'Outside' });
  outside.focus();
  fireEvent.mouseDown(outside);

  assert.equal(trigger.getAttribute('aria-expanded'), 'false');
  assert.equal(screen.queryByRole('textbox', { name: searchName }) === null, true);
  assert.equal(document.activeElement === outside, true);
});

test('search spans all providers until a provider is explicitly chosen', async () => {
  const view = renderPicker({ value: 'openai-codex/astra', modelOptions: [
    { value: 'openai-codex/astra', label: 'Astra' },
    { value: 'openrouter/vendor/astra', label: 'Astra router' },
  ] });
  fireEvent.click(view.getByRole('button', { name: 'Model and reasoning settings' }));
  const search = view.getByRole('textbox', { name: searchName });
  fireEvent.change(search, { target: { value: 'astra' } });
  let results = view.getByRole('listbox', { name: 'Conversation model' });
  assert.equal(results.querySelectorAll('[role="option"]').length, 2);
  fireEvent.change(search, { target: { value: '' } });
  fireEvent.click(view.getByRole('listbox', { name: 'Provider' }).querySelector('[role="option"]:last-of-type')!);
  fireEvent.change(search, { target: { value: 'astra' } });
  results = view.getByRole('listbox', { name: 'Conversation model' });
  assert.equal(results.querySelector('[role="option"]')?.getAttribute('title'), 'openrouter/vendor/astra');
  assert.equal(results.querySelectorAll('[role="option"]').length, 1);
});


test('ACP agent choices use a separate launch handler and respect provider search', async () => {
  const native: string[] = []; const agents: string[] = [];
  renderPicker({ acpAgents: [{ id: 'antigravity-cli', name: 'Antigravity CLI' }], onSelect: value => { native.push(value); }, onSelectAcpAgent: id => { agents.push(id); } });
  fireEvent.click(screen.getByRole('button', { name: 'Model and reasoning settings' }));
  fireEvent.click(screen.getByRole('option', { name: 'ACP' }));
  fireEvent.change(screen.getByRole('textbox', { name: searchName }), { target: { value: 'antigravity' } });
  assert.equal(screen.queryByRole('option', { name: 'Astra' }), null);
  fireEvent.click(screen.getByRole('option', { name: /Antigravity CLI/ }));
  await waitFor(() => assert.deepEqual(agents, ['antigravity-cli']));
  assert.deepEqual(native, [], 'ACP selections must never be stored as SDK model ids');
});


test('a model picker near the top opens below its trigger so choices are not clipped', () => {
  renderPicker();
  const trigger = screen.getByRole('button', { name: 'Model and reasoning settings' });
  trigger.parentElement!.getBoundingClientRect = () => ({ top: 20, bottom: 52, left: 12, right: 180, width: 168, height: 32, x: 12, y: 20, toJSON() {} });
  fireEvent.click(trigger);
  const popup = screen.getByRole('textbox', { name: searchName }).closest('.fixed') as HTMLElement;
  assert.equal(popup.style.top, '60px');
  assert.equal(popup.style.bottom, '');
  assert.ok(Number.parseFloat(popup.style.maxHeight) > 100);
});


test('existing-chat picker cannot launch ACP when no new-chat handler is provided', () => {
  renderPicker({ acpAgents: [{ id: 'antigravity-cli', name: 'Antigravity CLI' }] });
  fireEvent.click(screen.getByRole('button', { name: 'Model and reasoning settings' }));
  assert.equal(screen.queryByRole('option', { name: 'ACP' }), null);
  assert.equal(screen.queryByText('New agent chat'), null);
});

test('a narrow new-chat composer opens its model picker above just like an existing chat', () => {
  const previousWidth = window.innerWidth;
  const previousHeight = window.innerHeight;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 640 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 560 });
  try {
    renderPicker({ value: 'default' });
    const trigger = screen.getByRole('button', { name: 'Model and reasoning settings' });
    const anchor = trigger.parentElement!;
    let top = 245;
    anchor.getBoundingClientRect = () => ({ top, bottom: top + 32, left: 12, right: 180, width: 168, height: 32, x: 12, y: top, toJSON() {} });
    fireEvent.click(trigger);
    const menu = screen.getByRole('textbox', { name: searchName }).closest('.fixed') as HTMLElement;
    assert.equal(menu.style.top, '');
    assert.equal(menu.style.bottom, '323px');
    assert.equal(menu.style.maxHeight, '229px');
    // The same viewport with an established conversation's lower composer.
    fireEvent.click(trigger);
    top = 480;
    fireEvent.click(trigger);
    const existingMenu = screen.getByRole('textbox', { name: searchName }).closest('.fixed') as HTMLElement;
    assert.equal(existingMenu.style.top, '');
    assert.equal(existingMenu.style.bottom, '88px');
    assert.equal(existingMenu.style.maxHeight, '464px');
  } finally {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: previousWidth });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: previousHeight });
  }
});

test('a short viewport keeps the picker above if below has even less space', () => {
  const previousHeight = window.innerHeight;
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 260 });
  try {
    renderPicker();
    const trigger = screen.getByRole('button', { name: 'Model and reasoning settings' });
    trigger.parentElement!.getBoundingClientRect = () => ({ top: 145, bottom: 177, left: 12, right: 180, width: 168, height: 32, x: 12, y: 145, toJSON() {} });
    fireEvent.click(trigger);
    const menu = screen.getByRole('textbox', { name: searchName }).closest('.fixed') as HTMLElement;
    assert.equal(menu.style.top, '');
    assert.equal(menu.style.bottom, '123px');
    assert.equal(menu.style.maxHeight, '129px');
  } finally {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: previousHeight });
  }
});


test('Recent remembers successful model picks across picker remounts, newest first, without duplicates', async () => {
  const catalog = [{ value: 'openai-codex/astra', label: 'Astra' }, { value: 'anthropic/opus', label: 'Opus' }];
  const selected: string[] = [];
  const props = { value: 'default', modelOptions: catalog, onSelect: (id: string) => { selected.push(id); } };
  const trigger = () => screen.getByRole('button', { name: 'Model and reasoning settings' });
  const open = () => fireEvent.click(trigger());
  const pick = async (id: string) => {
    const option = screen.getByRole('listbox', { name: 'Conversation model' }).querySelector<HTMLButtonElement>(`[title="${id}"]`);
    assert.ok(option, `missing model ${id}`);
    // Flush the async selection and its close effect in one React act. Polling
    // role queries during the portal teardown is slow in Happy DOM, and an
    // assertion comparing a live element with null can serialize its whole DOM.
    await act(async () => { fireEvent.click(option); });
    assert.equal(trigger().getAttribute('aria-expanded'), 'false');
  };
  const view = renderPicker(props);
  open();
  fireEvent.click(screen.getByRole('option', { name: 'Recent' }));
  assert.ok(screen.getByText('No recent models yet'));
  fireEvent.click(screen.getByRole('option', { name: 'ChatGPT' }));
  await pick('openai-codex/astra');
  open();
  fireEvent.click(screen.getByRole('option', { name: 'Anthropic' }));
  await pick('anthropic/opus');
  view.unmount();
  renderPicker(props);
  open();
  fireEvent.click(screen.getByRole('option', { name: 'Recent' }));
  const list = screen.getByRole('listbox', { name: 'Conversation model' });
  const ids = () => Array.from(list.querySelectorAll('[role="option"]')).map(el => el.getAttribute('title'));
  assert.deepEqual(ids(), ['anthropic/opus', 'openai-codex/astra']);
  fireEvent.change(screen.getByRole('textbox', { name: searchName }), { target: { value: 'chatgpt astra' } });
  assert.deepEqual(ids(), ['openai-codex/astra']);
  await pick('openai-codex/astra');
  assert.deepEqual(JSON.parse(localStorage.getItem(RECENT_MODELS_STORAGE_KEY) ?? '[]'), ['openai-codex/astra', 'anthropic/opus']);
  assert.deepEqual(selected, ['openai-codex/astra', 'anthropic/opus', 'openai-codex/astra']);
});
