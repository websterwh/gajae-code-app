const { invoke } = window.__TAURI__.core;
const element = (id) => document.getElementById(id);
const connectingText = element('connectingText');
const form = element('connect');
const address = element('address');
const addressError = element('addressError');
const addLocal = element('addLocal');
const local = element('local');
const localAddress = element('localAddress');
const error = element('error');
const status = element('status');
const submitLabel = element('submitLabel');
const password = element('password');
const risk = element('risk');
const updater = element('updater');
const appVersion = element('appVersion');
const checkUpdateButton = element('checkUpdate');
const updateCard = element('updateCard');
const updateTitle = element('updateTitle');
const updateHint = element('updateHint');
const updateProgress = element('updateProgress');
const updateError = element('updateError');
const installUpdateButton = element('installUpdate');
const updateNote = element('updateNote');
let busy = false;
let pollTimer = null;
let fallbackTimer = null;

function setMode(mode) {
  document.body.dataset.mode = mode;
}

function clearFallbackTimer() {
  if (fallbackTimer !== null) {
    window.clearTimeout(fallbackTimer);
    fallbackTimer = null;
  }
}

function formatHost(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  try {
    const candidate = value.includes('://') ? value : `https://${value}`;
    return new URL(candidate).host || value;
  } catch {
    return value;
  }
}

function setBusy(value) {
  busy = value;
  form.setAttribute('aria-busy', String(value));
  // The button stays focusable, so screen readers keep their place.
  element('submit').setAttribute('aria-disabled', String(value));
  submitLabel.textContent = value ? 'Connecting…' : 'Connect';
  address.readOnly = value;
  localAddress.readOnly = value;
  addLocal.disabled = value;
}

function showLocal(shown) {
  local.hidden = !shown;
  addLocal.hidden = shown;
}

function showAddressError(text) {
  addressError.textContent = text;
  address.setAttribute('aria-invalid', String(text !== ''));
}

/** Shows what the user would accept; answers whether they did. */
function askAbout({ address: server, certificate, changed }) {
  const show = (id, text) => { element(id).textContent = text; };
  show('riskAddress', server);
  if (certificate) {
    show('riskTitle', changed ? 'The certificate has changed' : 'Certificate not trusted');
    show('riskText', `${changed
      ? 'This is not the certificate you accepted before. Someone may be intercepting the connection.'
      : 'This phone cannot confirm that this is your server.'
    } Continue only if this SHA-256 fingerprint matches the certificate on your server:`);
    // Eight bytes a line, to compare by eye.
    show('fingerprint', certificate.toUpperCase().match(/.{1,16}/g)
      .map((line) => line.match(/../g).join(':')).join('\n'));
  } else {
    show('riskTitle', 'Connection not encrypted');
    show('riskText', 'This server uses HTTP. Anyone on the network can read and change everything you send, including your password. Continue only on a network you trust.');
    show('fingerprint', '');
  }
  status.textContent = '';
  risk.returnValue = '';
  risk.showModal();
  // However else it closes, the answer is no.
  return new Promise((resolve) => {
    risk.addEventListener('close', () => {
      status.textContent = 'Connecting…';
      resolve(risk.returnValue === 'accept');
    }, { once: true });
  });
}

async function connect({ auto = false } = {}) {
  clearFallbackTimer();
  error.textContent = '';
  password.hidden = true;
  if (auto) {
    const host = formatHost(address.value);
    connectingText.textContent = host ? `Connecting to ${host}…` : 'Connecting…';
    setMode('connecting');
  }
  setBusy(true);
  status.textContent = 'Connecting…';
  let result = '';
  let succeeded = false;
  try {
    const attempt = {
      address: address.value.trim(),
      localAddress: localAddress.value.trim(),
      accepted: [],
      declined: [],
    };
    for (let prompt; (prompt = await invoke('connect', { attempt }));) {
      setMode('form');
      if (await askAbout(prompt)) {
        attempt.accepted.push({ address: prompt.address, certificate: prompt.certificate });
      } else {
        attempt.declined.push(prompt.address);
      }
    }
    succeeded = true;
    // This screen stays only while the sign-in tab is open, or if it was closed.
    result = 'Tap Connect to sign in again.';
    if (!auto) {
      password.hidden = false;
    }
  } catch (reason) {
    setMode('form');
    error.textContent = String(reason);
  } finally {
    setBusy(false);
    if (auto && succeeded) {
      // Avoid flashing the login form while the WebView navigates to the server.
      fallbackTimer = window.setTimeout(() => {
        fallbackTimer = null;
        setMode('form');
        status.textContent = result;
        password.hidden = false;
      }, 10_000);
    } else {
      status.textContent = result;
    }
  }
}

