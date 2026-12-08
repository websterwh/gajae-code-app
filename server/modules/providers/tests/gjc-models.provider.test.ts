import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  GjcProviderModels,
  parseModelProfileConfig,
  rewriteSelectorForProxy,
} from '@/modules/providers/list/gjc/gjc-models.provider.js';
import { GJC_BUILTIN_MODEL_PROFILES } from '@/modules/providers/list/gjc/gjc-builtin-model-profiles.js';

test('GJC model catalog merges built-in and custom profiles with custom overrides', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-profiles-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, 'models.yml'), `profiles:
  codex-medium:
    display_name: My Codex
    model_mapping:
      default: custom/codex
      planner: custom/planner
  personal:
    display_name: Personal
    model_mapping:
      default: custom/default
`, 'utf8');

  const catalog = await new GjcProviderModels(homeDir).getSupportedModels();
  const codex = catalog.OPTIONS.find((option) => option.value === 'profile:codex-medium');

  assert.equal(catalog.DEFAULT, 'default');
  assert.equal(catalog.OPTIONS.some((option) => option.value === 'profile:claude-opus'), true);
  assert.equal(catalog.OPTIONS.some((option) => option.value === 'profile:personal'), true);
  assert.equal(codex?.label, 'My Codex');
  assert.equal(codex?.roles?.default, 'custom/codex');
  assert.equal(catalog.OPTIONS.filter((option) => option.value === 'profile:codex-medium').length, 1);
});

test('a profile-name reference in config.yml resolves Current to real model selectors', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-config-ref-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, 'models.yml'), `profiles:
  personal:
    display_name: Personal
    model_mapping:
      default: custom/daily-driver
      planner: custom/planner
`, 'utf8');
  await writeFile(path.join(agentDir, 'config.yml'), `modelProfile:
  default: personal
configSchemaVersion: 1
`, 'utf8');

  const catalog = await new GjcProviderModels(homeDir).getSupportedModels();
  const current = catalog.OPTIONS.find((option) => option.value === 'default');

  // The profile name itself must never surface as a "model".
  assert.equal(current?.roles?.default, 'custom/daily-driver');
  assert.equal(current?.roles?.planner, 'custom/planner');
});

test('a direct selector in config.yml overrides the referenced profile role', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-config-mix-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, 'models.yml'), `profiles:
  personal:
    display_name: Personal
    model_mapping:
      default: custom/daily-driver
      critic: custom/critic
`, 'utf8');
  await writeFile(path.join(agentDir, 'config.yml'), `modelProfile:
  default: personal
  critic: custom/override-critic
`, 'utf8');

  const catalog = await new GjcProviderModels(homeDir).getSupportedModels();
  const current = catalog.OPTIONS.find((option) => option.value === 'default');

  assert.equal(current?.roles?.default, 'custom/daily-driver');
  assert.equal(current?.roles?.critic, 'custom/override-critic');
});

test('inline fallback sequences expose their primary selector without YAML brackets', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-config-fallbacks-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, 'config.yml'), `modelRoles:
  default: [glm-zcode53/glm-5.3:high, glm-zcode/glm-5.2:high]
task:
  agentModelOverrides:
    planner: ["glm-zcode53/glm-5.3:medium", "glm-zcode/glm-5.2:medium"]
    critic: ['glm-zcode53/glm-5.3:high', 'glm-zcode/glm-5.2:high']
`, 'utf8');
  await writeFile(path.join(agentDir, 'models.yml'), '', 'utf8');

  const catalog = await new GjcProviderModels(homeDir).getSupportedModels();
  const current = catalog.OPTIONS.find((option) => option.value === 'default');

  assert.deepEqual(current?.roles, {
    default: 'glm-zcode53/glm-5.3:high',
    planner: 'glm-zcode53/glm-5.3:medium',
    critic: 'glm-zcode53/glm-5.3:high',
  });
  assert.equal(JSON.stringify(current).includes(']'), false);
});

test('custom profile fallback sequences expose their primary selector', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-profile-fallbacks-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, 'models.yml'), `profiles:
  glm-fallback:
    display_name: GLM fallback
    model_mapping:
      default: [glm-zcode53/glm-5.3:high, glm-zcode/glm-5.2:high]
`, 'utf8');

  const catalog = await new GjcProviderModels(homeDir).getSupportedModels();
  const profile = catalog.OPTIONS.find((option) => option.value === 'profile:glm-fallback');

  assert.equal(profile?.roles?.default, 'glm-zcode53/glm-5.3:high');
});

