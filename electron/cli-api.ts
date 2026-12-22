import { promises as fs, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { z } from 'zod';
import { searchProfiles } from '../shared/search';
import { emptyProxy, type Browser, type Profile, type ProfileDraft, type ProxyConfig } from '../shared/types';
import { visibleProfiles } from './store';
import { lineReader, prove, proven } from './cli-protocol';

// The app side of the command line interface. Commands run inside the single Chromatic
// instance so they share its validation, proxy forwarding and launch checks, and never
// write settings.json behind its back.
export class CliError extends Error { constructor(public code: string, message: string) { super(message); } }

// Field contents are validated by draftSchema when the profile is saved.
const patchSchema = z.object({
  name: z.string(), browser: z.string(), existing: z.boolean(), dataDir: z.string(), profileDir: z.string(),
  labels: z.array(z.string()), color: z.string(), favorite: z.boolean(), urls: z.array(z.string()), flags: z.array(z.string()),
  extensions: z.array(z.string()), defaultFlags: z.boolean(), proxy: z.string().nullable(), proxyPassword: z.string().nullable()
}).partial().strict();
export type ProfilePatch = z.infer<typeof patchSchema>;
const requestSchema = z.object({
  command: z.enum(['list', 'view', 'create', 'edit', 'delete', 'launch', 'browsers']),
  profile: z.string().optional(), search: z.string().optional(), label: z.string().optional(), patch: patchSchema.default({})
}).strict();
export type CliRequest = z.input<typeof requestSchema>;

export interface CliHost {
  profiles(): Profile[]; browsers(): Browser[]; ready(): Promise<void>;
  save(draft: ProfileDraft): Promise<Profile>; remove(id: string): Promise<void>; launch(id: string): Promise<void>;
}

const defaultPorts: Record<string, number> = { 'http:': 80, 'https:': 443, 'socks5:': 1080 };
export function parseProxy(value: string): ProxyConfig {
  let url: URL;
  try { url = new URL(value); } catch { throw new CliError('invalid', 'Enter the proxy as http://host:port, https://host:port or socks5://host:port.'); }
  if (!(url.protocol in defaultPorts) || !url.hostname || (url.pathname && url.pathname !== '/') || url.search || url.hash) throw new CliError('invalid', 'Enter the proxy as http://host:port, https://host:port or socks5://host:port.');
  if (url.password) throw new CliError('invalid', 'Leave the password out of the proxy address. Send it with --proxy-password-stdin, or as proxyPassword in JSON input.');
  let username: string;
  try { username = decodeURIComponent(url.username); } catch { throw new CliError('invalid', 'The proxy username is not correctly percent-encoded.'); }
  return { mode: 'server', protocol: url.protocol.slice(0, -1) as ProxyConfig['protocol'], host: url.hostname, port: Number(url.port || defaultPorts[url.protocol]), username };
}
function formatProxy(p: ProxyConfig) {
  return p.mode === 'server' ? `${p.protocol}://${p.username ? `${encodeURIComponent(p.username)}@` : ''}${p.host.includes(':') && !p.host.startsWith('[') ? `[${p.host}]` : p.host}:${p.port}` : null;
}

export function describeProfile(p: Profile, browsers: Browser[]) {
  return {
    id: p.id, name: p.name, browser: browsers.find(b => b.id === p.browserId)?.name ?? null, browserId: p.browserId,
    existing: p.kind === 'existing', dataDir: p.dataDir, profileDir: p.profileDir || 'Default', labels: p.labels, color: p.color, favorite: p.favorite,
    urls: p.urls, flags: p.flags, defaultFlags: !p.noDefaultFlags, extensions: p.extensions,
    proxy: formatProxy(p.proxy), hasProxyPassword: !!p.proxy.hasPassword, proxyNeedsReview: p.proxy.mode === 'review',
    createdAt: new Date(p.createdAt).toISOString(), lastUsed: p.lastUsed ? new Date(p.lastUsed).toISOString() : null
  };
}
export type CliProfile = ReturnType<typeof describeProfile>;

// Names are not unique, so an ambiguous one is refused rather than guessed.
function pick<T extends { id: string; name: string }>(items: T[], wanted: string | undefined, noun: string): T {
  const value = wanted?.trim().toLocaleLowerCase();
  if (!value) throw new CliError('invalid', `Give a ${noun} name or ID.`);
  const byId = items.find(item => item.id.toLowerCase() === value);
  if (byId) return byId;
  const matches = items.filter(item => item.name.toLocaleLowerCase() === value);
  if (!matches.length) throw new CliError('not-found', `No ${noun} is named "${wanted}". Names must match in full; list them to see what is available.`);
  if (matches.length > 1) throw new CliError('ambiguous', `More than one ${noun} is named "${wanted}". Use an ID: ${matches.map(m => m.id).join(', ')}`);
  return matches[0];
}

export function patchedDraft(old: Profile | undefined, patch: ProfilePatch, browsers: Browser[]): ProfileDraft {
  if (old && [patch.browser, patch.existing, patch.dataDir, patch.profileDir].some(v => v !== undefined)) throw new CliError('invalid', 'A saved profile’s browser and data location are fixed. Create a separate profile to use a different location.');
  let base: ProfileDraft;
  if (old) { const { createdAt: _, lastUsed: __, ...draft } = old; base = draft; }
  else {
    if (patch.name === undefined) throw new CliError('invalid', 'Give the new profile a name.');
    const browser = patch.browser === undefined ? browsers.find(b => b.isDefault) || browsers[0] : pick(browsers, patch.browser, 'browser');
    if (!browser) throw new CliError('browser', 'No supported browser was found. Add one in Chromatic first.');
    base = { name: patch.name, browserId: browser.id, kind: patch.existing ? 'existing' : 'managed', dataDir: patch.dataDir ?? '', profileDir: patch.profileDir,
      labels: [], color: '#8070c6', favorite: false, hidden: false, urls: [], flags: [], extensions: [], proxy: emptyProxy(), noDefaultFlags: false };
  }
  let proxy: ProxyConfig = patch.proxy === undefined ? base.proxy : patch.proxy === null ? { ...emptyProxy(), clearPassword: true } : parseProxy(patch.proxy);
  if (patch.proxyPassword === null) proxy = { ...proxy, clearPassword: true };
  else if (patch.proxyPassword !== undefined) {
    if (proxy.mode !== 'server') throw new CliError('invalid', 'Set a proxy address before its password.');
    if (!patch.proxyPassword) throw new CliError('invalid', 'The proxy password is empty.');
    proxy = { ...proxy, password: patch.proxyPassword };
  }
  return { ...base, name: patch.name ?? base.name, labels: patch.labels ?? base.labels, color: patch.color ?? base.color, favorite: patch.favorite ?? base.favorite,
    urls: patch.urls ?? base.urls, flags: patch.flags ?? base.flags, extensions: patch.extensions ?? base.extensions,
    noDefaultFlags: patch.defaultFlags === undefined ? base.noDefaultFlags : !patch.defaultFlags, proxy };
}

export function createCliRunner(host: CliHost) {
  // Each edit reads a profile and writes it back, so simultaneous changes take turns.
  let changes: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>) => { const run = changes.then(work); changes = run.catch(() => {}); return run; };
  // Hidden profiles never appear here, even while the manager is unlocked.
  const visible = () => visibleProfiles(host.profiles(), false);
  const find = (wanted?: string) => pick(visible(), wanted, 'profile');
  const describe = (p: Profile) => describeProfile(p, host.browsers());
  return async (input: unknown) => {
    const request = requestSchema.parse(input);
    switch (request.command) {
      case 'list': {
        const label = request.label?.trim().toLocaleLowerCase();
        const names = Object.fromEntries(host.browsers().map(b => [b.id, b.name]));
        return searchProfiles(visible(), request.search ?? '', names, false).filter(p => !label || p.labels.some(l => l.toLocaleLowerCase() === label)).map(describe);
      }
      case 'view': return describe(find(request.profile));
      case 'browsers': await host.ready(); return host.browsers().map(b => ({ id: b.id, name: b.name, executable: b.executable, isDefault: !!b.isDefault, unpackedExtensions: b.unpackedExtensions }));
      case 'create': await host.ready(); return inTurn(async () => describe(await host.save(patchedDraft(undefined, request.patch, host.browsers()))));
      case 'edit': return inTurn(async () => describe(await host.save(patchedDraft(find(request.profile), request.patch, host.browsers()))));
      case 'delete': return inTurn(async () => { const { id, name, dataDir } = find(request.profile); await host.remove(id); return { id, name, dataDir }; });
      case 'launch': { const { id, name } = find(request.profile); await host.launch(id); return { id, name }; }
    }
  };
}

