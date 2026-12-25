// Run with:  node --test tests/crypto.test.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("../static/js/crypto.js", import.meta.url));
const { Handshake } = await import(`data:text/javascript;base64,${source.toString("base64")}`);

// Passes key exchange messages between two sides; `meddle` can alter them.
async function connect(meddle = (kind, data) => data) {
  const queue = [];
  const a = new Handshake(true, (kind, data) => queue.push([b, kind, data]));
  const b = new Handshake(false, (kind, data) => queue.push([a, kind, data]));
  await b.begin();
  await a.begin();
  const sessions = new Map();
  while (queue.length) {
    const [to, kind, data] = queue.shift();
    const session = await to.receive(kind, meddle(kind, data));
    if (session) sessions.set(to, session);
  }
  return [sessions.get(a), sessions.get(b)];
}

test("both sides agree and can talk both ways", async () => {
  const [a, b] = await connect();
  assert.match(a.code, /^\d{4} \d{4}$/);
  assert.equal(a.code, b.code);
  assert.equal(await b.open(1, await a.seal(1, "héllo 👋")), "héllo 👋");
  assert.equal(await a.open(1, await b.seal(1, "hi")), "hi");
});

test("changed, renumbered or reflected messages do not open", async () => {
  const [a, b] = await connect();
  const sealed = await a.seal(1, "hello");
  const changed = (sealed[0] === "A" ? "B" : "A") + sealed.slice(1);
  await assert.rejects(b.open(1, changed));
  await assert.rejects(b.open(2, sealed));
  await assert.rejects(a.open(1, sealed));
});

test("a key swapped after the commit is caught", async () => {
  const other = new Handshake(true, () => {});
  await other.begin();
  const fake = Buffer.concat([other.nonce, other.mine]).toString("base64");
  await assert.rejects(connect((kind, data) => (kind === "reveal" ? fake : data)), /commit mismatch/);
});

test("someone in the middle gives the two sides different codes", async () => {
  // The middle runs one honest exchange with each side.
  const [a] = await connect();
  const [, b] = await connect();
  assert.notEqual(a.code, b.code);
  await assert.rejects(b.open(1, await a.seal(1, "hello")));
});