test('every catalog option carries a group so clients can collapse the preset list', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-groups-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, 'models.yml'), `profiles:
  personal:
    display_name: Personal
    model_mapping:
      default: custom/default
`, 'utf8');

  const catalog = await new GjcProviderModels(homeDir).getSupportedModels();
  const ungrouped = catalog.OPTIONS.filter((option) => !option.group);

  // Only "Current" stays ungrouped; it is pinned above the collapsed groups.
  assert.deepEqual(ungrouped.map((option) => option.value), ['default']);
  assert.equal(catalog.OPTIONS.find((option) => option.value === 'profile:claude-opus')?.group, 'CLAUDE');
  assert.equal(catalog.OPTIONS.find((option) => option.value === 'profile:codex-eco')?.group, 'CODEX');
  assert.equal(catalog.OPTIONS.find((option) => option.value === 'profile:personal')?.group, 'CUSTOM');

  // A readable picker needs far fewer groups than presets.
  const groups = new Set(catalog.OPTIONS.map((option) => option.group).filter(Boolean));
  assert.ok(groups.size < catalog.OPTIONS.length / 2, 'groups must collapse the catalog meaningfully');
});

test('runtime model metadata carries each model supported reasoning efforts', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-efforts-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, 'config.yml'), `modelProfile:
  default: openai-codex/gpt-test
  planner: custom/no-reasoning
`, 'utf8');

  const catalog = await new GjcProviderModels(homeDir, async () => ({
    ok: true,
    result: {
      models: [
        {
          value: 'openai-codex/gpt-test',
          label: 'GPT Test',
          group: 'openai-codex',
          contextWindow: 200_000,
          effort: { default: 'high', values: [{ value: 'low' }, { value: 'high' }, { value: 'unsupported' }] },
        },
        {
          value: 'custom/no-reasoning',
          label: 'No reasoning',
          group: 'custom',
          effort: { values: [] },
        },
      ],
    },
  })).getSupportedModels();

  assert.deepEqual(catalog.MODELS, [
    {
      value: 'openai-codex/gpt-test',
      label: 'GPT Test',
      group: 'openai-codex',
      contextWindow: 200_000,
      effort: { default: 'high', values: [{ value: 'low' }, { value: 'high' }] },
    },
    {
      value: 'custom/no-reasoning',
      label: 'No reasoning',
      group: 'custom',
      effort: { values: [] },
    },
  ]);
});

test('runtime catalog exposes every model available to an active subscription', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-subscription-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, 'config.yml'), `modelRoles:
  default: openai-codex/gpt-5.6-sol:medium
`, 'utf8');

  const catalog = await new GjcProviderModels(homeDir, async () => ({
    ok: true,
    result: {
      models: [
        {
          value: 'cursor/gpt-5.6-sol-high',
          label: 'GPT-5.6 Sol',
          group: 'cursor',
          canonicalId: 'gpt-5.6-sol',
          effort: { default: 'high', values: [] },
        },
        {
          value: 'cursor/unreferenced-model',
          label: 'Unreferenced',
          group: 'cursor',
          canonicalId: 'unreferenced-model',
          effort: { values: [] },
        },
      ],
    },
  })).getSupportedModels();

  assert.deepEqual(catalog.MODELS?.map((model) => model.value), [
    'cursor/gpt-5.6-sol-high',
    'cursor/unreferenced-model',
    // Configured in config.yml; the runtime did not report it, but the user
    // asked for it, so the picker must still offer it.
    'openai-codex/gpt-5.6-sol:medium',
  ]);
  assert.equal(catalog.MODELS?.[0]?.effort?.default, 'high');
});

test('credential database WAL changes invalidate the model catalog revision', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-auth-revision-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  const configPath = path.join(agentDir, 'config.yml');
  const walPath = path.join(agentDir, 'agent.db-wal');
  await writeFile(configPath, '', 'utf8');
  await writeFile(walPath, '', 'utf8');
  await utimes(configPath, 10, 10);
  await utimes(walPath, 20, 20);

  const models = new GjcProviderModels(homeDir);
  assert.equal(await models.getCatalogRevision(), 20_000);
  await utimes(walPath, 30, 30);
  assert.equal(await models.getCatalogRevision(), 30_000);
});

