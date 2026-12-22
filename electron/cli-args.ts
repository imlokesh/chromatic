import path from 'node:path';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import type { CliProfile, CliRequest, ProfilePatch } from './cli-api';

export const help = `Chromatic: manage and launch browser profiles.

Usage: chromatic <command> [options]

Commands
  list                     List profiles
  view <profile>           Show one profile
  create --name <name>     Create a profile
  edit <profile>           Change a profile; options you leave out stay as they are
  delete <profile>         Remove a profile from Chromatic; its browser data stays on disk
  launch <profile>         Open a profile in its browser
  browsers                 List available browsers

<profile> is a profile ID or its full name (any case). Use the ID when names repeat.

List options
  --search <text>          Match names, labels and browsers
  --label <label>          Only profiles with this label

Create and edit options
  --name <name>
  --label <label>          Repeat for more; replaces the current labels
  --url <url>              Startup page. Repeat for more; replaces the current pages
  --flag=<argument>        Browser argument, e.g. --flag=--mute-audio. Repeatable, replaces
  --extension <folder>     Unpacked extension. Repeatable, replaces
  --clear <field>          Empty labels, urls, flags, extensions or proxy-password. Repeatable
  --color <#rrggbb>
  --favorite, --no-favorite
  --default-flags, --no-default-flags
                           Whether to use the browser arguments from Chromatic's settings
  --proxy <address>        http://, https:// or socks5://[user@]host:port, or "none"
  --proxy-password-stdin   Read the proxy password from standard input
  --input <file>           Read fields as JSON; "-" reads standard input

Create only
  --browser <name or ID>   Defaults to the system default browser
  --data-dir <folder>      Defaults to a new folder managed by Chromatic
  --profile-dir <name>     Subfolder of the data folder, e.g. "Profile 1"
  --existing               Register browser data already in --data-dir

Everywhere
  --json                   Print results, and errors on standard error, as JSON
  --help, --version

JSON input takes: name, labels, urls, flags, extensions, color, favorite, defaultFlags,
proxy, proxyPassword (null removes either), and for create: browser, dataDir, profileDir,
existing. Use it for values containing & | % ^ or quotes, such as many URLs: PowerShell and
Command Prompt can cut them short and run the rest as a command, even inside quotes.
Windows PowerShell 5.1 pipes other alphabets and accents as "?" unless you first run
$OutputEncoding = [Text.UTF8Encoding]::new($false)

Hidden profiles are not available here. Chromatic starts in the tray if it is not running.
Exit codes: 0 success, 1 the command failed, 2 the command line was not understood.
`;

export class UsageError extends Error { code = 'usage'; }
export type Parsed = { kind: 'help' } | { kind: 'version' } | { kind: 'request'; request: CliRequest };
export interface Input { file(name: string): Uint8Array; stdin(): Uint8Array }

const aliases: Record<string, CliRequest['command']> = { ls: 'list', show: 'view', get: 'view', new: 'create', add: 'create', update: 'edit', rm: 'delete', remove: 'delete', open: 'launch' };
const text = { type: 'string' } as const, many = { type: 'string', multiple: true } as const, toggle = { type: 'boolean' } as const;
const common = { json: toggle, help: { type: 'boolean', short: 'h' }, version: toggle } as const;
const editable = { name: text, label: many, url: many, flag: many, extension: many, clear: many, color: text, favorite: toggle, 'default-flags': toggle, proxy: text, 'proxy-password-stdin': toggle, input: text } as const;
const options: Record<CliRequest['command'], ParseArgsConfig['options']> = {
  list: { search: text, label: text }, view: {}, delete: {}, launch: {}, browsers: {}, edit: editable,
  create: { ...editable, browser: text, 'data-dir': text, 'profile-dir': text, existing: toggle }
};
const clearable = ['labels', 'urls', 'flags', 'extensions', 'proxy-password'];

// Windows PowerShell 5.1 writes files as UTF-16, and either version can add a byte order mark.
function decode(bytes: Uint8Array) {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { throw new UsageError('The input is not UTF-8 or UTF-16 text. Save or send it as UTF-8.'); }
}
// An unset variable in a script arrives as an empty value. Resolving it would pick the current folder.
function folder(value: string, field: string) { if (!value.trim()) throw new UsageError(`${field} is empty.`); return path.resolve(value); }

function patchFrom(values: Record<string, any>, input: Input): ProfilePatch {
  let patch: ProfilePatch = {};
  if (values.input === '-' && values['proxy-password-stdin']) throw new UsageError('Standard input can hold the JSON fields or the proxy password, not both. Put proxyPassword in the JSON.');
  if (values.input !== undefined) {
    let bytes: Uint8Array;
    try { bytes = values.input === '-' ? input.stdin() : input.file(values.input); } catch (error: any) { throw new UsageError(`Cannot read the JSON input: ${error.message}`); }
    const source = decode(bytes);
    // The parser's own message may quote a password.
    try { patch = JSON.parse(source); } catch { throw new UsageError('The input is not valid JSON.'); }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new UsageError('The JSON input must be an object of profile fields.');
    // Other types are left for the app to report.
    if (typeof patch.dataDir === 'string') patch.dataDir = folder(patch.dataDir, 'dataDir');
    if (Array.isArray(patch.extensions)) patch.extensions = patch.extensions.map(e => typeof e === 'string' ? folder(e, 'extensions') : e);
  }
  for (const field of values.clear ?? []) {
    if (!clearable.includes(field)) throw new UsageError(`--clear accepts ${clearable.join(', ')}.`);
    if (field === 'proxy-password') patch.proxyPassword = null; else patch[field as 'labels' | 'urls' | 'flags' | 'extensions'] = [];
  }
  const set = <K extends keyof ProfilePatch>(key: K, value: ProfilePatch[K] | undefined) => { if (value !== undefined) patch[key] = value; };
  set('name', values.name); set('labels', values.label); set('urls', values.url); set('flags', values.flag); set('color', values.color);
  set('extensions', values.extension?.map((p: string) => folder(p, '--extension')));
  set('favorite', values.favorite); set('defaultFlags', values['default-flags']);
  set('proxy', values.proxy?.toLowerCase() === 'none' ? null : values.proxy);
  if (values['proxy-password-stdin']) set('proxyPassword', decode(input.stdin()).replace(/\r?\n$/, ''));
  set('browser', values.browser); set('existing', values.existing); set('profileDir', values['profile-dir']);
  set('dataDir', values['data-dir'] === undefined ? undefined : folder(values['data-dir'], '--data-dir'));
  return patch;
}

