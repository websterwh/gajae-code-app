import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useAppShellStore } from '../../../../stores/useAppShellStore';
import { builtinBrowserFailure, builtinBrowserOwnerId, hasBuiltinBrowserBridge, openBuiltinBrowser } from '../../../../utils/builtinBrowser';
import { BROWSER_BACKENDS, isBrowserBackend, type BrowserBackend } from '../../browserBackends';
import SettingsCard from '../SettingsCard';
import SettingsRow from '../SettingsRow';
import SettingsSection from '../SettingsSection';
import SettingsToggle from '../SettingsToggle';

import { buildCompanionPairCommand, COMPANION_PLATFORMS, detectCompanionPlatform } from './companionPairing';

type Status = {
  supported: boolean;
  platform: string;
  architecture: string;
  capabilities?: { browser: boolean; computer: boolean };
  computerUse?: { enabled: boolean; usable: boolean };
  browser: { error?: string };
};

type EgoReadiness = {
  ready: boolean;
  status: 'ready' | 'not_ready' | 'unknown';
  issues?: Array<{ code: string; state: string }>;
  warnings?: string[];
  versions?: { cli: string; app: string; skill: string };
};

type EgoConnection = {
  ok: boolean;
  status: 'connected' | 'not_connected' | 'failed';
  cliVersion?: string;
  message?: string;
};

type Grants = {
  always: { origins: string[]; applications: string[] };
};

type RemoteDevice = {
  id: string;
  name: string;
  os: string;
  enabled: boolean;
  revoked: boolean;
  connected?: boolean;
  lastSeenAt?: number;
  readiness?: {
    driverVersion?: string;
    schemaSupported: boolean;
    daemon: 'running' | 'stopped' | 'unknown';
    accessibility?: boolean;
    screenRecording?: boolean;
  };
};

type HostCapabilityKey = 'facts' | 'containers' | 'restart' | 'discovery' | 'docker' | 'shell' | 'files' | 'hostRead' | 'hostWrite';

type HostSshSettings = {
  host: string;
  port: number;
  user: string;
  hostKey: string;
  /** Write-only: the key itself never comes back from the server. */
  keyPresent: boolean;
  writePreauthorized: boolean;
};

type HostControlPatch = Partial<{
  enabled: boolean;
  targets: string[];
  sshHost: string;
  sshPort: number;
  sshUser: string;
  sshHostKey: string;
  sshPrivateKey: string;
  sshWritePreauthorized: boolean;
} & Record<HostCapabilityKey, boolean>>;

type HostControl = {
  available: boolean;
  socketPath: string;
  reachable: boolean;
  enabled: boolean;
  capabilities: Record<HostCapabilityKey, boolean>;
  targets: string[];
  /** Absent on a server that predates SSH host control. */
  ssh?: HostSshSettings;
  /** The last saved detection, so the OS line survives a reload. */
  host: {
    os: string;
    kernelVersion: string;
    /** The appliance or distro behind the OS string, when discovery named one. */
    platform: { id: string; label: string } | null;
    detectedAt: number;
  } | null;
};

type HostDiscoveryProfile = {
  runtime: { serverVersion: string; operatingSystem: string; kernelVersion: string; driver: string; swarm: string; hostName: string };
  platforms: Array<{ id: string; label: string; kind: string; evidence: string[] }>;
  managers: Array<{ id: string; label: string; evidence: string[] }>;
  socketHolders: string[];
  stacks: Array<{ project: string; services: string[]; containers: string[] }>;
  unmanaged: string[];
  guidance: string[];
};

// Reading is one switch here: Docker's own facts and the derived "what is
// managing this host" answer are the same two reads, so they turn on together.
const HOST_READ: readonly HostCapabilityKey[] = ['facts', 'discovery'];

// Everything that acts on containers, under one group switch. Each row stays
// its own permission on the server; this only sets all five at once.
const DOCKER_ROWS: readonly HostCapabilityKey[] = ['containers', 'restart', 'docker', 'shell', 'files'];

// The daemon already reports the distro's pretty name ("Debian GNU/Linux 12
// (bookworm)"), properly capitalised. Rewriting it would produce "Debian
// Gnu/linux", so it is shown as reported; the kernel is the fallback for a
// daemon that names no OS at all.
function withPlatform(os: string, platform: string | undefined): string {
  return platform ? `${os} · ${platform}` : os;
}

function describeHostOs(profile: HostDiscoveryProfile): string {
  const os = profile.runtime.operatingSystem.trim();
  return withPlatform(os.length > 0 ? os : profile.runtime.kernelVersion.trim(), profile.platforms[0]?.label);
}

function describeSavedHost(host: NonNullable<HostControl['host']>): string {
  const os = host.os.trim();
  return withPlatform(os.length > 0 ? os : host.kernelVersion.trim(), host.platform?.label);
}

