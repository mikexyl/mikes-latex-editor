// Settings › AI agents: set the project up so agents edit and compile through the editor
// (server/agents.ts writes .mcp.json, a Claude Code hook and a note in AGENTS.md / CLAUDE.md).
import { api } from './api.ts';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

async function refresh() {
  try {
    const s = await api.agentsStatus();
    $('set-agents-state').textContent = s.connected ? 'Connected' : '';
    $('set-agents-setup').textContent = s.connected ? 'Set up again' : 'Connect AI agents';
    $('set-agents-remove').hidden = !s.connected;
    $('set-agents-hint').textContent = s.connected
      ? `Claude Code started in this project uses the editor's tools (restart a session that was already running). Other agents: MCP server ${s.url}${s.headers ? `, headers in ${s.headers}` : ''}.`
      : 'Let Claude Code and other agents edit and compile this project through the editor: their edits merge with yours and with each other\'s, show up live, and compiles know the review macros.';
  } catch { /* the browser version without agents support: leave the section as it is */ }
}

export function initAgents() {
  void refresh();
  const status = $('set-agents-status');
  $('set-agents-setup').onclick = async () => {
    status.textContent = 'Setting up…';
    try {
      const { changed } = await api.agentsSetup();
      status.textContent = `Done: updated ${changed.join(', ')}. The two config files are kept out of git.`;
    } catch (e) { status.textContent = (e as Error).message; }
    void refresh();
  };
  $('set-agents-remove').onclick = async () => {
    status.textContent = 'Disconnecting…';
    try {
      const { changed } = await api.agentsRemove();
      status.textContent = changed.length ? `Removed the editor's entries from ${changed.join(', ')}.` : 'Nothing to remove.';
    } catch (e) { status.textContent = (e as Error).message; }
    void refresh();
  };
}
