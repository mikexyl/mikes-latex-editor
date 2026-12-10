// AI agents (Claude Code, Codex, …) working on a project through the app instead of around it:
//
// - /mcp: a Model Context Protocol server (streamable HTTP, JSON responses). Agents read, edit and
//   write files and compile through the app. Edits are text replacements applied one at a time per
//   file against what's on disk then, so several agents (and the user) can work on one file at once;
//   only two edits of the very same text collide, and that one is refused, not lost. Compiles go
//   through the app's compile, which defines the editor's review macros (\revnote, …).
// - /api/events: open editor windows hear about agent edits and compiles, and show them at once
//   (merged with the user's unsaved typing; see web/src/main.ts).
// - /api/agent-hook: a Claude Code PreToolUse hook. Edits of the paper's files with the agent's own
//   tools, and running latexmk itself, are turned back with a pointer to these tools.
// - /api/agents/setup: writes the project's .mcp.json, the hook and a note for other agents.
//
// The desktop app refuses requests without its window's secret; agents use a second, long-lived
// secret instead, kept in a file only the user can read (agentHeaders), which .mcp.json and the hook
// read from there. It allows these routes only.
import express from 'express';
import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import type { CompileResult } from './compile.ts';

export type AgentDeps = {
  /** Projects open in this session, then recent ones: where agents may work. */
  projects(): Promise<string[]>;
  /** Make a project known to the server (as POST /api/projects/open does). */
  openProject(dir: string): Promise<void>;
  /** The project's main .tex files, relative to its root. */
  mains(root: string): Promise<string[]>;
  compile(root: string, main: string): Promise<CompileResult>;
  port(): number;
  /** Secret agents must send (Authorization: Bearer …), or null to allow any local request. */
  token: string | null;
  /** Files holding the agents' headers: JSON (for .mcp.json's headersHelper) and curl's -H @file. */
  headerFiles: { json: string; curl: string } | null;
};

// ---------- one writer at a time per file ----------
const locks = new Map<string, Promise<unknown>>();
/** Run `fn` with the file locked: writes of one file (agents' and the editor's) never interleave. */
export function withFileLock<T>(abs: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(abs) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(abs, next);
  void next.finally(() => { if (locks.get(abs) === next) locks.delete(abs); }).catch(() => {});
  return next;
}

// ---------- events for editor windows ----------
export type AgentEvent =
  | { type: 'file'; path: string; content: string; mtime: number; edits?: Edit[]; agent: string }
  | { type: 'compiled'; main: string; ok: boolean; agent: string };
type Edit = { old_string: string; new_string: string; replace_all?: boolean };

const listeners = new Map<string, Set<express.Response>>();
function emit(root: string, ev: AgentEvent) {
  for (const res of listeners.get(root) ?? []) res.write(`data: ${JSON.stringify(ev)}\n\n`);
}

/** Text edits, applied in order. Throws (and changes nothing) if one can't be applied exactly. */
export function applyEdits(content: string, edits: Edit[]): { content: string; count: number } {
  let text = content;
  let count = 0;
  edits.forEach((e, i) => {
    const which = edits.length > 1 ? ` (edit ${i + 1})` : '';
    if (typeof e.old_string !== 'string' || typeof e.new_string !== 'string') throw new Error(`old_string and new_string must be strings${which}.`);
    if (e.old_string === '') throw new Error(`old_string is empty${which}. To create a file or replace all of it, use write_file.`);
    if (e.old_string === e.new_string) throw new Error(`old_string and new_string are the same${which}.`);
    const n = text.split(e.old_string).length - 1;
    if (n === 0) throw new Error(`old_string not found${which}. The file may have changed since you read it (the user or another agent); read it again.`);
    if (n > 1 && !e.replace_all) throw new Error(`old_string occurs ${n} times${which}. Give more surrounding text to pick one, or set replace_all.`);
    text = e.replace_all ? text.split(e.old_string).join(e.new_string) : text.replace(e.old_string, () => e.new_string);
    count += e.replace_all ? n : 1;
  });
  return { content: text, count };
}

