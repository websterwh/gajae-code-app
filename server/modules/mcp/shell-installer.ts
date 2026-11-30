/** Explicit, trusted HTTPS installers for single-executable CLI tools.
 * The downloaded script runs with the service's OS privileges, not in a sandbox.
 * Stage under an isolated HOME and only publish the verified standalone binary.
 */
export function shellInstallerSpec(spec: string): { name: string; url: string } {
  const match = /^([A-Za-z0-9][A-Za-z0-9._-]{0,63})=(https:\/\/\S+)$/u.exec(spec);
  const rawUrl = match?.[2] ?? spec;
  if (!rawUrl.startsWith('https://') || /\s/u.test(rawUrl)) throw new Error('Invalid shell package: use an HTTPS installer URL.');
  let url: URL;
  try { url = new URL(rawUrl); } catch { throw new Error('Invalid shell installer URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new Error('Shell installer must be a public HTTPS URL without credentials, query or fragment.');
  }
  // The official AGY script has a generic filename. For other installers,
  // prefer a meaningful filename, then the repository/parent or host label.
  const parts = url.pathname.split('/').filter(Boolean);
  const file = (parts.pop() ?? '').replace(/\.sh$/iu, '');
  const generic = /^(?:install(?:er)?|setup|bootstrap|get|cli)?$/iu;
  const inferred = ['antigravity.google', 'www.antigravity.google', 'agy.dev', 'www.agy.dev'].includes(url.hostname)
    ? 'agy'
    : [file, ...parts.reverse(), url.hostname.split('.')[0]].find(candidate => !generic.test(candidate) && safeShellName(candidate));
  const name = match?.[1] ?? inferred;
  if (!name || !safeShellName(name)) throw new Error('Invalid shell executable name; use executable=https://…/install.sh to specify one.');
  return { name, url: url.href };
}
export function safeShellName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u.test(name)
    && !['constructor', 'prototype', 'gjc', 'gjc-standalone'].includes(name);
}
const INSTALL = [
  'set -eu',
  'name="$1"; url="$2"; bin="$GJC_SHELL_BIN_DIR"',
  'mkdir -p "$bin"',
  'tmp=$(mktemp -d "$bin/.install.XXXXXXXX")',
  'trap \'rm -rf -- "$tmp"\' EXIT',
  'mkdir -p "$tmp/home/.local/bin"',
  'curl --fail --silent --show-error --location --proto "=https" --proto-redir "=https" --connect-timeout 15 --max-time 120 --output "$tmp/install.sh" -- "$url"',
  'timeout 600 env HOME="$tmp/home" XDG_CONFIG_HOME="$tmp/home/.config" XDG_DATA_HOME="$tmp/home/.local/share" XDG_CACHE_HOME="$tmp/home/.cache" XDG_BIN_HOME="$tmp/home/.local/bin" bash "$tmp/install.sh"',
  'candidate="$tmp/home/.local/bin/$name"',
  'if [ ! -f "$candidate" ]; then candidate="$tmp/home/bin/$name"; fi',
  '[ -f "$candidate" ] && [ -x "$candidate" ] || { echo "Installer must produce an executable in HOME/.local/bin or HOME/bin" >&2; exit 1; }',
  'cp -L -- "$candidate" "$tmp/new-binary"',
  'chmod 0755 "$tmp/new-binary"',
  'version=$(timeout 15 "$tmp/new-binary" --version 2>&1)',
  'printf "%s\\n" "$version" | grep -Eq "[0-9]+\\.[0-9]+" || { echo "Unable to detect a CLI version" >&2; exit 1; }',
  'mv -fT -- "$tmp/new-binary" "$bin/$name"',
].join('\n');
const VERIFY = '[ -f "$GJC_SHELL_BIN_DIR/$1" ] && [ -x "$GJC_SHELL_BIN_DIR/$1" ] && timeout 15 "$GJC_SHELL_BIN_DIR/$1" --version 2>&1';
const REMOVE = 'rm -f -- "$GJC_SHELL_BIN_DIR/$1"';
export function shellInstallCommand(spec: string): { command: string; args: string[] } {
  const { name, url } = shellInstallerSpec(spec);
  return { command: 'bash', args: ['-c', INSTALL, 'bash', name, url] };
}
export function shellVerifyCommand(name: string): { command: string; args: string[] } {
  if (!safeShellName(name)) throw new Error('Invalid shell executable name.');
  return { command: 'sh', args: ['-c', VERIFY, 'sh', name] };
}
export function shellRemoveCommand(name: string): { command: string; args: string[] } {
  if (!safeShellName(name)) throw new Error('Invalid shell executable name.');
  return { command: 'sh', args: ['-c', REMOVE, 'sh', name] };
}
