import type { ProviderModelsDefinition } from '../../../types/app';

type Input = {
  reported: Record<string, unknown> | null;
  selection: string;
  catalog?: ProviderModelsDefinition;
  preview?: number;
  running: boolean;
  fresh: boolean;
};

const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Resolve actual model metadata, not a guessed limit or lifetime token total. */
export function projectSessionContext({ reported, selection, catalog, preview, running, fresh }: Input): Record<string, unknown> | null {
  if (running) return reported;
  const selector = catalog?.OPTIONS.find(option => option.value === selection)?.roles?.default ?? selection;
  const model = catalog?.MODELS?.find(option => option.value === selector)
    ?? catalog?.MODELS?.find(option => option.value === selector.replace(/:(off|minimal|low|medium|high|xhigh|max)$/, ''));
  const window = model?.contextWindow;
  const sameModel = Boolean(reported?.modelId && (model?.value === reported.modelId || selector === reported.modelId));
  const contextWindow = valid(window) && window > 0 ? window
    : sameModel && valid(reported?.contextWindow) && reported.contextWindow > 0 ? reported.contextWindow : undefined;
  if (sameModel && reported && valid(reported.contextTokens) && contextWindow === reported.contextWindow) return reported;
  const tokens = preview ?? (valid(reported?.contextTokens) ? reported.contextTokens : fresh ? 0 : undefined);
  if (contextWindow !== undefined && tokens !== undefined) {
    return { ...reported, contextTokens: tokens, contextWindow, contextPercent: tokens / contextWindow * 100, contextSource: 'preview' };
  }
  if (!reported) return null;
  return { ...reported, contextTokens: undefined, contextWindow: undefined, contextPercent: undefined, contextSource: undefined };
}