test('the SQLite shared-memory index does not invalidate the model catalog revision', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-auth-shm-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  const configPath = path.join(agentDir, 'config.yml');
  const databasePath = path.join(agentDir, 'agent.db');
  const walPath = path.join(agentDir, 'agent.db-wal');
  const shmPath = path.join(agentDir, 'agent.db-shm');
  await Promise.all([
    writeFile(configPath, '', 'utf8'),
    writeFile(databasePath, '', 'utf8'),
    writeFile(walPath, '', 'utf8'),
    writeFile(shmPath, '', 'utf8'),
  ]);
  await utimes(configPath, 10, 10);
  await utimes(databasePath, 10, 10);
  await utimes(walPath, 20, 20);
  await utimes(shmPath, 40, 40);

  const models = new GjcProviderModels(homeDir);

  // A read moves the shared-memory index's mtime; that is not a credential
  // change and must not throw the warm catalog away.
  assert.equal(await models.getCatalogRevision(), 20_000);
  await utimes(shmPath, 50, 50);
  assert.equal(await models.getCatalogRevision(), 20_000);
  await utimes(walPath, 60, 60);
  assert.equal(await models.getCatalogRevision(), 60_000);
});

test('a runtime that answers with no available model reports an empty MODELS; an unreachable one reports none', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-availability-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, 'config.yml'), 'modelProfile:\n  default: openai-codex/gpt-test\n', 'utf8');

  // Nobody is signed in: the runtime answers, and its answer is "nothing".
  const signedOut = await new GjcProviderModels(homeDir, async () => ({ ok: true, result: { models: [] } })).getSupportedModels();
  assert.deepEqual(signedOut.MODELS, []);
  assert.ok(signedOut.OPTIONS.length > 0, 'the preset catalog still lists what could be chosen');

  // The worker is down: availability is unknown, not "none".
  const unreachable = await new GjcProviderModels(homeDir, async () => { throw new Error('worker unavailable'); }).getSupportedModels();
  assert.equal('MODELS' in unreachable, false);
  const rejected = await new GjcProviderModels(homeDir, async () => ({ ok: false, error: { code: 'model_catalog_failed' } })).getSupportedModels();
  assert.equal('MODELS' in rejected, false);
});

test('custom profiles with multiline fallback lists, comments, and custom providers in models.yml', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-custom-providers-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });
  await writeFile(path.join(agentDir, 'models.yml'), `providers:
  custom-proxy:
    baseUrl: https://proxy.example.com/v1
    models:
      - id: model-a
        name: Custom Model A
      - id: unreferenced-custom
        name: Unreferenced Custom Model
profiles:
# Commented out profile should not prematurely break parser
#   inactive:
#     model_mapping:
#       default: custom/inactive
  team-flow:
    model_mapping:
      default:
        - custom-proxy/model-a:high
        - custom-proxy/model-b:medium
      executor:
        - custom-proxy/model-a:max
`, 'utf8');

  const catalog = await new GjcProviderModels(homeDir, async () => ({
    ok: true,
    result: {
      models: [
        {
          value: 'custom-proxy/model-a',
          label: 'Custom Model A',
          group: 'custom-proxy',
          effort: { default: 'high', values: [{ value: 'high' }] },
        },
        {
          value: 'custom-proxy/model-b',
          label: 'Custom Model B',
          group: 'custom-proxy',
          effort: { default: 'medium', values: [{ value: 'medium' }] },
        },
        {
          value: 'custom-proxy/unreferenced-custom',
          label: 'Unreferenced Custom Model',
          group: 'custom-proxy',
          effort: { values: [] },
        },
        {
          value: 'unrelated/model',
          label: 'Unrelated',
          group: 'unrelated',
          effort: { values: [] },
        },
      ],
    },
  })).getSupportedModels();

  const teamFlow = catalog.OPTIONS.find((option) => option.value === 'profile:team-flow');
  assert.ok(teamFlow, 'team-flow preset should be parsed');
  assert.equal(teamFlow.label, 'Team Flow');
  assert.equal(teamFlow.group, 'CUSTOM');
  assert.equal(teamFlow.roles?.default, 'custom-proxy/model-a:high');
  assert.equal(teamFlow.roles?.executor, 'custom-proxy/model-a:max');

  // Runtime availability is authoritative: every authenticated provider model
  // remains selectable without requiring an entry in models.yml.
  const modelValues = catalog.MODELS?.map((m) => m.value) ?? [];
  assert.ok(modelValues.includes('custom-proxy/model-a'));
  assert.ok(modelValues.includes('custom-proxy/model-b'));
  assert.ok(modelValues.includes('custom-proxy/unreferenced-custom'));
  assert.ok(modelValues.includes('unrelated/model'));
});
test('parseModelProfileConfig parses proxyProvider and proxyMode correctly', () => {
  const yaml = `
lastChangelogVersion: 0.16.7
configSchemaVersion: 2
modelProfile:
  proxyProvider: test-proxy
  proxyMode: always
modelRoles:
  default: test-proxy/gemini-3.8-flash-tiered:high
`;
  const parsed = parseModelProfileConfig(yaml);
  assert.equal(parsed.proxyProvider, 'test-proxy');
  assert.equal(parsed.proxyMode, 'always');

  const fallbackYaml = `
modelProfile:
  proxyProvider: litellm
`;
  const fallbackParsed = parseModelProfileConfig(fallbackYaml);
  assert.equal(fallbackParsed.proxyProvider, 'litellm');
  assert.equal(fallbackParsed.proxyMode, 'fallback');

  const emptyParsed = parseModelProfileConfig('configSchemaVersion: 2\n');
  assert.equal(emptyParsed.proxyProvider, undefined);
  assert.equal(emptyParsed.proxyMode, 'fallback');
});

