/* global io, qrcode */
import { DotField, remainder } from "./dots.js";
import { Handshake, supported } from "./crypto.js";

const $ = (id) => document.getElementById(id);
const pretty = (id) => id.match(/.{1,4}/g).join(" ");

const RESEND_MS = 3000;
const KEY_TIMEOUT_MS = 15000;
const IDLE_MS = 120000; // an open message nobody is holding is destroyed after this
const SLOGAN = "Try to screenshot this";

let me = null; // { id, token }, only ever in this page's memory
let chat = null;
let ready = false; // connected, and the server knows who we are
let finished = false;
let holding = false;
const covers = new Set(); // reasons the dots are hidden right now

// An invite token travels after the '#', which browsers never send to servers.
let invite = new URLSearchParams(location.hash.slice(1)).get("i");
history.replaceState(null, "", location.pathname);

/* The dots */

const field = new DotField($("dots"));
const calm = matchMedia("(prefers-reduced-motion: reduce)");
let playing = false; // reduced-motion visitors asked to see the start page move

function screenText() {
  if (finished || covers.size) return [];
  if (!chat) return field.layout(SLOGAN)[0] ?? [];
  if (holding && chat.reading) return currentScreen();
  if ($("draft").value.trim()) return field.layout($("draft").value).at(-1) ?? [];
  return [];
}

function render() {
  field.bottomInset = document.body.dataset.view === "home" ? 0.24 : 0;
  const lines = screenText();
  field.show(lines);
  const move = !finished && (!calm.matches || (chat ? lines.length > 0 : playing));
  if (move) field.start();
  else field.stop();
}
function relaid() {
  // The part on screen may now hold different words, so give it its full time again.
  if (chat?.reading) chat.reading.held = 0;
  render();
  if (chat) showWaiting();
}
field.onLayout = relaid;

function view(name) {
  document.body.dataset.view = name;
  field.resize();
  render();
}

/* Talking to the server */

const socket = io({
  transports: ["websocket", "polling"],
  reconnectionDelay: 300,
  reconnectionDelayMax: 1500,
});

function emit(event, data = {}) {
  return new Promise((done) => {
    socket.timeout(8000).emit(event, data, (err, reply) => {
      done(err ? { ok: false, error: "timeout" } : reply);
    });
  });
}
const ask = (event, data) => (ready ? emit(event, data) : Promise.resolve({ ok: false, error: "offline" }));
const relay = (kind, n, data) => ask("relay", { kind, n, data });

const WHY = {
  unavailable: "That person can't be reached. Check the ID, or ask them for a new one.",
  slow_down: "Too many tries. Wait a minute, then try again.",
  offline: "You're offline. Try again once you're connected.",
  timeout: "The server didn't answer. Try again.",
  gone: "That request has expired.",
};
const why = (reply) => WHY[reply.error] ?? "That didn't work. Try again.";

function notice(message) {
  $("notice").textContent = message;
  $("notice").hidden = !message;
}

socket.on("connect", async () => {
  if (finished) return;
  const reply = await emit("hello", me ?? {});
  if (finished) return;
  if (!reply.ok) {
    if (me) return showOver("lost");
    return notice(why(reply));
  }
  ready = true;
  notice("");
  if (!me) {
    me = { id: reply.id, token: reply.token };
    $("myId").textContent = pretty(me.id);
    for (const id of ["copyId", "makeInvite", "sendRequest"]) $(id).disabled = false;
    if (invite) {
      const token = invite;
      invite = null;
      requested(await ask("use_invite", { token }), "That invite link has been used or has expired. Ask for a new one.");
    }
    return;
  }
  if (reply.in_chat !== Boolean(chat)) return leave("lost");
  if (chat) {
    cover("offline", false);
    catchUp();
  }
});

socket.on("disconnect", () => {
  ready = false;
  if (finished) return;
  if (chat) cover("offline", true);
  else notice("Connection lost. Trying to reconnect…");
});

/* Leaving. The beacon still goes out while a tab is closing. */

function goodbye() {
  if (me && !finished) navigator.sendBeacon("/leave", JSON.stringify(me));
  finished = true;
  ready = false;
  socket.disconnect();
}

function leave(reason) {
  goodbye();
  showOver(reason);
}

function panic() {
  goodbye();
  wipe();
  location.replace("about:blank");
}

function wipe() {
  if (chat) {
    clearInterval(chat.resend);
    clearTimeout(chat.keyTimer);
    clearTimeout(chat.reading?.idle);
  }
  chat = null;
  me = null;
  holding = false;
  for (const input of document.querySelectorAll("input:not([type=range])")) input.value = "";
  for (const id of ["myId", "peerId", "codeLine", "requests"]) $(id).textContent = "";
  document.title = "Secure Chat";
}