export function errorReply(error: any) {
  if (error instanceof z.ZodError) return { ok: false, code: 'invalid', error: error.issues.map(i => i.path.length ? `${i.path.filter(p => p !== 'patch').join('.')}: ${i.message}` : i.message).join('; ') };
  return { ok: false, code: typeof error?.code === 'string' ? error.code : 'failed', error: error?.message || 'The operation could not be completed.' };
}

const maxRequest = 4 * 1024 * 1024;
export const endpointFile = (root: string) => path.join(root, 'cli.json');
// The address and token are published only in the user's own app data. See cli-protocol.ts.
export async function startCliServer(root: string, run: (request: unknown) => Promise<unknown>) {
  const pipe = `\\\\.\\pipe\\chromatic-${randomBytes(16).toString('hex')}`; const token = randomBytes(32).toString('hex');
  const server = net.createServer(socket => {
    const read = lineReader(socket, maxRequest); socket.setTimeout(10_000, () => socket.destroy());
    void (async () => {
      const nonce = randomBytes(32).toString('hex');
      socket.write(`${JSON.stringify({ proof: prove(token, 'app', String(JSON.parse(await read()).nonce)), nonce })}\n`);
      const { proof, request } = JSON.parse(await read()); socket.setTimeout(0);
      if (!proven(proof, token, 'command', nonce)) throw new CliError('failed', 'Untrusted caller.');
      return { ok: true, value: await run(request) };
    })().catch(errorReply).then(reply => { if (!socket.destroyed) socket.end(`${JSON.stringify(reply)}\n`); });
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(pipe, resolve); });
  await fs.writeFile(endpointFile(root), JSON.stringify({ pipe, token, pid: process.pid }), { mode: 0o600 });
  return { close: () => { server.close(); rmSync(endpointFile(root), { force: true }); } };
}
