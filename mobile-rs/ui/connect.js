const { invoke } = window.__TAURI__.core;
const form = document.getElementById('connect');
const address = document.getElementById('address');
const fallbackAddress = document.getElementById('fallbackAddress');
const error = document.getElementById('error');
const status = document.getElementById('status');
const password = document.getElementById('password');
const button = form.querySelector('button');
const risk = document.getElementById('risk');
const accept = document.getElementById('accept');
const decline = document.getElementById('decline');

/** Shows what the user would accept; answers whether they did. */
function askAbout({ address: server, certificate, changed }) {
  const show = (id, text) => { document.getElementById(id).textContent = text; };
  show('riskAddress', server);
  if (certificate) {
    show('riskTitle', changed ? 'The certificate has changed' : 'Certificate not trusted');
    show('riskText', `${changed
      ? 'This is not the certificate you accepted before. Someone may be intercepting the connection.'
      : 'This phone cannot confirm that this is your server.'
    } Continue only if this SHA-256 fingerprint matches the certificate on your server:`);
    show('fingerprint', certificate.toUpperCase().match(/../g).join(':'));
  } else {
    show('riskTitle', 'Connection not encrypted');
    show('riskText', 'This server uses HTTP. Anyone on the network can read and change everything you send, including your password. Continue only on a network you trust.');
    show('fingerprint', '');
  }
  status.textContent = '';
  form.hidden = true;
  risk.hidden = false;
  decline.focus();
  return new Promise((resolve) => {
    accept.onclick = () => resolve(true);
    decline.onclick = () => resolve(false);
  }).finally(() => {
    risk.hidden = true;
    form.hidden = false;
    status.textContent = 'Connecting…';
  });
}

async function connect() {
  error.textContent = '';
  status.textContent = 'Connecting…';
  password.hidden = true;
  button.disabled = true;
  try {
    const attempt = {
      address: address.value.trim(),
      fallbackAddress: fallbackAddress.value.trim(),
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
    status.textContent = 'Tap Connect to sign in again.';
    password.hidden = false;
  } catch (reason) {
    status.textContent = '';
    error.textContent = String(reason);
  } finally {
    button.disabled = false;
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  void connect();
});

password.addEventListener('click', () => {
  invoke('password_sign_in').catch((reason) => { error.textContent = String(reason); });
});

invoke('startup').then(({ server, fallbackServer, autoConnect }) => {
  address.value = server;
  fallbackAddress.value = fallbackServer;
  if (autoConnect) void connect();
}, (reason) => { error.textContent = String(reason); });
