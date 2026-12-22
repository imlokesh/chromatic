import { afterEach, describe, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createCliRunner, endpointFile, errorReply, parseProxy, startCliServer, type CliHost } from '../electron/cli-api';
import { formatResult, parseCommand, type Input } from '../electron/cli-args';
import { lineReader, prove, proven } from '../electron/cli-protocol';
import { draftSchema, editableKey } from '../electron/store';
import { searchProfiles } from '../shared/search';
import { emptyProxy, type Browser, type Profile } from '../shared/types';

const input: Input = { file: () => { throw new Error('no file'); }, stdin: () => Buffer.alloc(0) };
const bytes = (text: string) => () => Buffer.from(text);
const patch = (args: string[], from: Partial<Input> = {}) => { const parsed = parseCommand(args, { ...input, ...from }); if (parsed.kind !== 'request') throw new Error(parsed.kind); return parsed.request.patch; };
const chrome: Browser = { id: 'chrome', name: 'Google Chrome', executable: 'C:\\chrome.exe', family: 'chromium', unpackedExtensions: false };
const edge: Browser = { ...chrome, id: 'edge', name: 'Microsoft Edge', isDefault: true };
const profile = (change: Partial<Profile> = {}): Profile => ({ id: randomUUID(), name: 'Work', browserId: 'chrome', kind: 'managed', dataDir: 'C:\\data', labels: ['client'], color: '#8070c6', favorite: false, hidden: false, urls: ['https://a.example'], flags: [], extensions: [], proxy: emptyProxy(), noDefaultFlags: false, createdAt: 1, ...change });
function setup(profiles: Profile[]) {
  const host = {
    profiles: () => profiles, browsers: () => [chrome, edge], ready: async () => {},
    save: vi.fn(async draft => { await new Promise(r => setTimeout(r, 5)); const { id, ...rest } = draftSchema.parse(draft); const old = profiles.find(p => p.id === id); const saved: Profile = { ...rest, id: id || randomUUID(), createdAt: old?.createdAt ?? 1 }; profiles = [...profiles.filter(p => p.id !== saved.id), saved]; return saved; }),
    remove: vi.fn(async id => { profiles = profiles.filter(p => p.id !== id); }), launch: vi.fn(async () => {})
  } satisfies CliHost;
  return { host, run: createCliRunner(host) as (request: unknown) => Promise<any>, current: () => profiles };
}

describe('command line parsing', () => {
  it('turns options into a patch holding only what was given', () => {
    expect(patch(['edit', 'Work', '--name', 'New', '--label', 'a', '--label', 'b', '--flag=--mute-audio', '--no-default-flags', '--favorite', '--clear', 'urls', '--json']))
      .toEqual({ name: 'New', labels: ['a', 'b'], flags: ['--mute-audio'], defaultFlags: false, favorite: true, urls: [] });
    expect(patch(['create', '--name', 'x', '--data-dir', 'rel', '--existing'])).toEqual({ name: 'x', dataDir: path.resolve('rel'), existing: true });
    expect(patch(['edit', 'Work', '--proxy', 'none'])).toEqual({ proxy: null });
  });
  it('accepts options before the command, aliases, and names starting with a dash after --', () => {
    expect(parseCommand(['--json', 'ls'], input)).toMatchObject({ request: { command: 'list' } });
    expect(parseCommand(['rm', '--', '-odd'], input)).toMatchObject({ request: { command: 'delete', profile: '-odd' } });
  });
  it('reads JSON fields, lets options override them, and tolerates a byte order mark', () => {
    expect(patch(['create', '--input', '-', '--name', 'Override'], { stdin: bytes('\uFEFF{"name":"x","urls":["https://a.example/?b=1&c=%20"]}') })).toEqual({ name: 'Override', urls: ['https://a.example/?b=1&c=%20'] });
    expect(patch(['edit', 'w', '--proxy-password-stdin'], { stdin: bytes('p@ss \r\n') })).toEqual({ proxyPassword: 'p@ss ' });
  });
  it.each([[['bogus']], [['constructor']], [['--bogus']], [['view']], [['view', 'a', 'b']], [['list', '--name', 'x']], [['create']], [['edit', 'Work']], [['edit', 'Work', '--no-name']], [['edit', 'Work', '--browser', 'edge']], [['edit', 'w', '--clear', 'name']], [['edit', 'w', '--input', '-', '--proxy-password-stdin']], [['edit', 'w', '--input', '-']]])('rejects %j as a usage error', args => {
    expect(() => parseCommand(args, input)).toThrow(expect.objectContaining({ code: 'usage' }));
  });
  it('does not echo malformed JSON, which may contain a password', () => {
    expect(() => patch(['edit', 'w', '--input', '-'], { stdin: bytes('{"proxyPassword":"hunter2"') })).toThrow('The input is not valid JSON.');
  });
  it('reads UTF-16 files from Windows PowerShell and refuses unknown encodings', () => {
    const little = Buffer.from('\uFEFF{"name":"Ünï"}', 'utf16le');
    expect(patch(['create', '--input', 'p.json'], { file: () => little })).toEqual({ name: 'Ünï' });
    expect(patch(['create', '--input', 'p.json'], { file: () => Buffer.from(little).swap16() })).toEqual({ name: 'Ünï' });
    expect(() => patch(['create', '--input', 'p.json'], { file: () => Buffer.from('{"name":"Ü"}', 'latin1') })).toThrow('not UTF-8');
  });
  it('treats empty values as mistakes, never as the current folder or everything', () => {
    for (const args of [['create', '--name', 'x', '--data-dir', ''], ['edit', 'w', '--extension', ''], ['create', '--name', 'x', '--data-dir', ' '], ['list', '--label', ''], ['list', '--search', '']]) expect(() => patch(args)).toThrow(expect.objectContaining({ code: 'usage', message: expect.stringContaining('is empty') }));
    for (const json of ['{"dataDir":""}', '{"extensions":[""]}']) expect(() => patch(['edit', 'w', '--input', '-'], { stdin: bytes(json) })).toThrow('is empty');
    expect(() => patch(['edit', 'w', '--label', ''])).toThrow('--clear labels');
  });
  it('resolves folders in JSON against the caller, like options', () => {
    expect(patch(['create', '--input', '-'], { stdin: bytes('{"dataDir":"rel","extensions":["./ext","C:\\\\abs"]}') })).toEqual({ dataDir: path.resolve('rel'), extensions: [path.resolve('ext'), 'C:\\abs'] });
  });
  it('shows help and version', () => {
    for (const args of [[], ['help'], ['--help'], ['create', '--help']]) expect(parseCommand(args, input).kind).toBe('help');
    expect(parseCommand(['--version'], input).kind).toBe('version');
  });
});

