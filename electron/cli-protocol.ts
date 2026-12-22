import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Socket } from 'node:net';

// Pipe names can be listed by every account on the computer, and one left behind by a crash can
// be claimed by another account. So each side proves it knows the token from cli.json before any
// request is sent, and the token itself never crosses the pipe:
//   command -> { nonce }   app -> { proof, nonce }   command -> { proof, request }   app -> reply
export const prove = (token: string, side: 'app' | 'command', nonce: string) => createHmac('sha256', token).update(`${side}:${nonce}`).digest('hex');
export function proven(given: unknown, token: string, side: 'app' | 'command', nonce: string) {
  const expected = Buffer.from(prove(token, side, nonce)); const actual = Buffer.from(String(given));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Reads one line per call. Rejects once the socket closes or a line passes the limit.
export function lineReader(socket: Socket, limit: number) {
  let text = '', closed = false; let waiting: { resolve(line: string): void; reject(error: Error): void } | undefined;
  const advance = () => {
    const end = text.indexOf('\n');
    if (waiting && end >= 0) { const { resolve } = waiting; waiting = undefined; const line = text.slice(0, end); text = text.slice(end + 1); resolve(line); }
    else if (text.length > limit) socket.destroy();
    else if (waiting && closed) { const { reject } = waiting; waiting = undefined; reject(new Error('The connection closed.')); }
  };
  const finish = () => { closed = true; advance(); };
  socket.setEncoding('utf8'); socket.on('data', (chunk: string) => { text += chunk; advance(); });
  socket.on('end', finish); socket.on('close', finish); socket.on('error', finish);
  return () => new Promise<string>((resolve, reject) => { waiting = { resolve, reject }; advance(); });
}
