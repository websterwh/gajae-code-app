import { DESKTOP_TOOL_NAMES } from '../../../shared/desktopToolNames.js';

/**
 * The reviewed subset of agent-desktop's `desktop_*` MCP tools.
 *
 * This list is policy data, not a transport: it is used to accept a tool name
 * from a paired companion and to reject anything outside the reviewed surface.
 */
export const AGENT_DESKTOP_SAFE_TOOLS = DESKTOP_TOOL_NAMES;

export type AgentDesktopSafeTool = (typeof AGENT_DESKTOP_SAFE_TOOLS)[number];

export type AgentDesktopStatus = {
  installed: boolean;
  version?: string;
  daemon: 'running' | 'stopped' | 'unknown';
  schemaSupported?: boolean;
  error?: string;
};

export function isAgentDesktopSafeTool(value: unknown): value is AgentDesktopSafeTool {
  return typeof value === 'string' && (AGENT_DESKTOP_SAFE_TOOLS as readonly string[]).includes(value);
}