const OVER = {
  me: "You ended the chat",
  closed: "They ended the chat",
  lost: "The connection was lost, so the chat ended",
  tampered: "The encryption check failed, so the chat was ended. Someone may be interfering with the connection.",
};

function showOver(reason) {
  finished = true;
  ready = false;
  socket.disconnect();
  wipe();
  covers.clear();
  $("cover").hidden = true;
  $("overTitle").textContent = OVER[reason];
  view("over");
  $("restart").focus();
}

socket.on("over", ({ by_you, reason }) => {
  if (!finished) showOver(reason === "closed" && by_you ? "me" : reason);
});
addEventListener("pagehide", goodbye);
addEventListener("pageshow", (event) => event.persisted && location.reload());
$("restart").addEventListener("click", () => location.reload());
$("endChat").addEventListener("click", () => leave("me"));

let lastEsc = 0;
addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || event.repeat || !chat) return;
  if (event.timeStamp - lastEsc < 1000) panic();
  lastEsc = event.timeStamp;
});

/* Start page */

async function copy(text, button) {
  const label = button.textContent;
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    button.textContent = "Couldn't copy";
  }
  setTimeout(() => (button.textContent = label), 1500);
}
$("copyId").addEventListener("click", () => copy(me.id, $("copyId")));
$("copyInvite").addEventListener("click", () => copy($("inviteLink").value, $("copyInvite")));

$("makeInvite").addEventListener("click", async () => {
  const reply = await ask("create_invite");
  if (!reply.ok) return notice(why(reply));
  const link = `${location.origin}/#i=${reply.token}`;
  $("inviteLink").value = link;
  const code = qrcode(0, "M");
  code.addData(link);
  code.make();
  $("inviteQr").src = code.createDataURL(4, 8);
  $("invite").hidden = false;
  $("makeInvite").textContent = "Make a new link";
});

let requestTimer;
function requestDone(message) {
  clearTimeout(requestTimer);
  $("requestStatus").textContent = message;
  $("cancelRequest").hidden = true;
  $("sendRequest").disabled = !ready;
}
function requested(reply, unavailable = WHY.unavailable) {
  if (chat || finished) return;
  if (!reply.ok) return requestDone(reply.error === "unavailable" ? unavailable : why(reply));
  $("requestStatus").textContent = "Request sent. Waiting for them to accept…";
  $("cancelRequest").hidden = false;
  $("sendRequest").disabled = true;
  clearTimeout(requestTimer);
  requestTimer = setTimeout(() => requestDone("They didn't answer in time."), reply.expires_in * 1000);
}
$("connect").addEventListener("submit", async (event) => {
  event.preventDefault();
  $("sendRequest").disabled = true;
  requested(await ask("send_request", { to: $("theirId").value }));
});
$("cancelRequest").addEventListener("click", async () => {
  await ask("cancel_request");
  if (!chat) requestDone("Request cancelled.");
});
socket.on("request_refused", () => !chat && requestDone("They didn't accept."));