const TEX_FILE = /\.(tex|bib|sty|cls|bst|ltx|dtx|bbx|cbx)$/i;
const TEXT_FILE = /\.(tex|bib|sty|cls|bst|ltx|dtx|bbx|cbx|txt|md|cfg|def|clo|ist|csv|dat|json|ya?ml|py|sh)$/i;

const INSTRUCTIONS = `Mike's Quill is the LaTeX editor the user has this paper open in. Use these tools for the paper's files:
- edit_file instead of your own edit tool: same old_string/new_string, applied to the file as it is now, so your edit merges with the user's typing and other agents' edits instead of overwriting them. The user sees it live.
- write_file to create a file or replace one entirely.
- compile instead of running latexmk/pdflatex yourself: it uses the app's TeX and defines the editor's review macros (\\revnote and others), which a plain latexmk doesn't know. It returns the errors and warnings with file and line.
Paths may be absolute or relative to the project. If old_string isn't found, the file changed since you read it: read it again (read_file or your own read tool) and retry.`;

const TOOLS = [
  {
    name: 'list_projects',
    description: "The LaTeX projects the editor knows: open ones first, then recent. Each has its folder and main .tex files.",
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'read_file',
    description: 'Read a file of a project as it is now, with line numbers (like cat -n). Use offset/limit (1-based lines) for long files.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path (best), or relative to the project.' },
        offset: { type: 'number', description: 'First line to return (1-based).' },
        limit: { type: 'number', description: 'How many lines to return.' },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'edit_file',
    description: 'Edit a file by replacing exact text, like your own edit tool, but applied to the file as it is now (edits from the user and other agents are kept). Each old_string must occur exactly once unless replace_all is set. Several edits are applied in order, all or none.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path (best), or relative to the project.' },
        old_string: { type: 'string', description: 'Text to replace (one edit). Copy it exactly, without line numbers.' },
        new_string: { type: 'string', description: 'Replacement text (one edit).' },
        replace_all: { type: 'boolean', description: 'Replace every occurrence of old_string (one edit).' },
        edits: {
          type: 'array',
          description: 'Several edits, applied in order (instead of old_string/new_string).',
          items: {
            type: 'object',
            properties: { old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } },
            required: ['old_string', 'new_string'],
            additionalProperties: false,
          },
        },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'write_file',
    description: 'Create a file, or replace all of it. For changes to an existing file prefer edit_file, which keeps edits others make meanwhile.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path (best), or relative to the project.' },
        content: { type: 'string' },
      },
      required: ['path', 'content'],
      additionalProperties: false,
    },
  },
  {
    name: 'compile',
    description: "Compile the paper with the editor's TeX and review macros. Give the main .tex file, or any file of the project (its main file is used). Returns success, the PDF's path, and errors/warnings with file and line. Open editor windows show the new PDF.",
    inputSchema: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Main .tex file, or any file in the project. Absolute, or relative to the project.' } },
      required: ['path'],
      additionalProperties: false,
    },
  },
];

class ToolError extends Error {}

/** The project holding `p` (absolute, or relative to the only/first open project), and the path in it. */
async function locate(deps: AgentDeps, p: unknown): Promise<{ root: string; abs: string; rel: string }> {
  if (typeof p !== 'string' || !p.trim()) throw new ToolError('path is required.');
  const roots = await deps.projects();
  let abs: string;
  if (path.isAbsolute(p)) abs = path.resolve(p);
  else {
    if (!roots.length) throw new ToolError('No project is open in Mike\'s Quill. Give an absolute path.');
    // The first project that has this file (a new file: the project opened last).
    abs = path.resolve(roots.find((r) => existsSync(path.resolve(r, p))) ?? roots[0], p);
  }
  const root = roots
    .filter((r) => abs === r || abs.startsWith(r + path.sep))
    .sort((a, b) => b.length - a.length)[0];
  if (!root) {
    throw new ToolError(`${abs} isn't in a project Mike's Quill knows. Open its folder in the editor first (projects: ${roots.slice(0, 5).join(', ') || 'none'}).`);
  }
  await deps.openProject(root);
  const rel = path.relative(root, abs).split(path.sep).join('/');
  if (!rel || rel.split('/').some((s) => s === '.git' || s === '..')) throw new ToolError(`Not a file the editor manages: ${abs}`);
  return { root, abs, rel };
}

