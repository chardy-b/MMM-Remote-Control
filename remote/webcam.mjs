/*
 * Live webcam view. The stream runs only while this card is on screen and the
 * page is visible; leaving the menu, switching apps, locking the phone, or closing
 * the tab aborts the request, which makes the mirror release the camera.
 */
const STREAM_URL = "/remote-webcam.mjpg";
const encoder = new TextEncoder();
const HEADER_END = encoder.encode("\r\n\r\n");

function indexOf (buffer, pattern, from = 0) {
  outer: for (let i = from; i <= buffer.length - pattern.length; i++) {
    for (let j = 0; j < pattern.length; j++) if (buffer[i + j] !== pattern[j]) continue outer;
    return i;
  }
  return -1;
}

/** Pull complete JPEG parts out of an ffmpeg mpjpeg byte stream. */
export function createPartParser (onFrame) {
  let buffer = new Uint8Array(0);
  const decoder = new TextDecoder();
  return function push (chunk) {
    const merged = new Uint8Array(buffer.length + chunk.length);
    merged.set(buffer);
    merged.set(chunk, buffer.length);
    buffer = merged;
    for (;;) {
      const headerEnd = indexOf(buffer, HEADER_END);
      if (headerEnd < 0) break;
      const match = /content-length:\s*(\d+)/i.exec(decoder.decode(buffer.subarray(0, headerEnd)));
      if (!match) { buffer = buffer.slice(headerEnd + 4); continue; }
      const start = headerEnd + 4;
      const end = start + Number(match[1]);
      if (buffer.length < end) break;
      onFrame(buffer.slice(start, end));
      buffer = buffer.slice(end);
    }
    if (buffer.length > 4_000_000) buffer = new Uint8Array(0);
  };
}

export function createWebcamView () {
  const view = document.createElement("div");
  view.className = "webcam-view";
  const frame = document.createElement("div");
  frame.className = "webcam-frame";
  const img = document.createElement("img");
  img.alt = "Live view from the mirror camera";
  const status = document.createElement("p");
  status.className = "webcam-status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const toggle = document.createElement("button");
  toggle.type = "button";
  frame.append(img, status);
  view.append(frame, toggle);
  view.addEventListener("click", (event) => event.stopPropagation());

  let wanted = true; // the user opened the view; pause only on request
  let controller = null;
  let objectUrl = null;

  function render (text) {
    status.textContent = text;
    status.hidden = !text;
    toggle.textContent = controller ? "Turn camera off" : "Turn camera on";
    view.classList.toggle("is-live", Boolean(controller));
  }

  function showFrame (bytes) {
    const url = URL.createObjectURL(new Blob([bytes], {type: "image/jpeg"}));
    const previous = objectUrl;
    objectUrl = url;
    img.onload = () => { if (previous) URL.revokeObjectURL(previous); };
    img.src = url;
  }

  function stop (text = "Camera off.") {
    if (controller) { controller.abort(); controller = null; }
    render(text);
  }

  async function start () {
    if (controller || !wanted || document.hidden || !view.isConnected) return;
    const mine = new AbortController();
    controller = mine;
    render("Starting camera…");
    try {
      const response = await fetch(`${STREAM_URL}?t=${Date.now()}`, {cache: "no-store", signal: mine.signal});
      if (!response.ok || !response.body) {
        const data = await response.json().catch(() => ({}));
        throw new Error(data.error || "The camera is unavailable.");
      }
      const push = createPartParser((bytes) => {
        if (status.textContent) render("");
        showFrame(bytes);
      });
      const reader = response.body.getReader();
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        if (!view.isConnected) { stop(); return; }
        push(value);
      }
      if (controller === mine) { controller = null; wanted = false; render("Camera stopped. Tap to turn it back on."); }
    } catch (error) {
      if (controller === mine) { controller = null; wanted = false; render(error.name === "AbortError" ? "Camera off." : error.message); }
    }
  }

  toggle.addEventListener("click", () => {
    if (controller) { wanted = false; stop(); } else { wanted = true; void start(); }
  });

  const onVisibility = () => { if (document.hidden) stop("Paused while the page is hidden."); else void start(); };
  const onLeave = () => stop();
  const watchDetached = () => queueMicrotask(() => setTimeout(() => {
    if (view.isConnected) return;
    stop();
    document.removeEventListener("visibilitychange", onVisibility);
    globalThis.removeEventListener("pagehide", onLeave);
    globalThis.removeEventListener("hashchange", watchDetached);
    observer.disconnect();
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }, 0));
  const observer = new MutationObserver(watchDetached);
  observer.observe(document.body, {childList: true, subtree: true});
  document.addEventListener("visibilitychange", onVisibility);
  globalThis.addEventListener("pagehide", onLeave);
  globalThis.addEventListener("pageshow", () => void start());
  globalThis.addEventListener("hashchange", watchDetached);

  render("Starting camera…");
  // Start once the card has been attached to the menu.
  requestAnimationFrame(() => void start());
  return view;
}