socket.on("request", ({ id, from, expires_in }) => {
  const item = document.createElement("li");
  item.dataset.id = id;
  const label = document.createElement("p");
  const who = document.createElement("span");
  who.className = "id";
  who.textContent = pretty(from);
  label.append(who, " wants to chat");
  item.append(label);
  for (const [answer, text, style] of [
    ["accept", "Accept", ""],
    ["decline", "Decline", "quiet"],
    ["block", "Block", "quiet"],
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.className = style;
    button.addEventListener("click", async () => {
      item.remove();
      const reply = await ask("answer_request", { id, answer });
      if (!reply.ok && !chat) notice(why(reply));
    });
    item.append(button);
  }
  $("requests").append(item);
  setTimeout(() => item.remove(), expires_in * 1000);
});
socket.on("request_gone", ({ id }) => {
  document.querySelector(`#requests li[data-id="${Number(id)}"]`)?.remove();
});

/* Chat. Incoming events run one at a time, in the order they arrived. */

let queue = Promise.resolve();
function inOrder(work) {
  queue = queue.then(work).catch(() => {
    if (chat) leave("tampered");
  });
}
socket.on("chat_started", (info) => inOrder(() => startChat(info)));
socket.on("relay", (message) => inOrder(() => chat && receive(message)));
socket.on("peer_away", () => chat && cover("peer", true));
socket.on("peer_back", () => {
  if (!chat) return;
  cover("peer", false);
  catchUp();
});

async function startChat({ peer, initiator }) {
  if (finished) return;
  clearTimeout(requestTimer);
  chat = {
    handshake: new Handshake(initiator, (kind, data) => relay(kind, 0, data)),
    session: null,
    waiting: [], // sealed messages: { n, data }
    reading: null, // the one message that is open
    unsent: new Map(), // sealed messages the other side hasn't confirmed
    outbox: Promise.resolve(),
    sent: 0,
    received: 0,
    read: 0, // highest message we have finished reading
    theirRead: 0,
  };
  chat.resend = setInterval(flush, RESEND_MS);
  chat.keyTimer = setTimeout(() => leave("lost"), KEY_TIMEOUT_MS);
  $("requests").textContent = "";
  $("peerId").textContent = pretty(peer);
  view("chat");
  cover("blur", !document.hasFocus());
  await chat.handshake.begin();
}

async function receive({ kind, n, data }) {
  if (kind === "commit" || kind === "key" || kind === "reveal") {
    const session = await chat.handshake.receive(kind, data);
    if (session && chat) secured(session);
    return;
  }
  if (!chat.session) throw new Error("message before keys");
  if (kind === "msg") {
    if (n === chat.received + 1) {
      await chat.session.open(n, data); // proves it is genuine; the text is dropped
      if (!chat) return;
      chat.received = n;
      chat.waiting.push({ n, data });
      showWaiting();
    }
    relay("got", chat.received, "");
  } else if (kind === "got") {
    for (const key of chat.unsent.keys()) if (key <= n) chat.unsent.delete(key);
    showSent();
  } else if (kind === "read") {
    chat.theirRead = Math.min(chat.sent, Math.max(chat.theirRead, n));
    showSent();
  }
}

function secured(session) {
  clearTimeout(chat.keyTimer);
  chat.handshake = null;
  chat.session = session;
  const code = document.createElement("strong");
  code.textContent = session.code;
  $("codeLine").replaceChildren("Safety code ", code, ". Compare it on a call. If yours differ, end the chat.");
  $("draft").disabled = $("send").disabled = false;
  $("draft").focus();
}

// Anything lost in a dropped connection is sent again, in order.
function flush() {
  if (!ready || !chat || covers.has("peer")) return;
  const now = Date.now();
  for (const [n, item] of chat.unsent) {
    if (now - item.at < RESEND_MS) continue;
    item.at = now;
    relay("msg", n, item.data);
  }
}
function catchUp() {
  for (const item of chat.unsent.values()) item.at = 0;
  flush();
  if (chat.session) relay("read", chat.read, "");
}

$("compose").addEventListener("submit", (event) => {
  event.preventDefault();
  const current = chat;
  const message = $("draft").value.trim();
  if (!message || !current?.session) return;
  $("draft").value = "";
  render();
  const n = ++current.sent;
  current.outbox = current.outbox.then(async () => {
    const item = { data: await current.session.seal(n, message), at: Date.now() };
    if (chat !== current) return;
    current.unsent.set(n, item);
    relay("msg", n, item.data);
    showSent();
  });
});
$("draft").addEventListener("input", render);

function showSent() {
  const { sent, theirRead, unsent } = chat;
  const unread = sent - theirRead;
  if (!sent) return;
  if (unsent.size) $("sentStatus").textContent = "Sending…";
  else if (unread) $("sentStatus").textContent = `Delivered. ${unread} not read yet.`;
  else $("sentStatus").textContent = "Read and gone.";
}

/* Reading: hold to show. There is no time limit while holding. Letting go once
   the bar is full moves to the next part, and after the last part the message is
   destroyed. Letting go sooner only pauses. */

const currentScreen = () => field.layout(chat.reading.rest)[0] ?? [];
const readTime = () => 1200 + 60 * currentScreen().join(" ").length;
const barFull = () => chat.reading.held >= readTime();

function holdLabel() {
  const { reading, waiting } = chat;
  if (reading) {
    const parts = reading.done + field.layout(reading.rest).length;
    const part = parts > 1 ? `part ${reading.done + 1} of ${parts}` : "";
    if (holding) return barFull() ? "Let go when you've read it" : `Keep holding${part && `: ${part}`}`;
    if (reading.held) return "Hold to keep reading";
    return part ? `Hold to read ${part}` : "Hold to read";
  }
  if (!waiting.length) return "No messages waiting";
  if (waiting.length === 1) return "Hold to read 1 message";
  return `Hold to read the next of ${waiting.length} messages`;
}

function showWaiting() {
  const { reading, waiting } = chat;
  $("holdLabel").textContent = holdLabel();
  $("hold").disabled = !waiting.length && !reading;
  $("holdBar").style.width = reading ? `${Math.min(1, reading.held / readTime()) * 100}%` : "0";
  document.title = waiting.length ? `(${waiting.length}) Secure Chat` : "Secure Chat";
}

function startIdle() {
  clearTimeout(chat.reading.idle);
  chat.reading.idle = setTimeout(burn, IDLE_MS);
}

async function press() {
  if (!chat || covers.size || holding) return;
  holding = true;
  if (!chat.reading && !chat.opening && chat.waiting.length) {
    const current = chat;
    current.opening = true;
    const { n, data } = current.waiting.shift();
    const text = await current.session.open(n, data);
    current.opening = false;
    if (chat !== current) return;
    // `rest` is the text not yet read, `held` how long this part has been shown.
    current.reading = { n, rest: text, done: 0, held: 0, idle: 0 };
    if (!holding) startIdle();
  }
  if (holding && chat.reading) clearTimeout(chat.reading.idle);
  showWaiting();
  render();
}

// `finished` is true only when the reader let go themselves. If something else
// hid the text (lost focus, lost connection), the part is kept.
function release(finished = false) {
  if (!holding) return;
  holding = false;
  if (chat?.reading) {
    if (finished && barFull()) nextPart();
    if (chat.reading) startIdle();
  }
  if (chat) showWaiting();
  render();
}

function nextPart() {
  const { reading } = chat;
  reading.rest = remainder(reading.rest, currentScreen());
  reading.done++;
  reading.held = 0;
  if (!reading.rest) burn();
}

function burn() {
  if (!chat?.reading) return;
  clearTimeout(chat.reading.idle);
  chat.read = chat.reading.n;
  chat.reading = null;
  holding = false;
  relay("read", chat.read, "");
  showWaiting();
  render();
}

let lastTick = performance.now();
setInterval(() => {
  const now = performance.now();
  const passed = now - lastTick;
  lastTick = now;
  if (!holding || !chat?.reading || barFull()) return;
  chat.reading.held += passed;
  showWaiting();
}, 100);

const hold = $("hold");
hold.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) return;
  hold.setPointerCapture(event.pointerId);
  press();
});
hold.addEventListener("pointerup", () => release(true));
for (const type of ["pointercancel", "lostpointercapture", "blur"]) hold.addEventListener(type, () => release());
hold.addEventListener("keydown", (event) => {
  if (event.key !== " " && event.key !== "Enter") return;
  event.preventDefault();
  if (!event.repeat) press();
});
hold.addEventListener("keyup", (event) => {
  if (event.key === " " || event.key === "Enter") release(true);
});
hold.addEventListener("contextmenu", (event) => event.preventDefault());

