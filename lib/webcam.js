"use strict";
/*
 * On-demand webcam view for the mobile remote.
 *
 * The camera is opened only while a viewer holds GET /remote-webcam.mjpg open.
 * Closing the request (leaving the view, hiding the tab, closing the page) kills
 * ffmpeg and releases /dev/video0. One viewer at a time: a new viewer replaces the
 * old one. Every session is capped so a forgotten tab cannot stream forever.
 * Access control is MagicMirror's ipWhitelist, which guards all express routes.
 */
const {spawn} = require("node:child_process");

const PATH = "/remote-webcam.mjpg";
const BOUNDARY = "rondoframe";
const DEVICE = process.env.MM_WEBCAM_DEVICE || "/dev/video0";
const MAX_SESSION_MS = 10 * 60 * 1000;
const START_TIMEOUT_MS = 20000; // the PS Eye can take ~10s to open cold

function ffmpegArgs (device = DEVICE) {
  return [
    "-hide_banner", "-loglevel", "error", "-nostdin",
    "-f", "v4l2", "-input_format", "yuyv422", "-video_size", "640x480", "-framerate", "15",
    "-i", device,
    "-an", "-vf", "fps=10", "-q:v", "7",
    "-f", "mpjpeg", "-boundary_tag", BOUNDARY, "pipe:1"
  ];
}

function createWebcamHandler ({spawnFn = spawn, maxSessionMs = MAX_SESSION_MS, startTimeoutMs = START_TIMEOUT_MS, log = console} = {}) {
  let current = null;

  function stop (session, reason) {
    if (!session || session.stopped) return session?.exited;
    session.stopped = true;
    clearTimeout(session.capTimer);
    clearTimeout(session.startTimer);
    if (current === session) current = null;
    log.log?.(`[webcam] stopped (${reason})`);
    if (session.proc.exitCode === null && session.proc.signalCode === null) {
      session.proc.kill("SIGTERM");
      const killTimer = setTimeout(() => session.proc.kill("SIGKILL"), 2000);
      session.exited.then(() => clearTimeout(killTimer));
    }
    if (!session.res.writableEnded) session.res.end();
    return session.exited;
  }

  async function handle (req, res) {
    if (current) await stop(current, "replaced by a new viewer");

    const proc = spawnFn("ffmpeg", ffmpegArgs(), {stdio: ["ignore", "pipe", "pipe"]});
    const session = {proc, res, stopped: false, started: false};
    session.exited = new Promise((resolve) => {
      proc.once("exit", resolve);
      proc.once("error", resolve);
    });
    current = session;
    log.log?.("[webcam] started");

    let stderr = "";
    proc.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-500); });

    const fail = (status, message) => {
      if (!res.headersSent) res.status(status).json({error: message});
      stop(session, message);
    };

    proc.once("error", (error) => fail(503, `Camera unavailable: ${error.code || error.message}`));
    proc.once("exit", (code) => {
      if (session.stopped) return;
      if (!session.started) {
        log.error?.(`[webcam] ffmpeg exited before first frame (${code}): ${stderr.trim()}`);
        fail(503, /busy/i.test(stderr) ? "The camera is in use (Google Meet?)." : "The camera could not be opened.");
      } else {
        stop(session, `ffmpeg exited (${code})`);
      }
    });

    proc.stdout.once("data", (first) => {
      if (session.stopped) return;
      session.started = true;
      clearTimeout(session.startTimer);
      res.status(200).set({
        "Content-Type": `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        Connection: "close"
      });
      res.flushHeaders?.();
      res.write(first);
      proc.stdout.pipe(res);
    });

    session.startTimer = setTimeout(() => fail(504, "The camera did not start."), startTimeoutMs);
    session.capTimer = setTimeout(() => stop(session, "session limit"), maxSessionMs);
    req.once("close", () => stop(session, "viewer left"));
    res.once("close", () => stop(session, "viewer left"));
  }

  return {handle, stop: (reason = "shutdown") => stop(current, reason), get active () { return Boolean(current); }};
}

function register (app, options) {
  const webcam = createWebcamHandler(options);
  app.get(PATH, (req, res) => { webcam.handle(req, res); });
  return webcam;
}

module.exports = {register, createWebcamHandler, ffmpegArgs, PATH, BOUNDARY, MAX_SESSION_MS};