async function mainFor(deps: AgentDeps, root: string, rel: string): Promise<string> {
  const mains = await deps.mains(root);
  if (mains.includes(rel)) return rel;
  if (!mains.length) throw new ToolError('No main .tex file (one with \\documentclass) in this project.');
  // The main file that \input's or \include's this one, else the first.
  const stem = rel.replace(/\.tex$/, '');
  for (const m of mains) {
    try {
      const text = await fs.readFile(path.join(root, m), 'utf8');
      const fromMain = path.relative(path.dirname(m), stem).split(path.sep).join('/');
      if (new RegExp(`\\\\(?:input|include|subfile)\\s*\\{\\s*(?:\\./)?${fromMain.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.tex)?\\s*\\}`).test(text)) return m;
    } catch { /* unreadable: skip */ }
  }
  return mains[0];
}

async function callTool(deps: AgentDeps, name: string, args: Record<string, unknown>, agent: string): Promise<string> {
  switch (name) {
    case 'list_projects': {
      const roots = await deps.projects();
      const lines = await Promise.all(roots.map(async (r) => {
        const mains = await deps.mains(r).catch(() => []);
        return `${r}${mains.length ? `  (main: ${mains.join(', ')})` : ''}`;
      }));
      return lines.join('\n') || 'No projects.';
    }
    case 'read_file': {
      const { abs, rel } = await locate(deps, args.path);
      let text: string;
      try { text = await fs.readFile(abs, 'utf8'); } catch { throw new ToolError(`No such file: ${rel}`); }
      const lines = text.split('\n');
      const from = Math.max(1, Math.floor(Number(args.offset) || 1));
      const to = args.limit ? Math.min(lines.length, from - 1 + Math.max(1, Math.floor(Number(args.limit)))) : lines.length;
      const width = String(to).length;
      const body = lines.slice(from - 1, to).map((l, i) => `${String(from + i).padStart(width)}\t${l}`).join('\n');
      return `${rel} (lines ${from}–${to} of ${lines.length}):\n${body}`;
    }
    case 'edit_file': {
      const { root, abs, rel } = await locate(deps, args.path);
      const edits: Edit[] = Array.isArray(args.edits) && args.edits.length
        ? (args.edits as Edit[])
        : [{ old_string: args.old_string as string, new_string: args.new_string as string, replace_all: args.replace_all === true }];
      return withFileLock(abs, async () => {
        let before: string;
        try { before = await fs.readFile(abs, 'utf8'); } catch { throw new ToolError(`No such file: ${rel}. Use write_file to create it.`); }
        let after: { content: string; count: number };
        try { after = applyEdits(before, edits); } catch (e) { throw new ToolError(`${rel}: ${(e as Error).message}`); }
        await fs.writeFile(abs, after.content, 'utf8');
        const mtime = (await fs.stat(abs)).mtimeMs;
        emit(root, { type: 'file', path: rel, content: after.content, mtime, edits, agent });
        return `Edited ${rel} (${after.count} replacement${after.count === 1 ? '' : 's'}).`;
      });
    }
    case 'write_file': {
      const { root, abs, rel } = await locate(deps, args.path);
      if (typeof args.content !== 'string') throw new ToolError('content must be a string.');
      if (!TEXT_FILE.test(rel)) throw new ToolError(`${rel}: only text files (.tex, .bib, .sty, …) can be written.`);
      const content = args.content;
      return withFileLock(abs, async () => {
        const existed = existsSync(abs);
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, content, 'utf8');
        const mtime = (await fs.stat(abs)).mtimeMs;
        emit(root, { type: 'file', path: rel, content, mtime, agent });
        return `${existed ? 'Replaced' : 'Created'} ${rel} (${content.split('\n').length} lines).`;
      });
    }
    case 'compile': {
      const { root, rel } = await locate(deps, args.path);
      const main = await mainFor(deps, root, rel);
      const r = await deps.compile(root, main);
      emit(root, { type: 'compiled', main, ok: r.ok, agent });
      const errors = r.problems.filter((p) => p.level === 'error');
      const warnings = r.problems.filter((p) => p.level !== 'error');
      const fmt = (p: CompileResult['problems'][number]) => `${p.file ? `${p.file}${p.line ? `:${p.line}` : ''}: ` : ''}${p.message}`;
      const pdf = path.join(root, main.replace(/\.tex$/, '.pdf'));
      const out = [
        `${r.ok ? 'Compiled' : 'Compiled with errors'}: ${main} in ${(r.durationMs / 1000).toFixed(1)}s. ${r.pdf ? `PDF: ${pdf}` : 'No PDF was produced.'}`,
        errors.length ? `Errors (${errors.length}):\n${errors.slice(0, 30).map(fmt).join('\n')}` : 'No errors.',
        warnings.length ? `Warnings (${warnings.length}):\n${warnings.slice(0, 30).map(fmt).join('\n')}${warnings.length > 30 ? '\n…' : ''}` : '',
      ];
      return out.filter(Boolean).join('\n\n');
    }
    default:
      throw new ToolError(`Unknown tool: ${name}`);
  }
}

