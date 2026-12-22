// Drives the command line interface against a disposable app instance that it starts itself.
// CHROMATIC_SMOKE_EXE tests an installed or unpacked build through its bin\chromatic.cmd.
const { spawn } = require('node:child_process');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
(async () => {
  const temp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'chromatic-cli-')));
  const root = path.join(temp, 'Chromatic'); await fs.mkdir(root);
  const base = { browserId: 'fixture', kind: 'managed', labels: [], color: '#8070c6', favorite: false, urls: [], flags: [], extensions: [], proxy: { mode: 'system', protocol: 'http', host: '', port: 8080, username: '' }, noDefaultFlags: false, createdAt: 1 };
  const secret = { ...base, id: randomUUID(), name: 'Secret', hidden: true, dataDir: path.join(temp, 'secret') }; await fs.mkdir(secret.dataDir);
  // where.exe stands in for a browser: it starts, prints nothing visible, and exits.
  const fixture = path.join(process.env.SystemRoot, 'System32', 'where.exe');
  await fs.writeFile(path.join(root, 'settings.json'), JSON.stringify({ version: 2, profiles: [secret], browsers: [{ id: 'fixture', name: 'Fixture', executable: fixture, family: 'chromium', unpackedExtensions: false }], settings: { hotkey: 'Ctrl+Alt+F7', startup: false, theme: 'light', defaultFlags: { chromium: [] }, groupBy: 'none', sortBy: 'favorites' }, attempts: 0, blockedUntil: 0, proxySecrets: {} }));
  const env = { ...process.env, LOCALAPPDATA: temp }; delete env.ELECTRON_RUN_AS_NODE;
  const exe = process.env.CHROMATIC_SMOKE_EXE;
  const quote = a => `"${a}"`;
  // Waiting for 'close' also proves the background app does not hold the caller's output open.
  const cli = (args, stdin = '') => new Promise((resolve, reject) => {
    const child = exe ? spawn('cmd.exe', ['/d', '/s', '/c', quote([path.join(path.dirname(exe), 'bin', 'chromatic.cmd'), ...args].map(quote).join(' '))], { env, windowsVerbatimArguments: true, windowsHide: true })
      : spawn(process.execPath, [path.resolve('dist-electron/electron/cli.js'), ...args], { env, windowsHide: true });
    let out = '', err = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
    const timer = setTimeout(() => reject(new Error(`Timed out: ${args.join(' ')}\n${out}${err}`)), 60000);
    child.on('error', reject); child.on('close', code => { clearTimeout(timer); resolve({ code, out, err }); }); child.stdin.end(stdin);
  });
  const ok = async (args, stdin) => { const r = await cli([...args, '--json'], stdin); assert.equal(r.code, 0, `${args.join(' ')}: ${r.err}`); return JSON.parse(r.out); };
  const fails = async (args, exit, code, stdin) => { const r = await cli([...args, '--json'], stdin); assert.equal(r.code, exit, r.out + r.err); assert.equal(r.out, ''); assert.equal(JSON.parse(r.err).code, code); };
  const saved = async () => JSON.parse(await fs.readFile(path.join(root, 'settings.json'), 'utf8'));
  let pid;
  try {
    assert.match((await cli(['help'])).out, /Usage: chromatic/); assert.match((await cli(['--version'])).out, /^\d+\.\d+\.\d+\r?\n$/);
    await fails(['bogus'], 2, 'usage');
    await assert.rejects(fs.access(path.join(root, 'cli.json')), 'help and usage errors must not start the app');
    // Several first commands at once: one app starts and all of them are answered.
    const start = Date.now(); const lists = await Promise.all([ok(['list']), ok(['list']), ok(['list'])]);
    ({ pid } = JSON.parse(await fs.readFile(path.join(root, 'cli.json'), 'utf8')));
    assert.deepEqual(lists, [[], [], []], 'the hidden profile must not be listed'); console.log(`cold start with three callers: ${Date.now() - start} ms`);
    assert((await ok(['browsers'])).some(b => b.id === 'fixture'));
    const url = 'https://example.com/?a=1&b=%20x^"q"';
    const made = await ok(['create', '--input', '-'], JSON.stringify({ name: 'Agent Ünï', browser: 'Fixture', urls: [url], labels: ['bots'], proxy: 'http://me@127.0.0.1:9', proxyPassword: 'hunter2' }));
    assert.equal(made.name, 'Agent Ünï'); assert.deepEqual(made.urls, [url]); assert.equal(made.hasProxyPassword, true); assert(!JSON.stringify(made).includes('hunter2')); assert.equal(path.dirname(made.dataDir), path.join(root, 'Profiles'));
    assert(!(await fs.readFile(path.join(root, 'settings.json'), 'utf8')).includes('hunter2'));
    await fails(['edit', made.id, '--proxy', 'http://me@127.0.0.1:10'], 1, 'failed'); // A saved password must not follow a new address.
    const edited = await ok(['edit', 'agent ünï', '--name', 'Agent two', '--flag=--mute-audio', '--favorite', '--proxy', 'none']);
    assert.deepEqual([edited.id, edited.name, edited.flags, edited.favorite, edited.proxy, edited.hasProxyPassword, edited.labels], [made.id, 'Agent two', ['--mute-audio'], true, null, false, ['bots']]);
    assert.deepEqual((await saved()).proxySecrets, {});
    await fails(['edit', made.id, '--flag=--remote-debugging-port=1'], 1, 'failed'); await fails(['edit', made.id, '--color', 'red'], 1, 'invalid');
    for (const command of ['view', 'delete', 'launch']) { await fails([command, 'Secret'], 1, 'not-found'); await fails([command, secret.id], 1, 'not-found'); }
    await fails(['create', '--name', 'probe', '--existing', '--data-dir', secret.dataDir], 1, 'failed');
    assert(!(await cli(['create', '--name', 'probe', '--existing', '--data-dir', secret.dataDir])).err.includes('registered'), 'a hidden location must not be confirmed');
    const utf16 = path.join(temp, 'utf16.json'); await fs.writeFile(utf16, '\uFEFF{"color":"#112233"}', 'utf16le'); assert.equal((await ok(['edit', made.id, '--input', utf16])).color, '#112233');
    assert.equal((await ok(['launch', 'Agent two'])).id, made.id);
    const viewed = await ok(['view', made.id]); assert(viewed.lastUsed); await fs.access(viewed.dataDir);
    assert.match((await cli(['list', '--label', 'BOTS'])).out, /Agent two/);
    await new Promise(r => setTimeout(r, 1000)); // Let the launch observation window pass.
    assert.equal((await ok(['delete', made.id])).dataDir, viewed.dataDir); await fs.access(viewed.dataDir);
    assert.deepEqual((await saved()).profiles.map(p => p.name), ['Secret']);
    // While another copy holds the app's lock without answering, as when it is quitting, the command keeps trying.
    await fs.rm(path.join(root, 'cli.json')); const waiting = ok(['list']); await new Promise(r => setTimeout(r, 2500)); process.kill(pid);
    assert.deepEqual(await waiting, []); ({ pid } = JSON.parse(await fs.readFile(path.join(root, 'cli.json'), 'utf8')));
    // An unclean exit leaves the old address behind. Whoever claims that name must learn nothing.
    process.kill(pid); pid = undefined; await new Promise(r => setTimeout(r, 1000)); const stale = JSON.parse(await fs.readFile(path.join(root, 'cli.json'), 'utf8'));
    let heard = ''; const impostor = net.createServer(s => { s.on('error', () => {}); s.on('data', d => { heard += d; s.write('{"proof":"00","nonce":"1"}\n'); }); });
    await new Promise((resolve, reject) => { impostor.once('error', reject); impostor.listen(stale.pipe, resolve); });
    await ok(['create', '--name', 'After crash', '--proxy', 'http://127.0.0.1:9', '--proxy-password-stdin'], 'hunter2'); impostor.close();
    assert(heard.includes('nonce')); assert(!/hunter2|After crash/.test(heard) && !heard.includes(stale.token), 'an impostor received private data');
    assert.equal((await ok(['list'])).length, 1); ({ pid } = JSON.parse(await fs.readFile(path.join(root, 'cli.json'), 'utf8')));
    console.log('PASS: command line create, view, list, edit, launch, delete, hidden profile exclusion, protected proxy password, automatic and repeated start, start while another copy exits, and refusal of an impostor.');
  } finally {
    if (pid) process.kill(pid); await new Promise(r => setTimeout(r, 1000));
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() => {});
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
