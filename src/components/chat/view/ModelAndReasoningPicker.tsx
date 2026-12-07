import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, ChevronRight, Loader2, Search } from 'lucide-react';

import { useAnchoredPopup } from '../../../hooks/useAnchoredPopup';
import { focusSearchInputSafely } from '../../../hooks/useDeviceSettings';
import { focusComposerTextarea } from '../utils/composerAutoFocus';
import { isModelSelectionReference, primaryModelSelector } from '../../../../shared/model-selectors';
import { cn } from '../../../utils/cn';
import { showErrorToast } from '../../../stores/useToastStore';
import type { ProviderModelOption } from '../../../types/app';

import {
  isReasoningEffort,
  REASONING_EFFORT_LABELS,
  REASONING_EFFORT_OPTIONS,
  type ReasoningEffort,
} from './reasoningEffort';

const DEFAULT_MODEL_VALUE = 'default';
const RECENT_PROVIDER = ':recent';
export const RECENT_MODELS_STORAGE_KEY = 'gajae.recent-models.v1';
const RECENT_MODELS_LIMIT = 12;

type ModelAndReasoningPickerProps = {
  /** Session-scoped selection: raw model id, `profile:*` preset, or `default`. */
  value: string;
  /** Model the session runtime last reported; wins for display when present. */
  currentModel?: string;
  /** Preset catalog used to resolve the current/default display label. */
  presetOptions: ProviderModelOption[];
  /** Runtime model metadata, including the exact efforts GJC exposes per model. */
  modelOptions: ProviderModelOption[];
  /**
   * Whether `modelOptions` is the runtime's answer (true, even when empty:
   * nobody signed in) or missing because the runtime could not be asked. Only
   * a known answer dims the models it does not list.
   */
  availabilityKnown?: boolean;
  loading?: boolean;
  onSelect: (modelId: string) => Promise<unknown> | unknown;
  showReasoning?: boolean;
  allowDefault?: boolean;
  acpAgents?: { id: string; name: string }[];
  onSelectAcpAgent?: (agentId: string) => Promise<unknown> | unknown;
  reasoningEffort: ReasoningEffort;
  onSelectReasoningEffort: (value: ReasoningEffort) => void;
};

const compactModel = (modelId: string): string => modelId.split('/').pop() ?? modelId;

export const modelDisplayLabel = (
  modelId: string | undefined,
  modelOptions: ProviderModelOption[],
): string | undefined => {
  if (!modelId) return undefined;
  return modelOptions.find((option) => option.value === modelId)?.label || compactModel(modelId);
};

export const providerOf = (modelId: string): string => (
  modelId.includes('/') ? modelId.slice(0, modelId.indexOf('/')) : ''
);

/**
 * Preset role selectors read `provider/model:effort`. Reasoning is chosen by
 * the second step of this picker, so the model list must offer only the base
 * model id — otherwise every effort variant shows up as its own "model".
 */
export const stripEffortSuffix = (selector: string): string =>
  (primaryModelSelector(selector) ?? '')
    .replace(/:(?:off|minimal|low|medium|high|xhigh|max)$/, '');

/** Display order requested for provider groups; unlisted providers follow alphabetically. */
const PROVIDER_ORDER = ['openai-codex', 'cursor', 'anthropic', 'kimi-code', 'zai', 'xai', 'grok-build'];

const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  acp: 'ACP',
  'openai-codex': 'ChatGPT',
  cursor: 'Cursor',
  anthropic: 'Anthropic',
  'kimi-code': 'Kimi Code',
  zai: 'Z.AI',
  xai: 'xAI',
  'grok-build': 'Grok Build',
  'alibaba-token-plan': 'Alibaba Coding Plan',
  'glm-zcode': 'GLM Coding Plan',
};

export const providerDisplayLabel = (provider: string): string =>
  PROVIDER_LABELS[provider] ?? provider
    .split('-')
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join(' ');

const providerRank = (provider: string): number => {
  const index = PROVIDER_ORDER.indexOf(provider);
  return index === -1 ? PROVIDER_ORDER.length : index;
};

export type SessionModelChoice = { value: string; label: string; available: boolean };
export type SessionModelGroup = { group: string; available: boolean; models: SessionModelChoice[] };

/**
 * Every model the presets name, grouped by provider, with the runtime's word
 * on which of them can run with the stored subscriptions. Once the runtime
 * answers, it is authoritative: only its usable model rows are shown. When
 * the runtime could not be asked (`availabilityKnown` false: no `MODELS`,
 * worker startup failure, stale cache), preset selectors keep the picker
 * usable.
 */