test('rewriteSelectorForProxy matches exact and flat proxy models while preserving suffixes', () => {
  const proxyModels = new Set(['gpt-5.6-luna', 'openai-codex/gpt-5.6-terra', 'claude-sonnet-5']);

  // Flat match
  assert.equal(
    rewriteSelectorForProxy('openai-codex/gpt-5.6-luna:medium', 'myproxy', proxyModels),
    'myproxy/gpt-5.6-luna:medium',
  );

  // Exact match with provider prefix in proxy model id
  assert.equal(
    rewriteSelectorForProxy('openai-codex/gpt-5.6-terra:low', 'myproxy', proxyModels),
    'myproxy/openai-codex/gpt-5.6-terra:low',
  );

  // Bare selector match
  assert.equal(
    rewriteSelectorForProxy('claude-sonnet-5:high', 'myproxy', proxyModels),
    'myproxy/claude-sonnet-5:high',
  );

  // Already targeting proxyProvider
  assert.equal(
    rewriteSelectorForProxy('myproxy/gpt-5.6-luna:medium', 'myproxy', proxyModels),
    'myproxy/gpt-5.6-luna:medium',
  );

  // Unmatched model remains untouched
  assert.equal(
    rewriteSelectorForProxy('unknown-provider/unknown-model:low', 'myproxy', proxyModels),
    'unknown-provider/unknown-model:low',
  );
});

// The separate SDK contract verifies that this generated catalog matches the
// installed runtime. These integration tests verify routing, not a particular
// generation of the model used by a preset.
function codexMediumProxyFixture() {
  const roles = GJC_BUILTIN_MODEL_PROFILES.find((profile) => profile.name === 'codex-medium')?.roles;
  assert.ok(roles, 'the codex-medium preset exists');
  const selectors = { default: roles.default, planner: roles.planner, executor: roles.executor };
  const proxy = (selector: string | undefined) => {
    assert.ok(typeof selector === 'string' && selector.startsWith('openai-codex/'), 'the preset uses a Codex selector');
    return 'test-proxy/' + selector.slice('openai-codex/'.length);
  };
  const modelIds = [...new Set(Object.values(selectors).map((selector) => proxy(selector).slice('test-proxy/'.length).split(':')[0]))];
  return { selectors, proxy, modelIds };
}