describe('commands', () => {
  it('never reveals or changes hidden profiles', async () => {
    const hidden = profile({ name: 'Secret', hidden: true }); const { host, run } = setup([hidden, profile()]);
    expect((await run({ command: 'list' })).map((p: any) => p.name)).toEqual(['Work']);
    for (const command of ['view', 'edit', 'delete', 'launch']) for (const wanted of ['Secret', hidden.id]) await expect(run({ command, profile: wanted, patch: { name: 'x' } })).rejects.toMatchObject({ code: 'not-found' });
    expect(host.save).not.toHaveBeenCalled(); expect(host.remove).not.toHaveBeenCalled(); expect(host.launch).not.toHaveBeenCalled();
    await expect(run({ command: 'create', patch: { name: 'x', hidden: true } })).rejects.toThrow('hidden');
  });
  it('finds profiles by ID or whole name and refuses to guess', async () => {
    const a = profile(), b = profile(); const { run, host } = setup([a, b, profile({ name: 'Solo' })]);
    expect((await run({ command: 'view', profile: 'sOLO' })).name).toBe('Solo');
    await expect(run({ command: 'delete', profile: 'Sol' })).rejects.toMatchObject({ code: 'not-found' });
    await expect(run({ command: 'delete', profile: 'work' })).rejects.toMatchObject({ code: 'ambiguous', message: expect.stringContaining(a.id) });
    await run({ command: 'delete', profile: b.id }); expect(host.remove).toHaveBeenCalledExactlyOnceWith(b.id);
  });
  it('searches without the launcher\u2019s scattered-letter matches', async () => {
    const { run } = setup([profile({ name: 'Personal' }), profile({ name: 'Bank', labels: ['money'] })]);
    const names = async (search: string) => (await run({ command: 'list', search })).map((p: any) => p.name);
    expect(await names('acme')).toEqual([]); expect(await names('person')).toEqual(['Personal']); expect(await names('money chrome')).toEqual(['Bank']);
    expect(searchProfiles([profile({ name: 'Personal' })], 'acme', { chrome: 'Google Chrome' })).toHaveLength(1);
  });
  it('creates with the default browser unless one is named', async () => {
    const { run } = setup([]);
    expect(await run({ command: 'create', patch: { name: 'One' } })).toMatchObject({ browser: 'Microsoft Edge', existing: false, defaultFlags: true, proxy: null });
    expect(await run({ command: 'create', patch: { name: 'Two', browser: 'google chrome' } })).toMatchObject({ browserId: 'chrome' });
    await expect(run({ command: 'create', patch: { labels: [] } })).rejects.toThrow('name');
  });
  it('edits only the given fields, one change at a time', async () => {
    const p = profile(); const { run, current } = setup([p]);
    await Promise.all([run({ command: 'edit', profile: p.id, patch: { name: 'Renamed' } }), run({ command: 'edit', profile: p.id, patch: { labels: ['x'] } })]);
    expect(current()).toEqual([{ ...p, name: 'Renamed', labels: ['x'] }]);
    await expect(run({ command: 'edit', profile: p.id, patch: { dataDir: 'C:\\other' } })).rejects.toThrow('fixed');
  });
  it('sets, updates and removes proxies without returning passwords', async () => {
    const p = profile(); const { run, host } = setup([p]);
    await run({ command: 'edit', profile: p.id, patch: { proxy: 'socks5://me%40x@host.example:9000', proxyPassword: 'hunter2' } });
    expect(host.save.mock.lastCall![0].proxy).toEqual({ mode: 'server', protocol: 'socks5', host: 'host.example', port: 9000, username: 'me@x', password: 'hunter2' });
    const { run: again, host: next } = setup([{ ...p, proxy: { ...parseProxy('http://me@host.example'), hasPassword: true } }]);
    expect(await again({ command: 'view', profile: p.id })).toMatchObject({ proxy: 'http://me@host.example:80', hasProxyPassword: true });
    await again({ command: 'edit', profile: p.id, patch: { proxy: null } });
    expect(next.save.mock.lastCall![0].proxy).toEqual({ ...emptyProxy(), clearPassword: true });
    await expect(again({ command: 'edit', profile: p.id, patch: { proxyPassword: 'x' } })).rejects.toThrow('address');
  });
  it.each(['host:80', 'ftp://host', 'http://host/path', 'http://user:secret@host'])('rejects the proxy address %s without repeating it', value => { expect(() => parseProxy(value)).toThrow(expect.objectContaining({ message: expect.not.stringContaining('secret') })); });
  it('names the invalid field', async () => {
    const { run } = setup([profile()]);
    expect(errorReply(await run({ command: 'edit', profile: 'Work', patch: { color: 'red' } }).catch(e => e))).toMatchObject({ ok: false, code: 'invalid', error: expect.stringMatching(/^color: /) });
    expect(errorReply(await run({ command: 'edit', profile: 'Work', patch: { urls: 'x' } }).catch(e => e)).error).toMatch(/^urls: /);
  });
  it('formats every result as text', async () => {
    const { run } = setup([profile()]);
    expect(formatResult('list', await run({ command: 'list', label: 'CLIENT' }))).toMatch(/^NAME .*\nWork /); expect(formatResult('list', await run({ command: 'list', search: 'zzz' }))).toBe('No profiles found.');
    expect(formatResult('view', await run({ command: 'view', profile: 'Work' }))).toContain('https://a.example');
    expect(formatResult('browsers', await run({ command: 'browsers' }))).toContain('Microsoft Edge (default)');
    expect(formatResult('delete', await run({ command: 'delete', profile: 'Work' }))).toContain('still in C:\\data');
  });
});

