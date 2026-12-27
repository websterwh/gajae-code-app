const { invoke } = window.__TAURI__.core;
const form = document.getElementById('connect');
const address = document.getElementById('address');
const error = document.getElementById('error');
const button = form.querySelector('button');

// The Rust side owns address validation, including bare host names.
form.noValidate = true;

invoke('saved_server').then((saved) => {
  if (saved && !address.value) address.value = saved;
}, (reason) => { error.textContent = String(reason); });

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  error.textContent = '';
  button.disabled = true;
  try {
    await invoke('connect', { address: address.value });
  } catch (reason) {
    error.textContent = String(reason);
  } finally {
    button.disabled = false;
  }
});