// ---------- MCP over HTTP (JSON-RPC; one JSON response per request) ----------
type Rpc = { jsonrpc: '2.0'; id?: string | number | null; method?: string; params?: Record<string, unknown> };
const sessions = new Map<string, { agent: string; at: number }>();

async function handleRpc(deps: AgentDeps, msg: Rpc, session: string | undefined, setSession: (id: string) => void): Promise<object | null> {
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id ?? null, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (msg.id === undefined || msg.id === null) return null; // a notification: nothing to answer
  const agent = (session && sessions.get(session)?.agent) || 'An agent';
  switch (msg.method) {
    case 'initialize': {
      const id = crypto.randomUUID();
      const info = (msg.params?.clientInfo ?? {}) as { name?: string };
      sessions.set(id, { agent: info.name || 'An agent', at: Date.now() });
      for (const [k, s] of sessions) if (Date.now() - s.at > 7 * 86_400_000) sessions.delete(k);
      setSession(id);
      return reply({
        protocolVersion: typeof msg.params?.protocolVersion === 'string' ? msg.params.protocolVersion : '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'mikes-quill', title: "Mike's Quill", version: '1' },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      const name = String(msg.params?.name ?? '');
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      try {
        return reply({ content: [{ type: 'text', text: await callTool(deps, name, args, agent) }] });
      } catch (e) {
        return reply({ content: [{ type: 'text', text: (e as Error).message }], isError: true });
      }
    }
    case 'resources/list': return reply({ resources: [] });
    case 'prompts/list': return reply({ prompts: [] });
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

// ---------- the hook: point agents at the tools ----------
async function hookDecision(deps: AgentDeps, body: Record<string, unknown>): Promise<object | null> {
  if (body.hook_event_name && body.hook_event_name !== 'PreToolUse') return null;
  const tool = String(body.tool_name ?? '');
  const input = (body.tool_input ?? {}) as Record<string, unknown>;
  const roots = await deps.projects();
  const inProject = (p: string) => roots.some((r) => p === r || p.startsWith(r + path.sep));
  const deny = (reason: string) => ({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason },
  });
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool)) {
    const file = String(input.file_path ?? input.notebook_path ?? '');
    if (!file || !TEX_FILE.test(file)) return null;
    const abs = path.resolve(String(body.cwd ?? '/'), file);
    if (!inProject(abs)) return null;
    return deny(`${path.basename(abs)} is open in Mike's Quill, the user's LaTeX editor. Make this change with the mikes-quill MCP tools instead: mcp__mikes-quill__edit_file takes the same old_string/new_string (or edits: [...]) and applies it to the file as it is now, so it merges with the user's typing and other agents' edits; mcp__mikes-quill__write_file creates or replaces a file. If those tools aren't available, ask the user to approve the mikes-quill MCP server (/mcp in Claude Code).`);
  }
  if (tool === 'Bash') {
    const cmd = String(input.command ?? '');
    if (!/(^|[\s;&|(])(latexmk|pdflatex|xelatex|lualatex)(\s|$)/.test(cmd)) return null;
    const cwd = String(body.cwd ?? '');
    const mentions = roots.some((r) => cmd.includes(r));
    if (!(cwd && inProject(path.resolve(cwd))) && !mentions) return null;
    return deny("Compile this paper with the mikes-quill MCP tool mcp__mikes-quill__compile instead of running LaTeX yourself. It uses the editor's TeX and defines the editor's review macros (\\revnote and others), so it won't fail on them, and it returns the errors with file and line. Give it the main .tex file or any file of the project.");
  }
  return null;
}

// ---------- setting a project up for agents ----------
const MARK_START = '<!-- mikes-quill:start -->';
const MARK_END = '<!-- mikes-quill:end -->';
const NOTE = `${MARK_START}
## Editing with Mike's Quill

This paper is edited in Mike's Quill, a LaTeX editor that offers an MCP server named \`mikes-quill\`. When its tools are available:

- Edit \`.tex\`, \`.bib\` and \`.sty\` files with \`edit_file\` (same \`old_string\`/\`new_string\` as a normal edit tool) or \`write_file\`, not by writing the files directly. Edits then merge with the user's typing and with other agents working at the same time.
- Compile with the \`compile\` tool, not \`latexmk\`/\`pdflatex\`: it defines the editor's review macros (\`\\revnote\` and others) and returns errors with file and line.
${MARK_END}`;

const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

async function readJson(file: string): Promise<Record<string, unknown>> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as Record<string, unknown>; }
  catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw new Error(`${path.basename(file)} isn't valid JSON, so it was left alone: ${(e as Error).message}`);
  }
}
async function writeJson(file: string, value: unknown) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, `${JSON.stringify(value, null, 2)}\n`);
}

