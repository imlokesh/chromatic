// Entry point of the `chromatic` command. It runs under Electron's Node mode (see build/cli),
// so it must not import anything that needs the Electron app itself.
import { readFileSync } from 'node:fs';
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { lineReader, prove, proven } from './cli-protocol';
import { formatResult, help, parseCommand } from './cli-args';

const appRoot = path.resolve(__dirname, '..', '..');
const startTimeout = 30_000, replyTimeout = 90_000;
class AppError extends Error { constructor(public code: string, message: string) { super(message); } }

interface Connection { socket: net.Socket; read(): Promise<string>; proof: string }
async function connect(root: string): Promise<Connection | undefined> {
  let socket: net.Socket | undefined;
  try {
    const { pipe, token } = JSON.parse(readFileSync(path.join(root, 'cli.json'), 'utf8'));
    socket = net.connect(pipe); const read = lineReader(socket, 64 * 1024 * 1024);
    // Also covers an app that is too busy to answer; asking it to start again is harmless.
    socket.setTimeout(3000, () => socket!.destroy());
    const nonce = randomBytes(32).toString('hex'); socket.write(`${JSON.stringify({ nonce })}\n`);
    const hello = JSON.parse(await read());
    if (!proven(hello.proof, token, 'app', nonce)) throw new Error('Not Chromatic.');
    return { socket, read, proof: prove(token, 'command', String(hello.nonce)) };
  } catch { socket?.destroy(); return undefined; } // Not running, or an address left by an unclean exit.
}
function startApp() {
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const packaged = path.extname(appRoot) === '.asar';
  const executable: string = process.versions.electron ? process.execPath : require('electron');
  return new Promise<ChildProcess>((resolve, reject) => {
    const child = spawn(executable, [...(packaged ? [] : [appRoot]), '--background'], { detached: true, stdio: 'ignore', env, cwd: path.dirname(executable) });
    child.once('error', error => reject(new AppError('app', `Chromatic could not be started: ${error.message}`)));
    child.once('spawn', () => { child.unref(); resolve(child); });
  });
}
async function connectOrStart() {
  if (!process.env.LOCALAPPDATA) throw new AppError('app', 'LOCALAPPDATA is not set, so Chromatic’s settings cannot be found.');
  const root = path.join(process.env.LOCALAPPDATA, 'Chromatic');
  const running = await connect(root); if (running) return running;
  let app = await startApp(), startedAt = Date.now();
  for (const deadline = Date.now() + startTimeout; Date.now() < deadline;) {
    await new Promise(r => setTimeout(r, 100));
    const started = await connect(root); if (started) return started;
    if (app.exitCode) throw new AppError('app', 'Chromatic could not start. Open it to see the problem.');
    // A copy exits at once while another holds the app's lock. That one may be quitting, so try again.
    if (app.exitCode === 0 && Date.now() - startedAt > 1000) { app = await startApp(); startedAt = Date.now(); }
  }
  throw new AppError('app', 'Chromatic did not respond. Open it to see whether it reports a problem. If an older version is still running, quit it from the tray first.');
}
async function send(request: object): Promise<unknown> {
  const { socket, read, proof } = await connectOrStart(); let late = false;
  socket.setTimeout(replyTimeout); socket.removeAllListeners('timeout'); socket.on('timeout', () => { late = true; socket.destroy(); });
  socket.write(`${JSON.stringify({ proof, request })}\n`);
  let line: string;
  try { line = await read(); } catch { throw new AppError('app', `Chromatic ${late ? 'did not answer in time' : 'closed the connection before answering'}. Check the profile before trying again.`); }
  const reply = JSON.parse(line);
  if (!reply.ok) throw new AppError(reply.code, reply.error);
  return reply.value;
}

async function main() {
  const argv = process.argv.slice(2);
  try {
    const parsed = parseCommand(argv, { file: name => readFileSync(name), stdin: () => readFileSync(0) });
    if (parsed.kind === 'help') process.stdout.write(help);
    else if (parsed.kind === 'version') console.log(JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8')).version);
    else {
      const value = await send(parsed.request);
      console.log(argv.includes('--json') ? JSON.stringify(value, null, 2) : formatResult(parsed.request.command, value));
    }
  } catch (error: any) {
    console.error(argv.includes('--json') ? JSON.stringify({ error: error.message, code: error.code ?? 'failed' }) : `Error: ${error.message}`);
    process.exitCode = error.code === 'usage' ? 2 : 1;
  }
}
void main();
