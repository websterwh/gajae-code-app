import { isAbsolute } from 'node:path';

import { appConfigDb } from '../database/index.js';
import runtimeManifest from '../../gjc-runtime-manifest.json' with { type: 'json' };

const CONFIG_KEY = 'native.antigravity.acp.v1';
export type NativeAntigravitySettings = { cliPath: string; mode: 'bridge' | 'agent'; permissionMode: 'deny' | 'allow' };
const defaults: NativeAntigravitySettings = { cliPath: 'agy', mode: 'bridge', permissionMode: 'deny' };
let applied: NativeAntigravitySettings | undefined;

export function nativeAntigravityAvailable(): boolean {
  return runtimeManifest.sdkLifecycle.files.some(file => file.package === '@gajae-code/ai' && file.path === 'src/providers/antigravity-acp.ts');
}

export function validateNativeAntigravitySettings(input: unknown): NativeAntigravitySettings {
  if (!input || typeof input !== 'object') throw new Error('Invalid settings');
  const { cliPath, mode, permissionMode } = input as Partial<NativeAntigravitySettings>;
  if (typeof cliPath !== 'string' || cliPath.length > 4096 || cliPath !== cliPath.trim() || /[\u0000-\u001f\u007f]/u.test(cliPath)
    || (cliPath !== 'agy' && !isAbsolute(cliPath))
    || (mode !== 'bridge' && mode !== 'agent') || (permissionMode !== 'deny' && permissionMode !== 'allow')) throw new Error('Invalid settings');
  // Bridge mode permits only forwarding advertised GJC MCP tools via the SDK
  // bridge; native actions remain denied. GJC authorizes actual execution.
  // Native agent mode is an
  // explicit alternative and does not support GJC maintenance calls.
  return { cliPath, mode, permissionMode: mode === 'bridge' ? 'deny' : permissionMode };
}

function readSettings(): NativeAntigravitySettings {
  try {
    const raw = appConfigDb.get(CONFIG_KEY);
    return raw ? validateNativeAntigravitySettings(JSON.parse(raw)) : { ...defaults };
  } catch { return { ...defaults }; }
}

export function nativeAntigravityState() {
  const settings = readSettings();
  return { supported: nativeAntigravityAvailable(), ...settings,
    requiresRestart: Boolean(applied && JSON.stringify(applied) !== JSON.stringify(settings)) };
}

export function saveNativeAntigravitySettings(input: unknown) {
  if (!nativeAntigravityAvailable()) throw new Error('Unsupported SDK');
  appConfigDb.set(CONFIG_KEY, JSON.stringify(validateNativeAntigravitySettings(input)));
  return nativeAntigravityState();
}

export function nativeAntigravityWorkerEnvironment(): NodeJS.ProcessEnv {
  if (!nativeAntigravityAvailable()) return {};
  applied = readSettings();
  return { GJC_AGY_CLI_PATH: applied.cliPath, GJC_AGY_MODE: applied.mode, GJC_AGY_PERMISSION_MODE: applied.permissionMode };
}
