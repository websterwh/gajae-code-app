export const COMPANION_PLATFORMS = [
  ['darwin-x64', 'macOS (Intel / x64)'],
  ['darwin-arm64', 'macOS (Apple Silicon)'],
  ['linux-x64', 'Linux (x64)'],
  ['linux-arm64', 'Linux (ARM64)'],
  ['windows-x64.exe', 'Windows (x64)'],
] as const;
type CompanionPlatform = typeof COMPANION_PLATFORMS[number][0];

export function detectCompanionPlatform(userAgent: string): CompanionPlatform {
  const arm = /arm64|aarch64|\barm\b/iu.test(userAgent);
  if (/Windows/iu.test(userAgent)) return 'windows-x64.exe';
  if (/Macintosh|Mac OS X/iu.test(userAgent)) return arm ? 'darwin-arm64' : 'darwin-x64';
  return arm ? 'linux-arm64' : 'linux-x64';
}

export function buildCompanionPairCommand(platform: CompanionPlatform, server: string, token: string): string {
  const executable = `gajae-agent-desktop-companion-${platform}`;
  const prefix = platform === 'windows-x64.exe' ? '.\\' : './';
  return `${prefix}${executable} --server=${server} --pair=${token}`;
}