export function deriveSessionModelOptions(
  modelOptions: ProviderModelOption[],
  presetOptions: ProviderModelOption[] = [],
  availabilityKnown = false,
): SessionModelGroup[] {
  const seen = new Map<string, SessionModelChoice>();
  for (const option of modelOptions) {
    const model = stripEffortSuffix(option.value.trim());
    if (model.includes('/') && !seen.has(model)) seen.set(model, { value: model, label: option.label || compactModel(model), available: true });
  }
  for (const option of presetOptions) {
    for (const selector of Object.values(option.roles ?? {})) {
      // A model selector always reads provider/model; anything else (e.g. a
      // profile name leaking out of config.yml) is not a selectable model.
      if (typeof selector !== 'string') continue;
      const model = stripEffortSuffix(selector.trim());
      if (!availabilityKnown && model.includes('/') && !seen.has(model)) {
        seen.set(model, { value: model, label: compactModel(model), available: true });
      }
    }
  }
  const groups = new Map<string, SessionModelChoice[]>();
  for (const model of [...seen.values()].sort((left, right) => left.label.localeCompare(right.label))) {
    const group = providerOf(model.value) || 'other';
    const bucket = groups.get(group);
    if (bucket) bucket.push(model);
    else groups.set(group, [model]);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => providerRank(left) - providerRank(right) || left.localeCompare(right))
    .map(([group, models]) => ({ group, available: models.some((model) => model.available), models }));
}

/**
 * Narrows the provider/model groups to a query. A provider whose name matches
 * keeps every model; otherwise a group keeps the models whose label or id
 * match. Groups left with nothing disappear, so the provider column is the
 * list of places where something matched.
 */
/** Case-insensitive subsequence match, so "antigrav" finds "antigravity". */
const fuzzyIncludes = (haystack: string, needle: string): boolean => {
  let cursor = 0;
  for (const character of needle) {
    const found = haystack.indexOf(character, cursor);
    if (found === -1) return false;
    cursor = found + 1;
  }
  return true;
};

/**
 * Every whitespace-separated word must match one field, which is what lets
 * "antigrav 3.8" find "google-antigravity/gemini-3.8-flash": the provider
 * answers one word and the model label the other. Matching each word against a
 * single field rather than their concatenation keeps a word from being spelled
 * out across unrelated text. Nothing is hard-coded per provider.
 */
const matchesEveryWord = (fields: readonly string[], words: readonly string[]): boolean => {
  const lowered = fields.map((field) => field.toLowerCase());
  return words.every((word) => lowered.some((field) => fuzzyIncludes(field, word)));
};

export function filterSessionModelGroups(groups: SessionModelGroup[], query: string): SessionModelGroup[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return groups;
  return groups.flatMap((group) => {
    const provider = [providerDisplayLabel(group.group), group.group];
    if (matchesEveryWord(provider, words)) return [group];
    const models = group.models.filter((model) => matchesEveryWord([...provider, model.label, model.value], words));
    return models.length ? [{ ...group, models }] : [];
  });
}

/** Bounded MRU history; only concrete native model ids are eligible. */
export function normalizeRecentModels(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return [...new Set(input.filter((id): id is string => typeof id === 'string' && id.length <= 512)
    .map(stripEffortSuffix).filter(id => id.includes('/') && !id.startsWith('acp/') && !isModelSelectionReference(id)))].slice(0, RECENT_MODELS_LIMIT);
}

function readRecentModels(): string[] {
  try { return normalizeRecentModels(JSON.parse(localStorage.getItem(RECENT_MODELS_STORAGE_KEY) ?? '[]')); }
  catch { return []; }
}

export function recentModelChoices(groups: SessionModelGroup[], recent: string[], query = ''): SessionModelChoice[] {
  const available = new Map(groups.flatMap(group => group.models.filter(model => model.available).map(model => [model.value, model] as const)));
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return normalizeRecentModels(recent).flatMap(id => {
    const model = available.get(id);
    return model && matchesEveryWord([model.label, model.value, providerDisplayLabel(providerOf(id))], words) ? [model] : [];
  });
}

/**
 * Resolves which model id the trigger button should display: the live session
 * report wins, then an explicit raw selection, then the default-role model of
 * the selected (or current) preset.
 *
 * `currentModel` may arrive carrying a session pin instead of a runtime
 * report; when that pin is itself a selection reference (`default`,
 * `profile:name`) it is not a model id and must resolve through the preset
 * catalog below rather than be displayed verbatim.
 */
