const { invoke } = window.__TAURI__.core;
const element = (id) => document.getElementById(id);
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
let busy = false;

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

async function connect() {
  error.textContent = '';
  password.hidden = true;
  setBusy(true);
  status.textContent = 'Connecting…';
  let result = '';
  try {
    const attempt = {
      address: address.value.trim(),
      localAddress: localAddress.value.trim(),
      accepted: [],
      declined: [],
    };
    for (let prompt; (prompt = await invoke('connect', { attempt }));) {
      if (await askAbout(prompt)) {
        attempt.accepted.push({ address: prompt.address, certificate: prompt.certificate });
      } else {
        attempt.declined.push(prompt.address);
      }
    }
    // This screen stays only while the sign-in tab is open, or if it was closed.
    result = 'Tap Connect to sign in again.';
    password.hidden = false;
  } catch (reason) {
    error.textContent = String(reason);
  } finally {
    setBusy(false);
    status.textContent = result;
  }
}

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

invoke('startup').then(({ server, localServer, autoConnect }) => {
  address.value = server;
  localAddress.value = localServer;
  showLocal(Boolean(localServer));
  if (autoConnect) void connect();
}, (reason) => { error.textContent = String(reason); });