export function parseCommand(argv: string[], input: Input): Parsed {
  const at = argv.findIndex(a => !a.startsWith('-'));
  const name = argv[at];
  if (name === undefined || name === 'help') {
    const extra = argv.find(a => !['help', '--help', '-h', '--json', '--version'].includes(a));
    if (extra && name === undefined) throw new UsageError(`Unknown option ${extra}. Run "chromatic help" for usage.`);
    return argv.includes('--version') ? { kind: 'version' } : { kind: 'help' };
  }
  const command = Object.hasOwn(aliases, name) ? aliases[name] : name as CliRequest['command'];
  if (!Object.hasOwn(options, command)) throw new UsageError(`Unknown command "${name}". Run "chromatic help" for usage.`);
  let parsed;
  try { parsed = parseArgs({ args: argv.filter((_, i) => i !== at), options: { ...options[command], ...common }, allowPositionals: true, allowNegative: true, strict: true }); }
  catch (error: any) { throw new UsageError(error.message); }
  const values = parsed.values as Record<string, any>; const { positionals } = parsed;
  if (values.help) return { kind: 'help' };
  for (const [option, value] of Object.entries(values)) if ([value].flat().includes('')) throw new UsageError(`--${option} is empty.${clearable.includes(`${option}s`) ? ` Use --clear ${option}s to empty the list.` : ''}`);
  if (values.version) return { kind: 'version' };
  const wanted = ['view', 'edit', 'delete', 'launch'].includes(command) ? 1 : 0;
  if (positionals.length < wanted) throw new UsageError(`Say which profile to ${command}: chromatic ${command} <name or ID>`);
  if (positionals.length > wanted) throw new UsageError(`Unexpected "${positionals[wanted]}". Put names containing spaces in quotes.`);
  const request: CliRequest = { command };
  if (wanted) request.profile = positionals[0];
  if (command === 'list') { if (values.search !== undefined) request.search = values.search; if (values.label !== undefined) request.label = values.label; }
  if (command === 'create' || command === 'edit') {
    request.patch = patchFrom(values, input);
    if (!Object.keys(request.patch).length) throw new UsageError(command === 'create' ? 'Give the new profile a name: chromatic create --name <name>' : 'Say what to change. Run "chromatic help" for the options.');
  }
  return { kind: 'request', request };
}

function table(rows: string[][]) {
  const widths = rows[0].map((_, i) => Math.max(...rows.map(r => r[i].length)));
  return rows.map(r => r.map((cell, i) => i === r.length - 1 ? cell : cell.padEnd(widths[i])).join('  ').trimEnd()).join('\n');
}
function details(p: CliProfile) {
  const list = (values: string[]) => values.join(', ') || 'none';
  return table([['Name', p.name], ['ID', p.id], ['Browser', p.browser ?? 'missing'], ['Data folder', p.dataDir], ['Profile folder', p.profileDir], ['Existing data', p.existing ? 'yes' : 'no'],
    ['Labels', list(p.labels)], ['Color', p.color], ['Favorite', p.favorite ? 'yes' : 'no'], ['Startup pages', list(p.urls)], ['Flags', list(p.flags)], ['Default flags', p.defaultFlags ? 'yes' : 'no'],
    ['Extensions', list(p.extensions)], ['Proxy', p.proxyNeedsReview ? 'needs review in Chromatic' : p.proxy ? `${p.proxy}${p.hasProxyPassword ? ' (password saved)' : ''}` : 'none'], ['Created', p.createdAt], ['Last used', p.lastUsed ?? 'never']]);
}
export function formatResult(command: CliRequest['command'], value: any): string {
  switch (command) {
    case 'list': return value.length ? table([['NAME', 'ID', 'BROWSER', 'LABELS'], ...value.map((p: CliProfile) => [p.name, p.id, p.browser ?? 'missing', p.labels.join(', ')])]) : 'No profiles found.';
    case 'browsers': return value.length ? table([['NAME', 'ID', 'EXECUTABLE'], ...value.map((b: any) => [b.isDefault ? `${b.name} (default)` : b.name, b.id, b.executable])]) : 'No browsers found.';
    case 'view': return details(value);
    case 'create': return `Created ${value.name} (${value.id}).`;
    case 'edit': return `Saved ${value.name} (${value.id}).`;
    case 'delete': return `Removed ${value.name} (${value.id}) from Chromatic. Its browser data is still in ${value.dataDir}`;
    case 'launch': return `Launched ${value.name} (${value.id}).`;
  }
}