export function resolveDisplayModel(
  value: string,
  currentModel: string | undefined,
  presetOptions: ProviderModelOption[],
): string | undefined {
  const live = currentModel?.trim();
  if (live && !isModelSelectionReference(live)) return stripEffortSuffix(live);
  if (value && value !== DEFAULT_MODEL_VALUE && !value.startsWith('profile:')) return value;
  const preset = presetOptions.find((option) => option.value === value)
    ?? presetOptions.find((option) => option.value === DEFAULT_MODEL_VALUE);
  const role = preset?.roles?.default;
  if (!role) return undefined;
  if (role.includes('/')) return stripEffortSuffix(role);
  // A profile-name reference (no provider prefix): resolve one level through
  // the referenced preset's own default role.
  const referenced = presetOptions.find((option) => option.value === `profile:${role}`)?.roles?.default;
  return referenced?.includes('/') ? stripEffortSuffix(referenced) : undefined;
}

export function reasoningOptionsForModel(
  modelId: string | undefined,
  modelOptions: ProviderModelOption[],
): ReasoningEffort[] {
  if (!modelId) return [];
  const model = modelOptions.find((option) => option.value === modelId);
  const supported = model?.effort?.values
    .map((option) => option.value)
    .filter((value): value is ReasoningEffort =>
      value !== 'default' && value !== 'off' && isReasoningEffort(value),
    ) ?? [];
  return supported.length > 0 ? ['default', 'off', ...new Set(supported)] : [];
}

export function displayedReasoningEffort(
  selected: ReasoningEffort,
  modelId: string | undefined,
  modelOptions: ProviderModelOption[],
): ReasoningEffort {
  if (selected !== 'default') return selected;
  const runtimeDefault = modelOptions.find((option) => option.value === modelId)?.effort?.default;
  return runtimeDefault && isReasoningEffort(runtimeDefault)
    ? runtimeDefault
    : selected;
}

export async function persistChosenModel(
  modelId: string,
  currentValue: string,
  onSelect: (modelId: string) => Promise<unknown> | unknown,
): Promise<void> {
  if (modelId !== currentValue) await onSelect(modelId);
}

/** `w-lg`, the popup's width, for clamping it to the viewport. */
const POPUP_WIDTH = 512;

/**
 * One composer control for the two settings that define the next answer:
 * the session's chat model and its reasoning effort. The popup is a cascading
 * provider → model → reasoning panel: picking a provider only navigates,
 * picking a model persists it immediately, and picking a reasoning level
 * finishes the flow. The separate preset control still owns the full
 * multi-role agent configuration.
 */