type HookEntry = { matcher?: string; hooks?: { type?: string; command?: string }[] };
const isOurHook = (h: HookEntry) => (h.hooks ?? []).some((x) => (x.command ?? '').includes('/api/agent-hook'));

export async function agentSetupStatus(root: string): Promise<{ connected: boolean }> {
  const mcp = await readJson(path.join(root, '.mcp.json')).catch(() => ({}) as Record<string, unknown>);
  return { connected: !!(mcp.mcpServers as Record<string, unknown> | undefined)?.['mikes-quill'] };
}

/** Write (or update) .mcp.json, the hook in .claude/settings.local.json and the note; returns what changed. */
export async function setUpAgents(deps: AgentDeps, root: string): Promise<string[]> {
  const url = `http://127.0.0.1:${deps.port()}`;
  const changed: string[] = [];

  const mcpFile = path.join(root, '.mcp.json');
  const mcp = await readJson(mcpFile);
  const servers = (mcp.mcpServers ?? {}) as Record<string, unknown>;
  servers['mikes-quill'] = {
    type: 'http',
    url: `${url}/mcp`,
    ...(deps.headerFiles ? { headersHelper: `cat ${shq(deps.headerFiles.json)}` } : {}),
  };
  mcp.mcpServers = servers;
  await writeJson(mcpFile, mcp);
  changed.push('.mcp.json');

  const settingsFile = path.join(root, '.claude', 'settings.local.json');
  const settings = await readJson(settingsFile);
  const hooks = (settings.hooks ?? {}) as Record<string, HookEntry[]>;
  const auth = deps.headerFiles ? ` -H @${shq(deps.headerFiles.curl)}` : '';
  hooks.PreToolUse = [
    ...(hooks.PreToolUse ?? []).filter((h) => !isOurHook(h)),
    {
      matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash',
      hooks: [{ type: 'command', command: `curl -s -m 3${auth} -H 'Content-Type: application/json' --data-binary @- ${url}/api/agent-hook || true` }],
    },
  ];
  settings.hooks = hooks;
  const enabled = new Set((settings.enabledMcpjsonServers as string[] | undefined) ?? []);
  enabled.add('mikes-quill');
  settings.enabledMcpjsonServers = [...enabled];
  await writeJson(settingsFile, settings);
  changed.push('.claude/settings.local.json');

  // The note, for agents that read AGENTS.md / CLAUDE.md (Codex, Cursor, …).
  const notes = ['AGENTS.md', 'CLAUDE.md'].filter((f) => existsSync(path.join(root, f)));
  for (const f of notes.length ? notes : ['AGENTS.md']) {
    const file = path.join(root, f);
    const text = existsSync(file) ? await fs.readFile(file, 'utf8') : '';
    const re = new RegExp(`${MARK_START}[\\s\\S]*?${MARK_END}`);
    const next = re.test(text) ? text.replace(re, NOTE) : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${text ? '\n' : ''}${NOTE}\n`;
    if (next !== text) { await fs.writeFile(file, next); changed.push(f); }
  }

  // The two config files name this machine's paths: keep them out of git.
  await excludeFromGit(root, ['.mcp.json', '.claude/settings.local.json']);
  return changed;
}

/** Undo setUpAgents: take our entries out again, leaving anything else in those files. */
export async function removeAgents(root: string): Promise<string[]> {
  const changed: string[] = [];
  const mcpFile = path.join(root, '.mcp.json');
  if (existsSync(mcpFile)) {
    const mcp = await readJson(mcpFile);
    const servers = (mcp.mcpServers ?? {}) as Record<string, unknown>;
    if (servers['mikes-quill']) {
      delete servers['mikes-quill'];
      if (Object.keys(servers).length || Object.keys(mcp).length > 1) await writeJson(mcpFile, mcp);
      else await fs.rm(mcpFile);
      changed.push('.mcp.json');
    }
  }
  const settingsFile = path.join(root, '.claude', 'settings.local.json');
  if (existsSync(settingsFile)) {
    const settings = await readJson(settingsFile);
    const hooks = (settings.hooks ?? {}) as Record<string, HookEntry[]>;
    if (hooks.PreToolUse) {
      hooks.PreToolUse = hooks.PreToolUse.filter((h) => !isOurHook(h));
      if (!hooks.PreToolUse.length) delete hooks.PreToolUse;
    }
    if (!Object.keys(hooks).length) delete settings.hooks;
    if (Array.isArray(settings.enabledMcpjsonServers)) {
      settings.enabledMcpjsonServers = (settings.enabledMcpjsonServers as string[]).filter((s) => s !== 'mikes-quill');
      if (!(settings.enabledMcpjsonServers as string[]).length) delete settings.enabledMcpjsonServers;
    }
    if (Object.keys(settings).length) await writeJson(settingsFile, settings);
    else {
      await fs.rm(settingsFile);
      await fs.rmdir(path.dirname(settingsFile)).catch(() => {}); // .claude/, if nothing else is in it
    }
    changed.push('.claude/settings.local.json');
  }
  for (const f of ['AGENTS.md', 'CLAUDE.md']) {
    const file = path.join(root, f);
    if (!existsSync(file)) continue;
    const text = await fs.readFile(file, 'utf8');
    const next = text.replace(new RegExp(`\\n*${MARK_START}[\\s\\S]*?${MARK_END}\\n?`), '\n').replace(/\n+$/, '\n');
    if (next === text) continue;
    if (next.trim()) await fs.writeFile(file, next); else await fs.rm(file);
    changed.push(f);
  }
  return changed;
}

async function excludeFromGit(root: string, files: string[]) {
  // The repository holding the project (it may be a subfolder of one).
  let dir = root;
  while (!existsSync(path.join(dir, '.git'))) {
    const up = path.dirname(dir);
    if (up === dir) return;
    dir = up;
  }
  const gitDir = path.join(dir, '.git');
  try { if (!(await fs.stat(gitDir)).isDirectory()) return; } catch { return; }
  const exclude = path.join(gitDir, 'info', 'exclude');
  let text = '';
  try { text = readFileSync(exclude, 'utf8'); } catch { /* none yet */ }
  const prefix = path.relative(dir, root).split(path.sep).join('/');
  const lines = files.map((f) => `/${prefix ? `${prefix}/` : ''}${f}`).filter((l) => !text.split('\n').includes(l));
  if (!lines.length) return;
  await fs.mkdir(path.dirname(exclude), { recursive: true });
  await fs.writeFile(exclude, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${lines.join('\n')}\n`);
}

