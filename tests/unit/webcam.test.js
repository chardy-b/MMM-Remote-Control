const {test} = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter, once} = require('node:events');
const {PassThrough} = require('node:stream');
const {createWebcamHandler, ffmpegArgs} = require('../../lib/webcam.js');

function fakeProc () {
  const proc = new EventEmitter();
  proc.stdout = new PassThrough();
  proc.stderr = new PassThrough();
  proc.exitCode = null; proc.signalCode = null; proc.killed = [];
  proc.kill = (sig) => { proc.killed.push(sig); if (proc.exitCode === null) { proc.signalCode = sig; setImmediate(() => proc.emit('exit', null, sig)); } };
  return proc;
}
function fakeRes () {
  const res = new PassThrough();
  res.statusCode = 0; res.headers = {}; res.headersSent = false;
  res.status = (c) => { res.statusCode = c; return res; };
  res.set = (h) => { Object.assign(res.headers, h); res.headersSent = true; return res; };
  res.json = (b) => { res.headersSent = true; res.body = b; res.end(); return res; };
  return res;
}

test('ffmpeg reads the camera at low cost and emits mpjpeg', () => {
  const args = ffmpegArgs('/dev/video0');
  assert.ok(args.includes('/dev/video0'));
  assert.deepEqual(args.slice(args.indexOf('-f', args.indexOf('-q:v')), args.indexOf('-f', args.indexOf('-q:v')) + 2), ['-f', 'mpjpeg']);
});

test('streams frames and kills ffmpeg when the viewer leaves', async () => {
  const procs = [];
  const h = createWebcamHandler({spawnFn: () => { const p = fakeProc(); procs.push(p); return p; }, log: {}});
  const req = new EventEmitter(); const res = fakeRes();
  await h.handle(req, res);
  procs[0].stdout.write(Buffer.from('--rondoframe\r\n'));
  await new Promise(setImmediate);
  assert.equal(res.statusCode, 200);
  assert.match(res.headers['Content-Type'], /multipart\/x-mixed-replace; boundary=rondoframe/);
  assert.equal(h.active, true);
  req.emit('close');
  await new Promise(setImmediate);
  assert.deepEqual(procs[0].killed, ['SIGTERM']);
  assert.equal(h.active, false);
});

test('a second viewer replaces the first and the session cap stops streaming', async () => {
  const procs = [];
  const h = createWebcamHandler({spawnFn: () => { const p = fakeProc(); procs.push(p); return p; }, maxSessionMs: 30, log: {}});
  const res1 = fakeRes();
  await h.handle(new EventEmitter(), res1);
  await h.handle(new EventEmitter(), fakeRes());
  assert.deepEqual(procs[0].killed, ['SIGTERM']);
  assert.equal(res1.writableEnded, true);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(procs[1].killed, ['SIGTERM']);
  assert.equal(h.active, false);
});

test('reports a busy camera as 503 without leaving ffmpeg running', async () => {
  const procs = [];
  const h = createWebcamHandler({spawnFn: () => { const p = fakeProc(); procs.push(p); return p; }, log: {}});
  const res = fakeRes();
  await h.handle(new EventEmitter(), res);
  procs[0].stderr.write('/dev/video0: Device or resource busy');
  await new Promise(setImmediate);
  procs[0].exitCode = 1; procs[0].emit('exit', 1, null);
  assert.equal(res.statusCode, 503);
  assert.match(res.body.error, /in use/);
  assert.equal(h.active, false);
});
