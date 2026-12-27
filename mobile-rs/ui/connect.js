const { invoke } = window.__TAURI__.core;
const form = document.getElementById('connect');
const address = document.getElementById('address');
const fallbackAddress = document.getElementById('fallbackAddress');
const error = document.getElementById('error');
const status = document.getElementById('status');
const password = document.getElementById('password');
const button = form.querySelector('button');

async function connect() {
  error.textContent = '';
  status.textContent = 'Connecting…';
  password.hidden = true;
  button.disabled = true;
  try {
    await invoke('connect', {
      address: address.value.trim(),
      fallbackAddress: fallbackAddress.value.trim(),
    });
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