window.addEventListener('pagehide', clearFallbackTimer);

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy) return;
  if (!address.value.trim()) {
    showAddressError('Enter your server address.');
    address.focus();
    return;
  }
  // Puts the keyboard away, so the result is visible.
  if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
  void connect();
});

address.addEventListener('input', () => showAddressError(''));

addLocal.addEventListener('click', () => {
  showLocal(true);
  localAddress.focus();
});

element('accept').addEventListener('click', () => risk.close('accept'));
element('decline').addEventListener('click', () => risk.close());

password.addEventListener('click', () => {
  invoke('password_sign_in').catch((reason) => { error.textContent = String(reason); });
});

function stopUpdatePolling() {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function renderUpdate(info, { silentError = false } = {}) {
  updater.hidden = false;
  appVersion.textContent = info.version ? `v${info.version}` : '';
  const working = info.state === 'checking' || info.state === 'downloading'
    || info.state === 'verifying';
  checkUpdateButton.disabled = working || info.state === 'installing';
  installUpdateButton.disabled = working || info.state === 'installing';

  const hasLatest = Boolean(info.latest);
  updateCard.hidden = !hasLatest;
  updateProgress.hidden = info.state !== 'downloading' && info.state !== 'verifying';
  updateProgress.value = Number(info.progress || 0);
  updateError.textContent = '';
  updateNote.textContent = '';

  if (hasLatest) {
    updateTitle.textContent = `Update v${info.latest.version} available`;
    updateHint.textContent = info.shizukuReady
      ? 'Installs silently with Shizuku.'
      : 'Downloads, verifies SHA-256 and signature, then opens the Android installer.';
    if (info.state === 'downloading') {
      installUpdateButton.textContent = `Downloading… ${Number(info.progress || 0)}%`;
    } else if (info.state === 'verifying') {
      installUpdateButton.textContent = 'Verifying…';
    } else if (info.state === 'installing') {
      installUpdateButton.textContent = info.shizukuReady ? 'Installing with Shizuku…' : 'Opening installer…';
    } else if (info.state === 'needsPermission') {
      installUpdateButton.textContent = 'Install update';
      updateError.textContent = info.error || 'Allow installing unknown apps, then tap Install update.';
    } else if (info.state === 'error' && !silentError) {
      installUpdateButton.textContent = 'Retry install';
      updateError.textContent = info.error || 'Update failed.';
    } else {
      installUpdateButton.textContent = info.shizukuReady ? 'Install with Shizuku' : 'Install update';
    }
  } else if (info.state === 'checking') {
    updateNote.textContent = 'Checking for updates…';
  } else if (info.state === 'upToDate') {
    updateNote.textContent = 'Up to date.';
  } else if (info.state === 'error' && !silentError) {
    updateNote.textContent = info.error || 'Could not check for updates.';
  }

  if (info.state === 'downloading' || info.state === 'verifying') {
    if (pollTimer === null) {
      pollTimer = window.setInterval(() => {
        invoke('update_status').then((next) => renderUpdate(next), () => stopUpdatePolling());
      }, 300);
    }
  } else {
    stopUpdatePolling();
  }
}

async function runUpdateCheck({ silentError = false } = {}) {
  checkUpdateButton.disabled = true;
  if (!silentError) updateNote.textContent = 'Checking for updates…';
  try {
    renderUpdate(await invoke('check_update'), { silentError });
  } catch (reason) {
    checkUpdateButton.disabled = false;
    if (!silentError) updateNote.textContent = String(reason);
  }
}

checkUpdateButton.addEventListener('click', () => { void runUpdateCheck(); });

installUpdateButton.addEventListener('click', () => {
  installUpdateButton.disabled = true;
  checkUpdateButton.disabled = true;
  updateError.textContent = '';
  if (pollTimer === null) {
    pollTimer = window.setInterval(() => {
      invoke('update_status').then((next) => renderUpdate(next), () => stopUpdatePolling());
    }, 300);
  }
  invoke('install_update').then(
    (next) => renderUpdate(next),
    (reason) => {
      stopUpdatePolling();
      installUpdateButton.disabled = false;
      checkUpdateButton.disabled = false;
      updateError.textContent = String(reason);
    },
  );
});

invoke('update_status').then((info) => {
  renderUpdate(info, { silentError: true });
  void runUpdateCheck({ silentError: true });
}, () => {});

invoke('startup').then(({ server, localServer, autoConnect }) => {
  address.value = server || '';
  localAddress.value = localServer || '';
  showLocal(Boolean(localServer));
  if (autoConnect) {
    void connect({ auto: true });
  } else {
    setMode('form');
  }
}, (reason) => {
  setMode('form');
  error.textContent = String(reason);
});