const selectClass = 'touch-manipulation rounded-lg border border-input bg-card p-2.5 text-sm text-foreground focus:border-primary focus:ring-1 focus:ring-primary';
export default function AutomationSettingsTab({ devicesOnly = false, hideRemoteDevices = false }: { devicesOnly?: boolean; hideRemoteDevices?: boolean } = {}) {
  const { t } = useTranslation('settings');
  const [status, setStatus] = useState<Status | null>(null);
  const [grants, setGrants] = useState<Grants | null>(null);
  const [loading, setLoading] = useState(true);
  const [browserBackend, setBrowserBackend] = useState<BrowserBackend | null>(null);
  const [availableBackends, setAvailableBackends] = useState<BrowserBackend[]>([...BROWSER_BACKENDS]);
  const [browserBackendError, setBrowserBackendError] = useState<string | null>(null);
  const [egoReadiness, setEgoReadiness] = useState<EgoReadiness | null>(null);
  const [egoConnection, setEgoConnection] = useState<EgoConnection | null>(null);
  const [egoActivity, setEgoActivity] = useState(false);
  const [egoFrames, setEgoFrames] = useState(false);
  const [hostControl, setHostControl] = useState<HostControl | null>(null);
  const [targetsDraft, setTargetsDraft] = useState('');
  const [hostControlError, setHostControlError] = useState<string | null>(null);
  const [sshDraft, setSshDraft] = useState({ host: '', port: '22', user: 'root', hostKey: '' });
  const [sshKeyDraft, setSshKeyDraft] = useState('');
  const [generatedSshPublicKey, setGeneratedSshPublicKey] = useState<string | null>(null);
  const [sshTest, setSshTest] = useState<{ ok: boolean; message: string } | null>(null);
  const [testingSsh, setTestingSsh] = useState(false);
  const [sshFingerprint, setSshFingerprint] = useState<string | null>(null);
  const [generatingSshKeys, setGeneratingSshKeys] = useState(false);
  const [sshGenerateError, setSshGenerateError] = useState<string | null>(null);
  const [readingSshHostKey, setReadingSshHostKey] = useState(false);
  const [sshHostKeyError, setSshHostKeyError] = useState<string | null>(null);
  const [sshPublicKeyCopied, setSshPublicKeyCopied] = useState(false);
  const [detectedOs, setDetectedOs] = useState<string | null>(null);
  const [detectingHost, setDetectingHost] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [remoteDevices, setRemoteDevices] = useState<RemoteDevice[]>([]);
  const [selectedRemoteDeviceId, setSelectedRemoteDeviceId] = useState<string | undefined>();
  const [pairingToken, setPairingToken] = useState<string | null>(null);
  const [pairingDeepLink, setPairingDeepLink] = useState<string | null>(null);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [commandCopied, setCommandCopied] = useState(false);
  // Browsers on Apple Silicon often advertise Intel in their user agent.
  // Default to the detected binary, but let the user select the actual download.
  const [companionCliPlatform, setCompanionCliPlatform] = useState(() => detectCompanionPlatform(navigator.userAgent));
  const isMacCompanion = companionCliPlatform.startsWith('darwin-');

  useEffect(() => {
    if (!commandCopied && !tokenCopied) return undefined;
    const timer = window.setTimeout(() => {
      setCommandCopied(false);
      setTokenCopied(false);
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [commandCopied, tokenCopied]);
  const [companionDownloadTemplate, setCompanionDownloadTemplate] = useState<string | null>(null);
  const [testingEgoConnection, setTestingEgoConnection] = useState(false);
  const [builtinBrowserStatus, setBuiltinBrowserStatus] = useState<string | null>(null);
  const selectedProjectId = useAppShellStore((state) => state.selectedProject?.projectId);
  const selectedSessionId = useAppShellStore((state) => state.selectedSession?.id);
  const builtinBrowserOwner = builtinBrowserOwnerId(selectedProjectId, selectedSessionId);

  // The server is the authority for every host-control field, so a save re-reads
  // what it stored instead of leaving the optimistic draft on screen.
  const applyHostControl = useCallback((next: HostControl) => {
    setHostControl(next);
    setSshDraft({
      host: next.ssh?.host ?? '',
      port: String(next.ssh?.port ?? 22),
      user: next.ssh?.user ?? 'root',
      hostKey: next.ssh?.hostKey ?? '',
    });
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const [statusResponse, grantsResponse, backendResponse, egoReadinessResponse, egoActivityResponse, remoteDevicesResponse] = await Promise.all([
        fetch('/api/automation/status'),
        fetch('/api/automation/grants'),
        fetch('/api/automation/browser-backend'),
        fetch('/api/automation/ego-readiness'),
        // Without a session id this reads the stored opt-in only; it never
        // observes a browser.
        fetch('/api/automation/ego-activity'),
        fetch('/api/automation/remote-computers'),
      ]);
      if (statusResponse.ok) setStatus(await statusResponse.json() as Status);
      if (grantsResponse.ok) setGrants(await grantsResponse.json() as Grants);
      if (backendResponse.ok) {
        const { backend, backends } = await backendResponse.json() as { backend: unknown; backends?: unknown };
        if (isBrowserBackend(backend)) setBrowserBackend(backend);
        if (Array.isArray(backends)) {
          const supported = backends.filter(isBrowserBackend);
          if (supported.length > 0) setAvailableBackends(supported);
        }
      }
      if (egoReadinessResponse.ok) setEgoReadiness(await egoReadinessResponse.json() as EgoReadiness);
      if (egoActivityResponse.ok) {
        const activity = await egoActivityResponse.json() as { configured?: boolean; framesConfigured?: boolean };
        setEgoActivity(activity.configured === true);
        setEgoFrames(activity.framesConfigured === true);
      }
      if (remoteDevicesResponse.ok) {
        const remote = await remoteDevicesResponse.json() as { devices?: RemoteDevice[]; selectedDeviceId?: string; companionDownloadTemplate?: string };
        setRemoteDevices(Array.isArray(remote.devices) ? remote.devices : []);
        setSelectedRemoteDeviceId(remote.selectedDeviceId);
        setCompanionDownloadTemplate(typeof remote.companionDownloadTemplate === 'string' ? remote.companionDownloadTemplate : null);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  // Read on its own: host control is a separate surface with its own failures,
  // and a query that fails here must not blank it just because an automation
  // call in the same batch threw or answered with something that is not JSON.
  const refreshHostControl = useCallback(async () => {
    try {
      const response = await fetch('/api/host/status');
      if (!response.ok) return;
      applyHostControl(await response.json() as HostControl);
    } catch { /* The section keeps its standing "could not be read" note. */ }
  }, [applyHostControl]);

  const changeBrowserBackend = async (backend: BrowserBackend) => {
    setBrowserBackendError(null);
    const response = await fetch('/api/automation/browser-backend', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ backend }),
    });
    if (!response.ok) {
      setBrowserBackendError(t('automation.browserBackend.saveFailed'));
      return;
    }
    const saved = await response.json() as { backend: unknown };
    if (isBrowserBackend(saved.backend)) setBrowserBackend(saved.backend);
  };

  const changeEgoActivity = async (enabled: boolean) => {
    setEgoActivity(enabled);
    const response = await fetch('/api/automation/ego-activity', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    if (!response.ok) {
      setEgoActivity(!enabled);
      return;
    }
    setEgoActivity((await response.json() as { enabled?: boolean }).enabled === true);
  };

  const changeEgoFrames = async (frames: boolean) => {
    setEgoFrames(frames);
    const response = await fetch('/api/automation/ego-activity', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ frames }),
    });
    if (!response.ok) {
      setEgoFrames(!frames);
      return;
    }
    setEgoFrames((await response.json() as { frames?: boolean }).frames === true);
  };

  // Host control is saved server-side and re-read, so the switches always show
  // what the server will actually enforce.
  const saveHostControl = async (patch: HostControlPatch) => {
    const response = await fetch('/api/host/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!response.ok) {
      // The draft must not look saved when the server kept the old scope.
      const payload = await response.json().catch(() => ({})) as { detail?: string };
      setHostControlError(payload.detail || t('automation.hostControl.saveFailed'));
      if (hostControl) setTargetsDraft(hostControl.targets.join(', '));
      return false;
    }
    setHostControlError(null);
    applyHostControl(await response.json() as HostControl);
    if (Object.keys(patch).some((key) => key.startsWith('ssh'))) setSshTest(null);
    return true;
  };

  // Show the existing public key, generating only when no private key is stored.
  const generateSshKeyPair = async () => {
    setGeneratingSshKeys(true);
    setSshGenerateError(null);
    setGeneratedSshPublicKey(null);
    setSshFingerprint(null);
    setSshPublicKeyCopied(false);
    try {
      const response = await fetch('/api/host/ssh/keys', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const payload = await response.json().catch(() => ({})) as { publicKey?: string; fingerprint?: string; detail?: string; error?: string };
      if (!response.ok) {
        setSshGenerateError(payload.detail || payload.error || t('automation.hostControl.sshGenerateFailed'));
        return;
      }
      if (payload.publicKey) setGeneratedSshPublicKey(payload.publicKey);
      setSshFingerprint(payload.fingerprint ?? null);
      const statusResponse = await fetch('/api/host/status');
      if (statusResponse.ok) applyHostControl(await statusResponse.json() as HostControl);
    } catch {
      setSshGenerateError(t('automation.hostControl.sshGenerateFailed'));
    } finally {
      setGeneratingSshKeys(false);
    }
  };

  // The destination's host key, read with ssh-keyscan. Its own action because
  // adding a machine must pin that machine's key without rotating the client
  // key every other machine already trusts. The current drafts travel with the
  // request because they save on blur, which races a click.
  const readSshHostKey = async () => {
    setReadingSshHostKey(true);
    setSshHostKeyError(null);
    try {
      const response = await fetch('/api/host/ssh/host-key', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          host: sshDraft.host.trim(),
          port: Number.parseInt(sshDraft.port, 10) || 22,
        }),
      });
      const payload = await response.json().catch(() => ({})) as {
        hostKey?: string;
        hostKeyError?: string;
        detail?: string;
        error?: string;
      };
      if (!response.ok) {
        setSshHostKeyError(payload.detail || payload.error || t('automation.hostControl.sshHostKeyReadFailed'));
        return;
      }
      if (payload.hostKey) setSshDraft((current) => ({ ...current, hostKey: payload.hostKey! }));
      if (payload.hostKeyError) setSshHostKeyError(payload.hostKeyError);
      const statusResponse = await fetch('/api/host/status');
      if (statusResponse.ok) applyHostControl(await statusResponse.json() as HostControl);
    } catch {
      setSshHostKeyError(t('automation.hostControl.sshHostKeyReadFailed'));
    } finally {
      setReadingSshHostKey(false);
    }
  };

  const testSshConnection = async () => {
    setTestingSsh(true);
    setSshTest(null);
    try {
      const response = await fetch('/api/host/ssh/test', { method: 'POST' });
      const payload = await response.json().catch(() => ({})) as { detail?: string };
      setSshTest({ ok: response.ok, message: response.ok
        ? t('automation.hostControl.sshTestSuccess', { defaultValue: 'SSH connection successful.' })
        : payload.detail || t('automation.hostControl.sshTestFailed', { defaultValue: 'SSH connection failed.' }) });
    } catch {
      setSshTest({ ok: false, message: t('automation.hostControl.sshTestFailed', { defaultValue: 'SSH connection failed.' }) });
    } finally {
      setTestingSsh(false);
    }
  };

  const copySshPublicKey = async () => {
    if (!generatedSshPublicKey) return;
    try {
      await navigator.clipboard.writeText(generatedSshPublicKey);
      setSshPublicKeyCopied(true);
    } catch { /* Clipboard access can be denied; the text stays selectable. */ }
  };

  // Discovery answers "what is actually running this host". The server keeps
  // the answer, so this only has to show the part the operator asked for: the
  // OS. Everything else is there for the agent through /api/host/status.
  const detectHostEnvironment = async () => {
    setDetectingHost(true);
    setDetectError(null);
    try {
      const response = await fetch('/api/host/discovery');
      if (!response.ok) {
        setDetectError(t('automation.hostControl.detectFailed'));
        return;
      }
      const { profile } = await response.json() as { profile: HostDiscoveryProfile };
      setDetectedOs(describeHostOs(profile));
    } catch {
      setDetectError(t('automation.hostControl.detectFailed'));
    } finally {
      setDetectingHost(false);
    }
  };

  // The server is the authority for this switch; a failed write re-reads it
  // instead of leaving the toggle showing something that was not saved.
  const saveComputerUse = async (enabled: boolean) => {
    const response = await fetch('/api/automation/computer-use', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }),
    });
    if (!response.ok) {
      await refresh();
      return;
    }
    const saved = await response.json() as { enabled: boolean; usable: boolean };
    setStatus((current) => current ? { ...current, computerUse: saved } : current);
    if (!saved.enabled) {
      setPairingToken(null);
      setPairingDeepLink(null);
      setTokenCopied(false);
      setCommandCopied(false);
    }
  };

  const pairRemoteComputer = async () => {
    const response = await fetch('/api/automation/remote-computers/pairings', { method: 'POST' });
    if (!response.ok) return;
    const pairing = await response.json() as { token: string };
    const server = `${window.location.origin.replace(/^http/u, 'ws')}/remote`;
    // No OS protocol handler is registered by the Rust companion rewrite
    // (the old --register-protocol flag was never ported), so this link
    // only ever does anything once that ships; kept so the control exists
    // rather than disappearing, with the always-working copyable command
    // beside it for right now.
    setPairingDeepLink(`gajae-cua://pair?server=${encodeURIComponent(server)}&token=${encodeURIComponent(pairing.token)}`);
    setPairingToken(pairing.token);
    setTokenCopied(false);
    setCommandCopied(false);
  };

  const companionPairCommand = (token: string) =>
    buildCompanionPairCommand(companionCliPlatform, `${window.location.origin.replace(/^http/u, 'ws')}/remote`, token);

  const copyPairingToken = async () => {
    if (!pairingToken) return;
    try {
      await navigator.clipboard.writeText(pairingToken);
      setTokenCopied(true);
    } catch { /* Clipboard access can be denied by the browser; the text stays selectable. */ }
  };

  const copyPairingCommand = async () => {
    if (!pairingToken) return;
    try {
      await navigator.clipboard.writeText(companionPairCommand(pairingToken));
      setCommandCopied(true);
    } catch { /* Clipboard access can be denied by the browser; the text stays selectable. */ }
  };

  const updateRemoteDevice = async (id: string, patch: { enabled?: boolean; name?: string }) => {
    const response = await fetch(`/api/automation/remote-computers/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch),
    });
    if (response.ok) await refresh();
  };

  const selectRemoteDevice = async (deviceId: string | undefined) => {
    const response = await fetch('/api/automation/remote-computers/selected', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ deviceId }),
    });
    if (response.ok) await refresh();
  };

  const removeRemoteDevice = async (id: string) => {
    const response = await fetch(`/api/automation/remote-computers/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (response.ok) await refresh();
  };

  const testEgoConnection = async () => {
    setTestingEgoConnection(true);
    setEgoConnection(null);
    try {
      const response = await fetch('/api/automation/ego-readiness/test', { method: 'POST' });
      const result = await response.json() as EgoConnection;
      setEgoConnection(result);
    } catch {
      setEgoConnection({ ok: false, status: 'failed', message: t('automation.browserBackend.connectionFailed') });
    } finally {
      setTestingEgoConnection(false);
    }
  };

  useEffect(() => {
    void refresh().catch(() => setLoading(false));
    if (!devicesOnly) void refreshHostControl();
  }, [refresh, refreshHostControl, devicesOnly]);

  // The server is the scope of record; the field only edits a draft of it.
  useEffect(() => {
    if (hostControl) setTargetsDraft(hostControl.targets.join(', '));
  }, [hostControl]);

  // A companion that just registered (--pair or plain --server) needs this
  // page to show up as "needs approval" or online without a manual reload.
  // The server pushes an SSE 'changed' event the instant a device connects,
  // registers, is approved, disconnects, or reports readiness - subscribed
  // here for the instant path. A reverse proxy that holds an event stream
  // open without ever flushing an event (confirmed via the proxy's own access
  // log: the request is 200 but only the stream's 5-byte preamble ever
  // arrives) leaves the online bubble stale, so this also re-reads the same
  // cheap endpoint on a slow interval while the tab is visible. SSE still
  // wins whenever it delivers; the poll is the floor. A full refresh()
  // (status/grants/ego/etc. too) still runs on mount and on every action.
  useEffect(() => {
    if (hideRemoteDevices) return;
    let pending = false;
    let disposed = false;
    const refreshRemoteDevices = async () => {
      if (pending || disposed) return;
      pending = true;
      try {
        const response = await fetch('/api/automation/remote-computers');
        if (!response.ok) return;
        const remote = await response.json() as { devices?: RemoteDevice[]; selectedDeviceId?: string };
        if (disposed) return;
        const devices = remote.devices;
        if (Array.isArray(devices)) setRemoteDevices((current) => JSON.stringify(current) === JSON.stringify(devices) ? current : devices);
        setSelectedRemoteDeviceId(remote.selectedDeviceId);
      } catch { /* Transient network hiccup; the next event or poll retries. */ }
      finally { pending = false; }
    };
    const source = typeof EventSource === 'undefined'
      ? null
      : new EventSource('/api/automation/remote-computers/events');
    source?.addEventListener('changed', () => void refreshRemoteDevices());
    // Only while the tab is visible, so a backgrounded Settings tab does not
    // keep re-reading an endpoint nobody is looking at.
    const poll = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshRemoteDevices();
    }, 2_000);
    // A tab that was hidden, or a window that just regained focus, is exactly
    // when the cached view is oldest - re-read immediately instead of waiting
    // out the next poll tick.
    const refreshOnVisible = () => {
      if (document.visibilityState === 'visible') void refreshRemoteDevices();
    };
    document.addEventListener('visibilitychange', refreshOnVisible);
    window.addEventListener('focus', refreshOnVisible);
    // EventSource auto-reconnects on its own after a drop; nothing else to
    // do here beyond closing it on unmount.
    return () => {
      disposed = true;
      source?.close();
      window.clearInterval(poll);
      document.removeEventListener('visibilitychange', refreshOnVisible);
      window.removeEventListener('focus', refreshOnVisible);
    };
  }, [hideRemoteDevices]);


  const revoke = async (kind: 'origin' | 'application', value: string) => {
    const response = await fetch('/api/automation/grants', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, value, scope: 'always' }),
    });
    if (response.ok) setGrants(await response.json() as Grants);
  };

  const allGrants = [
    ...(grants?.always?.origins ?? []).map((value) => ({ kind: 'origin' as const, value })),
    ...(grants?.always?.applications ?? []).map((value) => ({ kind: 'application' as const, value })),
  ];

  const hostReadOn = hostControl !== null && HOST_READ.every((capability) => hostControl.capabilities[capability] === true);
  // On when anything below is on: the group only reveals its rows, so it must
  // not read "off" while one of those rows is still granting something.
  const dockerGroupOn = hostControl !== null && DOCKER_ROWS.some((capability) => hostControl.capabilities[capability] === true);
  const shownOs = detectedOs ?? (hostControl?.host ? describeSavedHost(hostControl.host) : null);

  const remoteDeviceSection = (
      <SettingsSection title={t('automation.computerUse.title')}>
        <SettingsCard divided>
          <SettingsRow label={t('automation.computerUse.enableLabel')}>
            <SettingsToggle
              checked={status?.computerUse?.enabled === true}
              disabled={status === null}
              onChange={(value) => void saveComputerUse(value)}
              ariaLabel={t('automation.computerUse.enableLabel')}
            />
          </SettingsRow>
          {status?.computerUse?.enabled === true && status.computerUse.usable !== true ? (
            <p className="px-4 pb-4 text-xs text-muted-foreground">{t('automation.computerUse.unavailable')}</p>
          ) : null}

          {(devicesOnly || status?.computerUse?.enabled === true) && (
          <>
              <div className="flex flex-col gap-3 p-4">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-foreground">Remote computers</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">Download or pair a companion.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <select aria-label="Companion platform" className={selectClass} style={{ minWidth: 0, maxWidth: '100%' }} value={companionCliPlatform} onChange={(event) => {
                    const selected = COMPANION_PLATFORMS.find(([value]) => value === event.target.value);
                    if (selected) {
                      setCompanionCliPlatform(selected[0]);
                      setCommandCopied(false);
                    }
                  }}>
                    {COMPANION_PLATFORMS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                  {companionDownloadTemplate ? <a href={companionDownloadTemplate.replace('{platform}', isMacCompanion ? 'macos-universal.dmg' : companionCliPlatform)} className="rounded-lg border border-input px-3 py-2 text-xs text-foreground hover:bg-muted">Download companion</a> : null}
                  {companionDownloadTemplate && isMacCompanion
                    ? <a href={companionDownloadTemplate.replace('{platform}', companionCliPlatform)} className="rounded-lg border border-input px-3 py-2 text-xs text-foreground hover:bg-muted">Download CLI</a>
                    : null}
                  <button type="button" onClick={() => void pairRemoteComputer()} className="rounded-lg border border-input px-3 py-2 text-xs text-foreground hover:bg-muted">Pair this computer</button>
                </div>
              </div>
              {pairingToken ? (
                <div className="p-4">
                  <p className="mb-3 text-xs text-muted-foreground">This token expires in ten minutes and is shown only now. Run the companion with it on the device you want to pair:</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {pairingDeepLink ? <a href={pairingDeepLink} className="inline-flex items-center gap-1 rounded-lg border border-input px-3 py-2 text-xs text-foreground hover:bg-muted"><ExternalLink className="h-3.5 w-3.5" />Open in companion</a> : null}
                    <button type="button" onClick={() => void copyPairingToken()} className="rounded-lg border border-input px-3 py-2 text-xs text-foreground hover:bg-muted">{tokenCopied ? 'Token copied' : 'Copy token'}</button>
                    <button type="button" onClick={() => void copyPairingCommand()} className="rounded-lg border border-input px-3 py-2 text-xs text-foreground hover:bg-muted">{commandCopied ? 'Command copied' : 'Copy command'}</button>
                  </div>
                  <code className="mt-2 block overflow-x-auto rounded bg-muted px-2 py-1.5 text-xs text-foreground">{companionPairCommand(pairingToken)}</code>
                </div>
              ) : null}
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <label className="text-sm font-medium text-foreground" htmlFor="remote-computer-target">Computer target</label>
                <select id="remote-computer-target" className={`${selectClass} w-full sm:w-48`} value={selectedRemoteDeviceId ?? ''} onChange={(event) => void selectRemoteDevice(event.target.value || undefined)}>
                  <option value="">No computer</option>
                  {remoteDevices.filter((device) => device.enabled).map((device) => (
                    <option key={device.id} value={device.id}>{device.name}</option>
                  ))}
                </select>
              </div>
              {remoteDevices.length === 0 ? <p className="p-4 text-xs text-muted-foreground">{loading ? 'Loading remote devices…' : 'No paired remote devices.'}</p> : remoteDevices.map((device) => {
                // `connected` is the live socket state and is what "online" means.
                // `lastSeenAt` only moves when a readiness report arrives, so
                // reading it as the liveness signal showed a freshly connected but
                // still probing companion as "Offline" - the state the user then
                // had to refresh the page to clear.
                const state = !device.enabled
                  ? (device.connected ? 'Connected - needs approval' : 'Needs approval')
                  : !device.connected
                    ? 'Offline'
                    : device.readiness?.schemaSupported === true
                      ? 'Ready'
                      : device.readiness
                        ? 'agent-desktop unsupported or permissions missing'
                        : 'Connected - checking agent-desktop';
                return (
                  <div key={device.id} className="p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="flex items-center gap-2 truncate text-sm font-medium text-foreground">
                          <span
                            className={`inline-block h-2 w-2 shrink-0 rounded-full ${device.connected ? 'bg-emerald-500' : 'bg-destructive'}`}
                            role="img"
                            aria-label={device.connected ? 'Companion online' : 'Companion offline'}
                            title={device.connected ? 'Companion online' : 'Companion offline'}
                          />
                          <span className="truncate">{device.name}</span>
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">{device.os} · {state}{device.readiness?.driverVersion ? ` · agent-desktop ${device.readiness.driverVersion}` : ''}</p>
                      </div>
                      <div className="flex flex-wrap justify-end gap-2">
                        {/* Same two verbs always mean the same thing: Trust/
                           Untrust is the one toggle, Remove is the one delete -
                           it never relabels itself to Decline depending on
                           whether the device happened to be trusted yet, which
                           was confusing (the delete action is identical either
                           way: it deletes the record outright). */}
                        <button type="button" onClick={() => void updateRemoteDevice(device.id, { enabled: !device.enabled })} className={`rounded border px-2 py-1 text-xs hover:bg-muted ${device.enabled ? 'border-input text-foreground' : 'border-emerald-600 text-emerald-600'}`}>{device.enabled ? 'Untrust' : 'Trust'}</button>
                        <button type="button" onClick={() => {
                          const name = window.prompt('Remote device name', device.name);
                          if (name) void updateRemoteDevice(device.id, { name });
                        }} className="rounded border border-input px-2 py-1 text-xs text-foreground hover:bg-muted">Rename</button>
                        <button type="button" onClick={() => void removeRemoteDevice(device.id)} className="rounded border border-destructive px-2 py-1 text-xs text-destructive hover:bg-destructive/10">Remove</button>
                      </div>
                    </div>
                  </div>
                );
              })}
              <div className="flex justify-end px-4 py-3">
                <button type="button" onClick={() => void refresh()} disabled={loading} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs text-foreground hover:bg-muted disabled:opacity-50">
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> {t('automation.refresh')}
                </button>
              </div>
            </>
          )}
        </SettingsCard>
      </SettingsSection>

  );
  if (devicesOnly) return remoteDeviceSection;

  return (
    <div className="space-y-6">
      <SettingsSection title={t('automation.browserBackend.title')}>
        <SettingsCard>
          <SettingsRow label={t('automation.browserBackend.label')}>
            <select
              aria-label={t('automation.browserBackend.label')}
              value={browserBackend ?? 'builtin'}
              disabled={browserBackend === null}
              onChange={(event) => { if (isBrowserBackend(event.target.value)) void changeBrowserBackend(event.target.value); }}
              className={`${selectClass} sm:w-48`}
            >
              {availableBackends.map((backend) => (
                <option key={backend} value={backend}>{t(`automation.browserBackend.${backend}`)}</option>
              ))}
            </select>
          </SettingsRow>
          {browserBackend === 'ego' ? (
            <SettingsRow label={t('automation.browserBackend.activity')}>
              <SettingsToggle
                checked={egoActivity}
                onChange={(value) => void changeEgoActivity(value)}
                ariaLabel={t('automation.browserBackend.activity')}
              />
            </SettingsRow>
          ) : null}
          {browserBackend === 'ego' ? (
            <SettingsRow label={t('automation.browserBackend.activityFrame')}>
              <SettingsToggle
                checked={egoFrames}
                onChange={(value) => void changeEgoFrames(value)}
                ariaLabel={t('automation.browserBackend.activityFrame')}
                disabled={!egoActivity}
              />
            </SettingsRow>
          ) : null}
          {browserBackend === 'ego' ? (
            <div className="space-y-2 px-4 pb-4 text-xs text-muted-foreground">
              <p>
                {t('automation.browserBackend.readiness')}: {t(`automation.browserBackend.readiness${egoReadiness?.status === 'ready' ? 'Ready' : egoReadiness?.status === 'not_ready' ? 'NotReady' : 'Unknown'}`)}
              </p>
              <button
                type="button"
                onClick={() => void testEgoConnection()}
                disabled={testingEgoConnection}
                className="rounded-lg border border-input px-3 py-2 text-xs text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
              >
                {testingEgoConnection ? t('automation.browserBackend.testingConnection') : t('automation.browserBackend.testConnection')}
              </button>
              {egoConnection ? (
                <p role="alert" className={egoConnection.ok ? 'text-muted-foreground' : 'text-destructive'}>
                  {egoConnection.ok
                    ? `${t('automation.browserBackend.connectionPassed')}${egoConnection.cliVersion ? ` (${egoConnection.cliVersion})` : ''}`
                    : egoConnection.message ?? t('automation.browserBackend.connectionFailed')}
                </p>
              ) : null}
            </div>
          ) : null}
          {browserBackendError ? (
            <p className="px-4 pb-4 text-xs text-destructive" role="alert">{browserBackendError}</p>
          ) : null}
        </SettingsCard>

      </SettingsSection>

      {hasBuiltinBrowserBridge() ? (
        <SettingsSection title={t('automation.builtinBrowser.title')}>
          <SettingsCard>
            <SettingsRow label={t('automation.builtinBrowser.label')}>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={status?.capabilities?.browser !== true || !builtinBrowserOwner}
                  className="rounded-lg border border-input px-3 py-2 text-xs text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                  onClick={() => {
                    setBuiltinBrowserStatus(null);
                    if (!builtinBrowserOwner) {
                      setBuiltinBrowserStatus(t('automation.builtinBrowser.errors.unavailable'));
                      return;
                    }
                    void openBuiltinBrowser(builtinBrowserOwner).then(
                      () => setBuiltinBrowserStatus(t('automation.builtinBrowser.opened')),
                      (error) => setBuiltinBrowserStatus(t(`automation.builtinBrowser.errors.${builtinBrowserFailure(error)}`)),
                    );
                  }}
                >
                  {t('automation.builtinBrowser.open')}
                </button>
              </div>
            </SettingsRow>
            {builtinBrowserStatus ? (
              <p className="px-4 pb-4 text-xs text-muted-foreground" role="status">{builtinBrowserStatus}</p>
            ) : null}
          </SettingsCard>
        </SettingsSection>
      ) : null}

      {!hideRemoteDevices && remoteDeviceSection}

      {/* Its own section, not a row buried in the browser card: host control
         is the one switch here that reaches the machine the app runs on.
         It renders even when /api/host/status could not be read, because a
         row that silently disappears reads as "this build has no such
         setting" - which is what a deployment without GAJAE_HOST_CONTROL
         sees, since the section still has to say why it is inert. */}
      <SettingsSection title={t('automation.hostControl.label')}>
        <SettingsCard divided>
          {/* Above the master switch on purpose: it describes the machine
             itself, and it stays visible so an operator can see what is there
             before turning host control on. Its switch is inert until the
             master switch below is on, since a capability cannot outlive it. */}
          {hostControl?.available === true ? (
            <SettingsRow
              label={t('automation.hostControl.hostInfo')}
              description={!detectingHost && shownOs
                ? <span role="status" className="font-medium text-foreground">{shownOs}</span>
                : t('automation.hostControl.hostInfoDescription')}
            >
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={() => void detectHostEnvironment()}
                  disabled={detectingHost || !hostReadOn}
                  className="rounded-lg border border-input px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {detectingHost ? t('automation.hostControl.detecting') : t('automation.hostControl.detect')}
                </button>
                <SettingsToggle
                  checked={hostReadOn}
                  disabled={hostControl?.enabled !== true}
                  onChange={(value) => void saveHostControl({ facts: value, discovery: value })}
                  ariaLabel={t('automation.hostControl.hostInfo')}
                />
              </div>
            </SettingsRow>
          ) : null}
          <SettingsRow label={t('automation.hostControl.enableLabel')}>
            <SettingsToggle
              checked={hostControl?.enabled === true}
              disabled={hostControl?.available !== true}
              onChange={(value) => void saveHostControl({ enabled: value })}
              ariaLabel={t('automation.hostControl.enableLabel')}
            />
          </SettingsRow>
          {hostControl === null ? (
            // Not role="status": this note is a standing explanation, and the
            // browser-launch status line is the only live one on the tab.
            <p className="px-4 py-3 text-xs text-muted-foreground">{t('automation.hostControl.statusFailed')}</p>
          ) : hostControl.available ? (
            <p className="px-4 py-3 text-xs text-muted-foreground" role="status">
              {hostControl.reachable
                ? t('automation.hostControl.socketReachable', { path: hostControl.socketPath })
                : t('automation.hostControl.socketUnreachable', { path: hostControl.socketPath })}
            </p>
          ) : (
            <p className="px-4 py-3 text-xs text-muted-foreground">{t('automation.hostControl.unavailable')}</p>
          )}
          {hostControl?.available === true && hostControl.enabled ? (
            <>
              {/* SSH is its own group because it is its own transport: the
                 socket path reaches a mounted daemon, this reaches a machine
                 the container has no socket for. The key is write-only, so the
                 card can say whether one is stored but never show it. */}
              <div className="border-b border-border bg-muted/20 py-1">
                <p className="px-4 pt-3 text-xs font-medium text-foreground">{t('automation.hostControl.sshGroup')}</p>
                <p className="px-4 pb-2 text-xs text-muted-foreground">{t('automation.hostControl.sshGroupDescription')}</p>
                <div className="ml-4 border-l border-border pl-1">
                  <SettingsRow label={t('automation.hostControl.sshHost')}>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        aria-label={t('automation.hostControl.sshHost')}
                        value={sshDraft.host}
                        placeholder={t('automation.hostControl.sshHostPlaceholder')}
                        onChange={(event) => setSshDraft((current) => ({ ...current, host: event.target.value }))}
                        onBlur={() => {
                          const next = sshDraft.host.trim();
                          if (next !== (hostControl.ssh?.host ?? '')) void saveHostControl({ sshHost: next });
                        }}
                        className={`${selectClass} sm:w-40`}
                      />
                      <input
                        aria-label={t('automation.hostControl.sshPort')}
                        value={sshDraft.port}
                        inputMode="numeric"
                        onChange={(event) => setSshDraft((current) => ({ ...current, port: event.target.value }))}
                        onBlur={() => {
                          const port = Number(sshDraft.port);
                          if (Number.isInteger(port) && port >= 1 && port <= 65535) {
                            if (port !== (hostControl.ssh?.port ?? 22)) void saveHostControl({ sshPort: port });
                          } else {
                            setSshDraft((current) => ({ ...current, port: String(hostControl.ssh?.port ?? 22) }));
                          }
                        }}
                        className={`${selectClass} w-20`}
                      />
                      <input
                        aria-label={t('automation.hostControl.sshUser')}
                        value={sshDraft.user}
                        onChange={(event) => setSshDraft((current) => ({ ...current, user: event.target.value }))}
                        onBlur={() => {
                          const next = sshDraft.user.trim();
                          if (next.length > 0 && next !== (hostControl.ssh?.user ?? 'root')) void saveHostControl({ sshUser: next });
                        }}
                        className={`${selectClass} sm:w-32`}
                      />
                    </div>
                  </SettingsRow>
                  <SettingsRow label={t('automation.hostControl.sshHostKey')}>
                    <div className="flex w-full flex-col gap-2 sm:w-80">
                      <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                        <input
                          aria-label={t('automation.hostControl.sshHostKey')}
                          value={sshDraft.hostKey}
                          placeholder={t('automation.hostControl.sshHostKeyPlaceholder')}
                          onChange={(event) => setSshDraft((current) => ({ ...current, hostKey: event.target.value }))}
                          onBlur={() => {
                            const next = sshDraft.hostKey.trim();
                            if (next !== (hostControl.ssh?.hostKey ?? '')) void saveHostControl({ sshHostKey: next });
                          }}
                          className={`${selectClass} min-w-0 flex-1 font-mono text-xs`}
                        />
                        {/* Reading another machine's key is how a second host
                            is added; it never touches this app's own key pair. */}
                        <button
                          type="button"
                          disabled={readingSshHostKey || sshDraft.host.trim().length === 0}
                          onClick={() => void readSshHostKey()}
                          className="rounded-lg border border-input px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {readingSshHostKey
                            ? t('automation.hostControl.sshHostKeyReading')
                            : t('automation.hostControl.sshHostKeyRead')}
                        </button>
                      </div>
                      {sshHostKeyError ? <p role="alert" className="text-xs text-destructive">{sshHostKeyError}</p> : null}
                    </div>
                  </SettingsRow>
                  <SettingsRow label={t('automation.hostControl.sshPrivateKey')}>
                    <div className="flex w-full flex-col gap-2 sm:w-80">
                      {/* A key is pasted, never read back here, so the box only
                          has to hold enough text to see the paste landed; two
                          rows keep it level with the fields above it. */}
                      <textarea
                        aria-label={t('automation.hostControl.sshPrivateKey')}
                        value={sshKeyDraft}
                        rows={2}
                        spellCheck={false}
                        placeholder={t('automation.hostControl.sshPrivateKeyPlaceholder')}
                        onChange={(event) => setSshKeyDraft(event.target.value)}
                        className={`${selectClass} font-mono text-xs`}
                      />
                      <div className="flex flex-wrap items-center justify-end gap-2">
                        {/* Reading the public key never rotates an existing identity. */}
                        <button
                          type="button"
                          disabled={generatingSshKeys}
                          onClick={() => void generateSshKeyPair()}
                          title={t('automation.hostControl.sshGenerateDescription')}
                          className="rounded-lg border border-input px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {generatingSshKeys
                            ? t('automation.hostControl.sshGenerating')
                            : hostControl.ssh?.keyPresent
                              ? t('automation.hostControl.sshShowPublicKey', { defaultValue: 'Show public key' })
                              : t('automation.hostControl.sshGenerateKeyPair')}
                        </button>
                        <button
                          type="button"
                          disabled={generatingSshKeys || sshKeyDraft.trim().length === 0}
                          onClick={() => {
                            // A pasted key replaces the pair the shown public key
                            // belonged to, so that copy must not outlive it.
                            setGeneratedSshPublicKey(null);
                            setSshFingerprint(null);
                            void saveHostControl({ sshPrivateKey: sshKeyDraft }).then((saved) => { if (saved) setSshKeyDraft(''); });
                          }}
                          className="rounded-lg border border-input px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          {t('automation.hostControl.sshPrivateKeySave')}
                        </button>
                        {hostControl.ssh?.keyPresent === true ? (
                          <button
                            type="button"
                            disabled={generatingSshKeys}
                            onClick={() => {
                              // Forgetting the private key drops the pair it
                              // belonged to, so a public key on screen that no
                              // longer has a matching private half goes too.
                              setGeneratedSshPublicKey(null);
                              setSshFingerprint(null);
                              setSshGenerateError(null);
                              void saveHostControl({ sshPrivateKey: '' });
                            }}
                            className="rounded-lg border border-destructive px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10"
                          >
                            {t('automation.hostControl.sshPrivateKeyClear')}
                          </button>
                        ) : null}
                      </div>
                      {generatedSshPublicKey ? (
                        <>
                          <textarea
                            aria-label={t('automation.hostControl.sshPublicKey')}
                            value={generatedSshPublicKey}
                            readOnly
                            rows={2}
                            spellCheck={false}
                            onFocus={(event) => event.currentTarget.select()}
                            className={`${selectClass} font-mono text-xs`}
                          />
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => void copySshPublicKey()}
                              className="rounded-lg border border-input px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
                            >
                              {sshPublicKeyCopied
                                ? t('automation.hostControl.sshCopied')
                                : t('automation.hostControl.sshCopyPublicKey')}
                            </button>
                          </div>
                          {sshFingerprint ? <p className="font-mono text-xs break-all text-muted-foreground">{sshFingerprint}</p> : null}
                          <p className="text-xs text-muted-foreground">{t('automation.hostControl.sshKeyPairReplaced')}</p>
                        </>
                      ) : null}
                      {sshGenerateError ? <p role="alert" className="text-xs text-destructive">{sshGenerateError}</p> : null}
                      <button
                        type="button"
                        disabled={testingSsh || generatingSshKeys || !hostControl.ssh?.keyPresent || !hostControl.ssh.host || !hostControl.ssh.hostKey || !(hostControl.capabilities.hostRead || hostControl.capabilities.hostWrite)}
                        onClick={() => void testSshConnection()}
                        className="self-end rounded-lg border border-input px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {testingSsh ? t('automation.hostControl.sshTesting', { defaultValue: 'Testing…' }) : t('automation.hostControl.sshTest', { defaultValue: 'Test connection' })}
                      </button>
                      {sshTest ? <p role="status" className={sshTest.ok ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'}>{sshTest.message}</p> : null}
                    </div>
                  </SettingsRow>
                  <SettingsRow label={t('automation.hostControl.hostRead')}>
                    <SettingsToggle
                      checked={hostControl.capabilities.hostRead === true}
                      onChange={(value) => void saveHostControl({ hostRead: value })}
                      ariaLabel={t('automation.hostControl.hostRead')}
                    />
                  </SettingsRow>
                  <SettingsRow label={t('automation.hostControl.hostWrite')}>
                    <SettingsToggle
                      checked={hostControl.capabilities.hostWrite === true}
                      onChange={(value) => void saveHostControl({ hostWrite: value })}
                      ariaLabel={t('automation.hostControl.hostWrite')}
                    />
                  </SettingsRow>
                  <SettingsRow label={t('automation.hostControl.sshPreauthorized')}>
                    <SettingsToggle
                      checked={hostControl.ssh?.writePreauthorized === true}
                      disabled={hostControl.capabilities.hostWrite !== true}
                      onChange={(value) => void saveHostControl({ sshWritePreauthorized: value })}
                      ariaLabel={t('automation.hostControl.sshPreauthorized')}
                    />
                  </SettingsRow>
                  {hostControl.ssh?.keyPresent !== true || !hostControl.ssh?.host || !hostControl.ssh?.hostKey ? (
                    <p className="px-4 py-2 text-xs text-muted-foreground">{t('automation.hostControl.sshIncomplete')}</p>
                  ) : null}
                </div>
              </div>
              {/* The group sits level with every other row; only its rows are
                 inset, under a rule, so the nesting is visible without
                 pushing the group itself to the right. Turned off, it hides
                 them and takes their grants with it. */}
              <SettingsRow
                label={t('automation.hostControl.dockerGroup')}
                description={t('automation.hostControl.dockerGroupDescription')}
              >
                <SettingsToggle
                  checked={dockerGroupOn}
                  onChange={(value) => void saveHostControl(
                    Object.fromEntries(DOCKER_ROWS.map((capability) => [capability, value])) as HostControlPatch,
                  )}
                  ariaLabel={t('automation.hostControl.dockerGroup')}
                />
              </SettingsRow>
              {dockerGroupOn ? (
                <div className="bg-muted/20 py-1">
                  <div className="ml-4 border-l border-border pl-1">
                    {DOCKER_ROWS.map((capability) => (
                      <SettingsRow
                        key={capability}
                        className="py-3"
                        label={t(`automation.hostControl.${capability}`)}
                      >
                        <SettingsToggle
                          checked={hostControl.capabilities[capability] === true}
                          onChange={(value) => void saveHostControl({ [capability]: value } as HostControlPatch)}
                          ariaLabel={t(`automation.hostControl.${capability}`)}
                        />
                      </SettingsRow>
                    ))}
                  </div>
                </div>
              ) : null}
              {/* The scope for everything that reaches further than a restart:
                 state changes, commands and file reads only touch containers
                 this list names. Empty means every container. */}
              <SettingsRow
                label={t('automation.hostControl.targets')}
                description={t('automation.hostControl.targetsDescription')}
              >
                <input
                  aria-label={t('automation.hostControl.targets')}
                  value={targetsDraft}
                  placeholder={t('automation.hostControl.targetsPlaceholder')}
                  onChange={(event) => setTargetsDraft(event.target.value)}
                  onBlur={() => {
                    const patterns = targetsDraft.split(',').map((value) => value.trim()).filter((value) => value.length > 0);
                    if (patterns.join('\u0000') !== hostControl.targets.join('\u0000')) void saveHostControl({ targets: patterns });
                  }}
                  className={`${selectClass} sm:w-64`}
                />
              </SettingsRow>
              {hostControlError ? <p role="alert" className="px-4 py-3 text-xs text-destructive">{hostControlError}</p> : null}
              {detectError ? <p role="alert" className="px-4 py-3 text-xs text-destructive">{detectError}</p> : null}
            </>
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('automation.grants')}>
        <SettingsCard>
          {allGrants.length === 0 ? (
            <div className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><ShieldCheck className="h-4 w-4" />{t('automation.noGrants')}</div>
          ) : allGrants.map((grant) => (
            <div key={`${grant.kind}:${grant.value}`} className="flex items-center justify-between gap-3 border-b border-border p-3 last:border-b-0">
              <div className="min-w-0"><p className="truncate text-sm text-foreground">{grant.value}</p><p className="text-xs text-muted-foreground">{t(`automation.${grant.kind}`)}</p></div>
              <button type="button" onClick={() => void revoke(grant.kind, grant.value)} aria-label={t('automation.revoke')} className="rounded-md p-2 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
        </SettingsCard>
      </SettingsSection>

    </div>
  );
}
