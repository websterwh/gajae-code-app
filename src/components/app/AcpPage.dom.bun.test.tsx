import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import AcpPage from './AcpPage';
const originalFetch = globalThis.fetch;
afterEach(() => { cleanup(); globalThis.fetch = originalFetch; });

for (const nativeConfig of [true, false]) {
  test(`ACP renders one model control with ${nativeConfig ? 'native config options' : 'legacy model metadata'}`, async () => {
    const session = { id: 'qa-acp', agentId: 'antigravity-cli', cwd: '/qa', busy: false, remoteId: 'remote-qa', permissions: [], events: [], firstSeq: 1,
      configuration: {
        models: { currentModelId: 'legacy-high', availableModels: [{ modelId: 'legacy-high', name: 'Legacy high label' }] },
        ...(nativeConfig ? { configOptions: [{ id: 'model', category: 'model', type: 'select', name: 'Model', currentValue: 'native-model', options: [{ value: 'native-model', name: 'Native model' }] }] } : {}),
      },
    };
    globalThis.fetch = (async input => {
      const url = String(input);
      if (url.endsWith('/agents')) return Response.json({ agents: [{ id: 'antigravity-cli', name: 'Antigravity' }], root: '/qa' });
      if (url.endsWith('/workflows')) return Response.json({ workflows: [] });
      if (url.endsWith('/sessions')) return Response.json({ sessions: [session] });
      return Response.json(session);
    }) as typeof fetch;
    const view = render(<MemoryRouter><AcpPage workspace="/qa" /></MemoryRouter>);
    fireEvent.click(await view.findByRole('button', { name: 'antigravity-cli · /qa · Idle' }));
    await waitFor(() => assert.equal(view.getAllByRole('combobox', { name: 'Model' }).length, 1));
    assert.ok(view.getByRole('option', { name: nativeConfig ? 'Native model' : 'Legacy high label' }));
    if (nativeConfig) assert.equal(view.queryByRole('option', { name: 'Legacy high label' }), null);
  });
}