describe('edit conflicts', () => {
  it('notices any changed setting, but not a launch', () => {
    const p = profile(); const { createdAt, lastUsed, ...draft } = p;
    expect(editableKey(draft)).toBe(editableKey({ ...p, lastUsed: 5 }));
    for (const change of [{ hidden: true }, { labels: [] }, { proxy: { ...emptyProxy(), hasPassword: true } }]) expect(editableKey({ ...p, ...change })).not.toBe(editableKey(draft));
  });
});

describe.runIf(process.platform === 'win32')('command pipe', () => {
  let server: Awaited<ReturnType<typeof startCliServer>> | undefined; let dir = '';
  afterEach(async () => { server?.close(); await fs.rm(dir, { recursive: true, force: true }); });
  it('answers callers holding the token only, and removes its address on close', async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'chromatic-cli-')); const run = vi.fn(async (request: any) => ({ echo: request.name }));
    server = await startCliServer(dir, run); const { pipe, token } = JSON.parse(await fs.readFile(endpointFile(dir), 'utf8'));
    const talk = async (secret: string, request: unknown) => {
      const s = net.connect(pipe); const read = lineReader(s, 1e6); s.write('{"nonce":"abc"}\n'); const hello = JSON.parse(await read());
      expect(proven(hello.proof, token, 'app', 'abc')).toBe(true); expect(JSON.stringify(hello)).not.toContain(token);
      // Split inside a multi-byte character.
      const line = Buffer.from(`${JSON.stringify({ proof: prove(secret, 'command', hello.nonce), request })}\n`); const middle = line.indexOf(0xc3) + 1;
      s.write(line.subarray(0, middle)); await new Promise(r => setTimeout(r, 20)); s.write(line.subarray(middle)); return JSON.parse(await read());
    };
    expect(await talk(token, { name: 'Ünï' })).toEqual({ ok: true, value: { echo: 'Ünï' } });
    run.mockClear(); expect(await talk('wrong', { name: 'Ü' })).toMatchObject({ ok: false }); expect(run).not.toHaveBeenCalled();
    expect(proven(undefined, token, 'app', 'abc')).toBe(false); expect(proven(prove(token, 'command', 'abc'), token, 'app', 'abc')).toBe(false);
    server.close(); await expect(fs.access(endpointFile(dir))).rejects.toThrow();
  });
});
