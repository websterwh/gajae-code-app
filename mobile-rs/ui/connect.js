const { invoke } = window.__TAURI__.core;
const form = document.getElementById('connect');
const address = document.getElementById('address');
const error = document.getElementById('error');
const status = document.getElementById('status');
const password = document.getElementById('password');
const button = form.querySelector('button');

// The Rust side owns address validation, including bare host names.
form.noValidate = true;

async function connect() {
  error.textContent = '';
  status.textContent = 'Connecting…';
  button.disabled = true;
  try {
    await invoke('connect', { address: address.value });
    // This screen stays only while sign-in happens in the browser.
    status.textContent = 'If your browser opened, finish signing in there.';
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

invoke('startup').then(({ server, autoConnect }) => {
  if (server) address.value = server;
  if (autoConnect) void connect();
}, (reason) => { error.textContent = String(reason); });