test('proxyProvider and proxyMode: always rewrites built-in preset role selectors to proxy models', async (t) => {
  const { selectors, proxy, modelIds } = codexMediumProxyFixture();
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-proxy-always-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });

  await writeFile(path.join(agentDir, 'config.yml'), `modelProfile:
  proxyProvider: test-proxy
  proxyMode: always
`, 'utf8');

  await writeFile(path.join(agentDir, 'models.yml'), `providers:
  test-proxy:
    baseUrl: https://proxy.example.com/v1
    api: openai-responses
    models:
      - id: gpt-6-luna
        name: Luna
${modelIds.map((id) => `      - id: ${id}\n        name: Sol`).join('\n')}
      - id: gpt-6-astra
        name: Astra
`, 'utf8');

  const catalog = await new GjcProviderModels(homeDir, async () => ({
    ok: true,
    result: {
      models: [
        { value: 'test-proxy/gpt-6-luna', label: 'Luna' },
        ...modelIds.map((id) => ({ value: `test-proxy/${id}`, label: 'Sol' })),
        { value: 'test-proxy/gpt-6-astra', label: 'Astra' },
      ],
    },
  })).getSupportedModels();

  const codexMedium = catalog.OPTIONS.find((option) => option.value === 'profile:codex-medium');
  assert.ok(codexMedium, 'codex-medium preset should exist');
  assert.equal(codexMedium.roles?.default, proxy(selectors.default));
  assert.equal(codexMedium.roles?.planner, proxy(selectors.planner));
  assert.equal(codexMedium.roles?.executor, proxy(selectors.executor));

  const lunamaxxing = catalog.OPTIONS.find((option) => option.value === 'profile:lunamaxxing');
  assert.ok(lunamaxxing, 'lunamaxxing preset should exist');
  assert.equal(lunamaxxing.roles?.default, 'test-proxy/gpt-6-luna:medium');
  assert.equal(lunamaxxing.roles?.planner, 'test-proxy/gpt-6-luna:max');

  // Proxy models should be retained in MODELS
  const modelValues = catalog.MODELS?.map((m) => m.value) ?? [];
  assert.ok(modelValues.includes('test-proxy/gpt-6-luna'));
  for (const id of modelIds) assert.ok(modelValues.includes(`test-proxy/${id}`));
  assert.ok(modelValues.includes('test-proxy/gpt-6-astra'));
});

test('Copilot Auto is offered first when the runtime exposes Copilot models', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-copilot-auto-catalog-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));

  const catalog = await new GjcProviderModels(homeDir, async () => ({
    ok: true,
    result: {
      models: [
        { value: 'github-copilot/gpt-5.6-luna', label: 'GPT-5.6 Luna', group: 'github-copilot', effort: { values: [] } },
        { value: 'anthropic/claude-sonnet-5', label: 'Claude Sonnet 5', group: 'anthropic', effort: { values: [] } },
      ],
    },
  })).getSupportedModels();

  assert.deepEqual(catalog.MODELS?.[0], {
    value: 'github-copilot/auto',
    label: 'Auto',
    group: 'github-copilot',
    effort: { values: [] },
  });
  assert.equal(catalog.MODELS?.filter((model) => model.value === 'github-copilot/auto').length, 1);
});

test('Copilot Auto is not offered when no Copilot model is available', async (t) => {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-copilot-auto-catalog-absent-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));

  const catalog = await new GjcProviderModels(homeDir, async () => ({
    ok: true,
    result: {
      models: [
        { value: 'anthropic/claude-sonnet-5', label: 'Claude Sonnet 5', group: 'anthropic', effort: { values: [] } },
      ],
    },
  })).getSupportedModels();

  assert.equal(catalog.MODELS?.some((model) => model.value === 'github-copilot/auto'), false);
});

test('proxyProvider with proxyMode: fallback preserves directly authenticated provider selectors', async (t) => {
  const { selectors, modelIds } = codexMediumProxyFixture();
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'gajae-model-proxy-fallback-'));
  t.after(() => rm(homeDir, { recursive: true, force: true }));
  const agentDir = path.join(homeDir, '.gjc', 'agent');
  await mkdir(agentDir, { recursive: true });

  await writeFile(path.join(agentDir, 'config.yml'), `modelProfile:
  proxyProvider: test-proxy
  proxyMode: fallback
`, 'utf8');

  await writeFile(path.join(agentDir, 'models.yml'), `providers:
  test-proxy:
    baseUrl: https://proxy.example.com/v1
    api: openai-responses
    models:
      - id: gpt-6-luna
        name: Luna
${modelIds.map((id) => `      - id: ${id}\n        name: Sol`).join('\n')}
      - id: gpt-6-astra
        name: Astra
`, 'utf8');

  // openai-codex is directly authenticated in runtime
  const catalog = await new GjcProviderModels(homeDir, async () => ({
    ok: true,
    result: {
      models: [
        { value: 'openai-codex/gpt-6-astra', label: 'Astra Direct' },
        { value: 'test-proxy/gpt-6-luna', label: 'Luna Proxy' },
      ],
    },
  })).getSupportedModels();

  const codexMedium = catalog.OPTIONS.find((option) => option.value === 'profile:codex-medium');
  assert.ok(codexMedium);
  // In fallback mode with openai-codex directly authenticated, openai-codex selectors should be preserved
  assert.equal(codexMedium.roles?.default, selectors.default);
});