$("textSize").value = Math.round(field.fontSize() * field.unit);
$("textSize").addEventListener("input", () => {
  field.textSize = Number($("textSize").value);
  relaid();
});
$("dotSpeed").value = field.speed;
$("dotSpeed").addEventListener("input", () => {
  field.speed = Number($("dotSpeed").value);
});

/* Hiding the dots when they shouldn't be on show */

const COVER_TEXT = {
  offline: "Connection lost. Trying to get back for 10 seconds…",
  peer: "They lost their connection. Waiting 10 seconds…",
  blur: "Hidden while you're away. Click to show.",
  capture: "Hidden: screenshot key pressed.",
};

function cover(reason, on) {
  if (on) covers.add(reason);
  else covers.delete(reason);
  const top = Object.keys(COVER_TEXT).find((key) => covers.has(key));
  $("cover").hidden = !top;
  if (top) {
    $("cover").textContent = COVER_TEXT[top];
    release();
  }
  render();
}

const checkFocus = () => chat && cover("blur", document.hidden || !document.hasFocus());
addEventListener("blur", checkFocus);
addEventListener("focus", checkFocus);
document.addEventListener("visibilitychange", checkFocus);
addEventListener("keyup", (event) => {
  if (event.key !== "PrintScreen" || !chat) return;
  cover("capture", true);
  setTimeout(() => cover("capture", false), 1500);
});

/* Go */

if (!supported) {
  socket.disconnect();
  finished = true;
  notice("Encryption needs a secure address. Open this page over https, or on localhost.");
}
if (calm.matches) {
  $("playDots").hidden = false;
  $("playDots").addEventListener("click", () => {
    playing = !playing;
    $("playDots").textContent = playing ? "Stop the moving dots" : "Play the moving dots";
    render();
  });
}
view("home");
