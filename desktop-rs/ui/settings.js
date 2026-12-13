'use strict';
const invoke = (name, args = {}) => window.__TAURI__.core.invoke(name, args);
const status = document.querySelector('#status');
function message(text, error = false) { status.textContent = text; status.classList.toggle('error', error); }
let signInRequested = false;
function button(text, handler) {
  const node = document.createElement('button');
  node.type = 'button'; node.textContent = text;
  node.addEventListener('click', handler);
  return node;
}
function showChoice(mode) {
  document.querySelector('#local-config').hidden = mode !== 'local';
  document.querySelector('#remote-config').hidden = mode !== 'remote';
  const server = document.querySelector('#server');
  const canSignIn = mode === 'remote' && (signInRequested || (server.value.trim() && server.checkValidity()));
  document.querySelector('#login-section').hidden = !canSignIn;
  document.querySelector('#sign-in').disabled = !server.value.trim() || !server.checkValidity();
  const modeStatus = document.querySelector('#mode-status');
  const savedMode = modeStatus.dataset.savedMode || '';
  const savedServerUrl = modeStatus.dataset.savedServerUrl || '';
  const remoteAddressChanged = mode === 'remote' && server.value.trim() !== savedServerUrl;
  if (!mode) modeStatus.textContent = 'Not configured yet';
  else if (mode !== savedMode || remoteAddressChanged) modeStatus.textContent = mode === 'local'
    ? 'Pending selection: standalone local (not saved)'
    : 'Pending connection: remote server (not saved)';
  else modeStatus.textContent = mode === 'local' ? 'Configured: standalone local' : 'Configured: remote server';
}
document.querySelectorAll('input[name="connection"]').forEach(input => input.addEventListener('change', () => {
  signInRequested = false;
  showChoice(input.value);
}));
document.querySelector('#server').addEventListener('input', () => {
  const selected = document.querySelector('input[name="connection"][value="remote"]').checked;
  if (selected) showChoice('remote');
});
function render(settings) {
  const local = settings.localMode === true;
  const configured = local || Boolean(settings.serverUrl);
  const mode = signInRequested && !local ? 'remote' : configured ? (local ? 'local' : 'remote') : '';
  document.querySelector('#connection-heading').textContent = configured ? 'Connection configuration' : 'Set up Gajae Desktop';
  document.querySelectorAll('input[name="connection"]').forEach(input => { input.checked = input.value === mode; });
  document.querySelector('#server').value = settings.serverUrl ?? '';
  document.querySelector('#mode-status').dataset.savedMode = configured ? mode : '';
  document.querySelector('#mode-status').dataset.savedServerUrl = settings.serverUrl ?? '';
  showChoice(mode);
  document.querySelector('#shared-folder-section').hidden = !configured || local;
  document.querySelector('#remote-control-section').hidden = !configured || local;
  document.querySelector('#start-local').textContent = local ? 'Open local Gajae' : 'Start local Gajae';
  document.querySelector('#remote').checked = settings.remoteControlEnabled === true;
  const folders = document.querySelector('#folders');
  folders.replaceChildren();
  for (const path of settings.sharedDirectories ?? []) {
    const row = document.createElement('li');
    const name = document.createElement('span'); name.textContent = path;
    row.append(name, button('Remove', async () => {
      try { render(await invoke('remove_shared_directory', { path })); message('Folder grant removed.'); }
      catch (error) { message(String(error), true); }
    }));
    folders.append(row);
  }
}
const login = document.querySelector('#sign-in');
const loginStatus = document.querySelector('#login-status');
window.addEventListener('gajae-sign-in-required', () => {
  signInRequested = true;
  document.querySelector('input[name="connection"][value="remote"]').checked = true;
  showChoice('remote');
  loginStatus.textContent = 'Choose Sign in with Pocket ID to continue in your system browser.';
  login.focus();
});
login.addEventListener('click', async () => {
  const field = document.querySelector('#server');
  if (!field.reportValidity()) return;
  const url = field.value;
  const controls = [login, field, document.querySelector('#server-form button'), document.querySelector('#remote')];
  controls.forEach(control => { control.disabled = true; });
  loginStatus.textContent = 'Complete sign-in in your system browser, then return here.';
  try {
    await invoke('connect_server', { url, configureOnly: true });
    render(await invoke('get_settings'));
    await invoke('sign_in_workspace', { url });
    signInRequested = false;
    render(await invoke('get_settings'));
    loginStatus.textContent = '';
  } catch (error) {
    loginStatus.textContent = String(error);
  } finally {
    controls.forEach(control => { control.disabled = false; });
  }
});
document.querySelector('#server-form').addEventListener('submit', async event => {
  event.preventDefault();
  try { await invoke('connect_server', { url: document.querySelector('#server').value }); render(await invoke('get_settings')); message('Connected to Gajae.'); }
  catch (error) { message(String(error), true); }
});
document.querySelector('#add-folder').addEventListener('click', async () => {
  try { const result = await invoke('pick_shared_directory'); if (result) { render(result); message('Folder grant saved.'); } }
  catch (error) { message(String(error), true); }
});
document.querySelector('#remote').addEventListener('change', async event => {
  const enabled = event.target.checked;
  event.target.disabled = true;
  const connect = document.querySelector('#server-form button');
  connect.disabled = true;
  login.disabled = true;
  message(enabled ? 'Opening Pocket ID in your system browser to authorize this computer…' : 'Stopping remote access…');
  try {
    if (enabled) {
      await invoke('connect_server', { url: document.querySelector('#server').value, configureOnly: true });
    }
    const outcome = await invoke('toggle_remote_control', { enabled });
    const settings = outcome.settings;
    render(settings);
    message(outcome.driverWarning ?? (settings.remoteControlEnabled ? 'This computer is enabled for remote control.' : 'Remote control disabled on this computer.'), Boolean(outcome.driverWarning));
  } catch (error) {
    try { render(await invoke('get_settings')); }
    catch { event.target.checked = !enabled; }
    message(String(error), true);
  } finally {
    connect.disabled = false;
    login.disabled = false;
    event.target.disabled = false;
  }
});
document.querySelector('#test-notification').addEventListener('click', async () => {
  try { await invoke('test_notification'); message('Notification requested from the OS.'); }
  catch (error) { message(String(error), true); }
});
invoke('get_settings').then(render).catch(error => message(String(error), true));

document.querySelector('#start-local').addEventListener('click', async event => {
  const control = event.currentTarget; control.disabled = true;
  message('Starting local Gajae…');
  try { await invoke('start_local'); render(await invoke('get_settings')); message('Local Gajae is running.'); }
  catch (error) { message(String(error), true); }
  finally { control.disabled = false; }
});

window.addEventListener('gajae-settings-shown', () => invoke('get_settings').then(render).catch(error => message(String(error), true)));