// ---------- routes ----------

/** /mcp and /api/agent-hook: for agents, with their own secret. Mount before the window's token check. */
export function agentRoutes(deps: AgentDeps): express.Router {
  const r = express.Router();
  const authorized = (req: express.Request) => {
    if (!deps.token) return true;
    const got = req.get('Authorization') ?? '';
    const want = `Bearer ${deps.token}`;
    return got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want));
  };
  // A web page can't reach these: a browser sends an Origin header (and the JSON body needs a CORS
  // preflight, which is never answered).
  const notFromBrowser = (req: express.Request) => {
    const origin = req.get('Origin');
    return !origin || /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
  };
  const json = express.json({ limit: '20mb' });

  r.post('/mcp', json, async (req, res) => {
    if (!notFromBrowser(req)) { res.status(403).json({ error: 'forbidden' }); return; }
    if (!authorized(req)) { res.status(401).json({ jsonrpc: '2.0', id: null, error: { code: -32001, message: "Unauthorized: Mike's Quill's agent key is missing or wrong. Set the project up again from the editor (Settings › AI agents)." } }); return; }
    const session = req.get('Mcp-Session-Id') ?? undefined;
    const setSession = (id: string) => res.setHeader('Mcp-Session-Id', id);
    const body = req.body as Rpc | Rpc[];
    try {
      if (Array.isArray(body)) {
        const out = (await Promise.all(body.map((m) => handleRpc(deps, m, session, setSession)))).filter(Boolean);
        if (out.length) res.json(out); else res.status(202).end();
      } else {
        const out = await handleRpc(deps, body, session, setSession);
        if (out) res.json(out); else res.status(202).end();
      }
    } catch (e) {
      res.status(500).json({ jsonrpc: '2.0', id: null, error: { code: -32603, message: (e as Error).message } });
    }
  });
  r.get('/mcp', (_req, res) => { res.status(405).set('Allow', 'POST').end(); });
  r.delete('/mcp', (req, res) => { sessions.delete(req.get('Mcp-Session-Id') ?? ''); res.status(200).end(); });

  r.post('/api/agent-hook', json, async (req, res) => {
    if (!notFromBrowser(req) || !authorized(req)) { res.status(204).end(); return; } // never block on a bad key
    try {
      const out = await hookDecision(deps, (req.body ?? {}) as Record<string, unknown>);
      if (out) res.json(out); else res.status(204).end();
    } catch { res.status(204).end(); }
  });
  return r;
}

/** /api/events, /api/agents/*: for the editor's windows (behind the window's token). */
export function agentWindowRoutes(deps: AgentDeps, rootOf: (res: express.Response) => string): express.Router {
  const r = express.Router();
  r.get('/events', (req, res) => {
    const root = rootOf(res);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': connected\n\n');
    const set = listeners.get(root) ?? new Set();
    set.add(res);
    listeners.set(root, set);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); set.delete(res); });
  });
  r.get('/agents/status', async (_req, res) => {
    res.json({ ...(await agentSetupStatus(rootOf(res))), url: `http://127.0.0.1:${deps.port()}/mcp`, headers: deps.headerFiles?.json ?? null });
  });
  r.post('/agents/setup', async (_req, res) => {
    try { res.json({ changed: await setUpAgents(deps, rootOf(res)) }); }
    catch (e) { res.status(400).json({ error: (e as Error).message }); }
  });
  r.post('/agents/remove', async (_req, res) => {
    try { res.json({ changed: await removeAgents(rootOf(res)) }); }
    catch (e) { res.status(400).json({ error: (e as Error).message }); }
  });
  return r;
}