export default function ModelAndReasoningPicker({
  value,
  currentModel,
  presetOptions,
  modelOptions,
  availabilityKnown = false,
  loading = false,
  onSelect,
  showReasoning = true,
  allowDefault = true,
  acpAgents = [],
  onSelectAcpAgent,
  reasoningEffort,
  onSelectReasoningEffort,
}: ModelAndReasoningPickerProps) {
  const { t } = useTranslation('chat');
  const [open, setOpen] = useState(false);
  const [selecting, setSelecting] = useState(false);
  /** Provider column navigation; null follows the currently selected model. */
  const [activeProvider, setActiveProvider] = useState<string | null>(null);
  /** Model whose reasoning levels the third column offers. */
  const [activeModel, setActiveModel] = useState<string | null>(null);
  const [recent, setRecent] = useState(readRecentModels);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);
  const openedOnce = useRef(false);
  const [query, setQuery] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  /**
   * The model picked here, shown until the session reports it back.
   *
   * The live session report outranks every fallback in `resolveDisplayModel`,
   * and that report only moves once the next turn starts - so right after a
   * click the trigger kept naming the previous model while the choice had in
   * fact been saved (a new conversation showed it). The choice is local to
   * this control, so it cannot leak onto another session's trigger.
   */
  const [chosenModel, setChosenModel] = useState<string | null>(null);

  const allGroups = useMemo(
    () => deriveSessionModelOptions([...modelOptions, ...(onSelectAcpAgent ? acpAgents.map(agent => ({ value: 'acp/' + encodeURIComponent(agent.id), label: agent.name })) : [])], presetOptions, availabilityKnown),
    [modelOptions, presetOptions, availabilityKnown, acpAgents, onSelectAcpAgent],
  );
  const groups = useMemo(() => {
    const matches = filterSessionModelGroups(allGroups, query);
    return activeProvider && activeProvider !== RECENT_PROVIDER && query.trim() ? matches.filter(group => group.group === activeProvider) : matches;
  }, [allGroups, query, activeProvider]);
  const displayModel = chosenModel
    ? resolveDisplayModel(chosenModel, undefined, presetOptions)
    : resolveDisplayModel(value, currentModel, presetOptions);
  const displayModelLabel = modelDisplayLabel(displayModel, modelOptions);
  const isRawSelection = value !== DEFAULT_MODEL_VALUE && !value.startsWith('profile:');
  const displayedEffort = displayedReasoningEffort(reasoningEffort, displayModel, modelOptions);
  const reasoningLabel = REASONING_EFFORT_LABELS[displayedEffort];

  /** Model id the check mark in the model column belongs to. */
  const selectedModelId = isRawSelection ? stripEffortSuffix(value) : displayModel;
  const selectedProvider = selectedModelId ? providerOf(selectedModelId) : null;
  const shownProvider = (activeProvider && groups.some(group => group.group === activeProvider) ? activeProvider : null)
    ?? (selectedProvider && groups.some((entry) => entry.group === selectedProvider)
      ? selectedProvider
      : groups[0]?.group ?? null);
  const browsingRecent = activeProvider === RECENT_PROVIDER;
  const recentModels = useMemo(() => recentModelChoices(allGroups, recent, query), [allGroups, recent, query]);
  const shownModels = browsingRecent ? recentModels : query.trim() ? groups.flatMap(group => group.models) : groups.find((entry) => entry.group === shownProvider)?.models ?? [];
  const noMatches = !browsingRecent && groups.length === 0;
  const reasoningModelId = activeModel === DEFAULT_MODEL_VALUE
    ? displayModel
    : activeModel ?? selectedModelId;
  const reasoningOptions = reasoningOptionsForModel(reasoningModelId ?? undefined, modelOptions);

  const popupPosition = useAnchoredPopup({
    open,
    onClose: (reason) => {
      if (reason === 'escape') {
        // Clear the filter before restoring focus: no matches disables the trigger.
        returnFocus.current = true;
        setQuery('');
      }
      setOpen(false);
    },
    anchorRef: rootRef,
    popupRef,
    width: POPUP_WIDTH,
    // A short, scrollable picker above a centered new-chat composer is
    // preferable to flipping beneath it merely because its full height cannot fit.
    flipBelowUnder: 160,
  });

  // Once the session names the chosen model, the choice is no longer pending
  // and the trigger follows the session again.
  useEffect(() => {
    if (chosenModel && currentModel?.trim() === chosenModel) setChosenModel(null);
  }, [chosenModel, currentModel]);

  useEffect(() => {
    if (!open) {
      setActiveProvider(null);
      setActiveModel(null);
      setQuery('');
      // Closing gives the keyboard back to the conversation: the next thing
      // typed is a message, not a filter. The trigger is only the fallback for
      // a surface with no composer to focus.
      if (openedOnce.current) {
        openedOnce.current = false;
        if (!focusComposerTextarea() && returnFocus.current) triggerRef.current?.focus();
      }
      returnFocus.current = false;
      return;
    }
    openedOnce.current = true;
    setRecent(readRecentModels());
    focusSearchInputSafely(searchRef.current);
  }, [open]);

  const chooseModel = async (modelId: string) => {
    if (modelId.startsWith('acp/') && onSelectAcpAgent) {
      setSelecting(true);
      try { await onSelectAcpAgent(decodeURIComponent(modelId.slice(4))); setOpen(false); }
      catch (cause) { showErrorToast(cause instanceof Error ? cause.message : 'Could not start agent chat.'); }
      finally { setSelecting(false); }
      return;
    }
    // Choosing a model is the consequential action. Persist it before the
    // optional reasoning choice so dismissing the popup cannot silently leave
    // the previous runtime model active.
    setSelecting(true);
    try {
      await persistChosenModel(modelId, value, onSelect);
      setChosenModel(modelId);
      const next = normalizeRecentModels([modelId, ...readRecentModels(), ...recent]);
      setRecent(next);
      try { localStorage.setItem(RECENT_MODELS_STORAGE_KEY, JSON.stringify(next)); } catch { /* storage may be disabled */ }
    } catch (cause) {
      showErrorToast(cause instanceof Error ? cause.message : 'Could not change model.');
      return;
    } finally {
      setSelecting(false);
    }
    setActiveModel(modelId);
    const resolvedModel = modelId === DEFAULT_MODEL_VALUE ? displayModel : modelId;
    if (reasoningOptionsForModel(resolvedModel, modelOptions).length === 0) {
      onSelectReasoningEffort('default');
      setOpen(false);
    }
  };

  const chooseReasoning = (effort: ReasoningEffort) => {
    onSelectReasoningEffort(effort);
    setOpen(false);
  };

  /** "Use current configuration" is a full reset: model and reasoning together. */
  const chooseDefault = async () => {
    setSelecting(true);
    try {
      await persistChosenModel(DEFAULT_MODEL_VALUE, value, onSelect);
      setChosenModel(DEFAULT_MODEL_VALUE);
    } finally {
      setSelecting(false);
    }
    onSelectReasoningEffort('default');
    setOpen(false);
  };

  return (
    <div ref={rootRef} className="relative w-fit max-w-full shrink-0 sm:max-w-56">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((current) => !current)}
        disabled={loading || selecting || allGroups.length === 0}
        className="flex h-8 w-fit max-w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
        aria-label={t('input.modelReasoning.label')}
        aria-busy={loading || selecting}
        aria-expanded={open}
        title={`${displayModel ?? t('input.modelReasoning.defaultModel')} · ${reasoningLabel}`}
      >
        {(loading || selecting) && <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden />}
        <span className="min-w-0 truncate text-left">
          {loading && !displayModelLabel ? (
            <span className="block h-3 w-24 rounded bg-muted" aria-hidden />
          ) : displayModelLabel ?? t('input.modelReasoning.defaultModel')}
        </span>
        {showReasoning && <><span className="shrink-0 text-border" aria-hidden>·</span>
        <span className="shrink-0 whitespace-nowrap">{reasoningLabel}</span></>}
        <ChevronDown className={cn('size-3 shrink-0 transition-transform', open && 'rotate-180')} aria-hidden />
      </button>

      {open && createPortal(
        <div
          ref={popupRef}
          className="fixed z-80 flex w-lg max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-xl"
          style={popupPosition}
        >
          {allowDefault && <button
            type="button"
            onClick={() => { void chooseDefault(); }}
            className={cn(
              'flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-accent',
              !isRawSelection && 'bg-accent/70',
            )}
          >
            <span className="min-w-0 flex-1 truncate font-medium">
              {t('input.modelReasoning.defaultModel')}
            </span>
            <span className="shrink-0 text-[10px] text-muted-foreground">
              {t('input.modelReasoning.currentConfiguration')}
            </span>
            {!isRawSelection && <Check className="size-3.5 shrink-0 text-primary" />}
          </button>}

          <div className="relative mt-1 px-1 pb-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              ref={searchRef}
              value={query}
              onChange={(event) => { setQuery(event.target.value); }}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.defaultPrevented || !query) return;
                event.preventDefault();
                event.stopPropagation();
                setQuery('');
              }}
              placeholder={t('input.modelReasoning.search')}
              aria-label={t('input.modelReasoning.search')}
              className="h-7 w-full rounded-md border border-input bg-background pr-2 pl-7 text-xs outline-hidden placeholder:text-muted-foreground focus:border-ring"
            />
          </div>

          {noMatches && (
            <p className="px-2.5 py-6 text-center text-[11px] text-muted-foreground" role="status">
              {t('input.modelReasoning.noMatches')}
            </p>
          )}

          <div className={cn('flex min-h-0 flex-1 divide-x divide-border/60 border-t border-border/60 pt-1', noMatches && 'hidden')}>
            <div className="flex min-h-0 min-w-0 flex-[0.85] flex-col pr-1" role="listbox" aria-label={t('input.modelReasoning.providerTitle')}>
              <p className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                {t('input.modelReasoning.providerTitle')}
              </p>
              <div className="max-h-64 min-h-0 flex-1 space-y-0.5 overflow-y-auto">
                <button
                  type="button"
                  role="option"
                  aria-selected={browsingRecent}
                  onClick={() => setActiveProvider(RECENT_PROVIDER)}
                  className={cn('flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-accent', browsingRecent && 'bg-accent/70')}
                >
                  <span className="min-w-0 flex-1 truncate">{t('input.modelReasoning.recent')}</span>
                  <ChevronRight className="size-3 shrink-0 text-muted-foreground/60" aria-hidden />
                </button>
                {groups.map(({ group, available }) => {
                  const isShown = !browsingRecent && group === shownProvider;
                  const holdsSelection = group === selectedProvider;
                  return (
                    <button
                      key={group}
                      type="button"
                      role="option"
                      aria-selected={isShown}
                      data-available={available}
                      onClick={() => setActiveProvider(group)}
                      className={cn(
                        // A provider list is short, but a model list is not:
                        // rows below the fold skip layout until scrolled to.
                        'flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs [contain-intrinsic-size:auto_2rem] [content-visibility:auto] hover:bg-accent',
                        isShown && 'bg-accent/70',
                        !available && 'text-muted-foreground/60',
                      )}
                      title={available
                        ? providerDisplayLabel(group)
                        : t('input.modelReasoning.signInRequired', { provider: providerDisplayLabel(group) })}
                    >
                      <span className="min-w-0 flex-1 truncate">{providerDisplayLabel(group)}</span>
                      {holdsSelection && <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden />}
                      <ChevronRight className="size-3 shrink-0 text-muted-foreground/60" aria-hidden />
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex min-h-0 min-w-0 flex-[1.75] flex-col px-1" role="listbox" aria-label={t('input.modelReasoning.modelTitle')}>
              <p className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                {t('input.modelReasoning.modelTitle')}
              </p>
              <div className="max-h-64 min-h-0 flex-1 space-y-0.5 overflow-y-auto">
                {browsingRecent && shownModels.length === 0 && <p className="px-2.5 py-1.5 text-xs text-muted-foreground">{t(query.trim() ? 'input.modelReasoning.noMatches' : 'input.modelReasoning.noRecent')}</p>}
                {shownModels.map((model) => {
                  const isSelected = model.value === selectedModelId;
                  return (
                    <button
                      key={model.value}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      aria-disabled={!model.available || undefined}
                      disabled={!model.available}
                      onClick={() => { void chooseModel(model.value); }}
                      className={cn(
                        'flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs [contain-intrinsic-size:auto_2.5rem] [content-visibility:auto]',
                        model.available ? 'hover:bg-accent' : 'cursor-not-allowed text-muted-foreground/50',
                        isSelected && 'bg-accent/70',
                      )}
                      title={model.available
                        ? model.value.startsWith('acp/') && onSelectAcpAgent ? 'Start a new agent chat in this workspace' : model.value
                        : t('input.modelReasoning.signInRequired', { provider: providerDisplayLabel(providerOf(model.value)) })}
                    >
                      {/* Two lines instead of one truncated one: model ids stay
                          distinguishable in a column this narrow. */}
                      <span className="line-clamp-2 min-w-0 flex-1 leading-snug wrap-break-word">{model.label}{model.value.startsWith('acp/') && onSelectAcpAgent ? <span className="block text-[10px] text-muted-foreground">New agent chat</span> : (browsingRecent || query.trim()) && <span className="block text-[10px] text-muted-foreground">{providerDisplayLabel(providerOf(model.value))}</span>}</span>
                      {isSelected && <Check className="size-3.5 shrink-0 text-primary" />}
                    </button>
                  );
                })}
              </div>
            </div>

            {showReasoning && <div className="flex min-h-0 min-w-0 flex-[0.8] flex-col pl-1" role="listbox" aria-label={t('input.modelReasoning.reasoningTitle')}>
              <p className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground uppercase">
                {t('input.modelReasoning.reasoningTitle')}
              </p>
              <div className="max-h-64 min-h-0 flex-1 space-y-0.5 overflow-y-auto">
                {reasoningOptions.length === 0 ? (
                  <p className="px-2.5 py-1.5 text-xs text-muted-foreground/60" aria-hidden>–</p>
                ) : REASONING_EFFORT_OPTIONS
                  .filter((option) => reasoningOptions.includes(option.value))
                  .map((option) => {
                    const isSelected = option.value === reasoningEffort;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={() => chooseReasoning(option.value)}
                        className={cn(
                          'flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-accent',
                          isSelected && 'bg-accent/70',
                        )}
                      >
                        <span className="min-w-0 flex-1 truncate">{option.label}</span>
                        {isSelected && <Check className="size-3.5 shrink-0 text-primary" />}
                      </button>
                    );
                  })}
              </div>
            </div>}
          </div>
        </div>,
        document.body,
      )}
    </div>
  );
}
