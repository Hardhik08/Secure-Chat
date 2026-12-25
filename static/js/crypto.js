// End-to-end encryption with the browser's built-in Web Crypto.
//
// Key exchange, with A as the person who sent the request:
//   A -> B  commit   hash of A's public key and a random nonce
//   B -> A  key      B's public key
//   A -> B  reveal   A's public key and the nonce
//
// The commit step matters. Without it, whoever controls the server could swap
// the keys and keep trying until the short safety codes matched on both sides.

const subtle = globalThis.crypto?.subtle;
export const supported = Boolean(subtle);

const text = new TextEncoder();
const CURVE = { name: "ECDH", namedCurve: "P-256" };

const toBase64 = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

function join(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const hash = async (...parts) => new Uint8Array(await subtle.digest("SHA-256", join(...parts)));

function same(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export class Handshake {
  constructor(initiator, send) {
    this.initiator = initiator;
    this.send = send; // (kind, data) => void
  }

  async begin() {
    this.pair = await subtle.generateKey(CURVE, false, ["deriveBits"]);
    this.mine = new Uint8Array(await subtle.exportKey("raw", this.pair.publicKey));
    if (this.initiator) {
      this.nonce = crypto.getRandomValues(new Uint8Array(32));
      this.send("commit", toBase64(await hash(this.nonce, this.mine)));
    }
  }

  // Returns a Session once the exchange is complete, otherwise null.
  async receive(kind, data) {
    const bytes = fromBase64(data);
    if (this.initiator && kind === "key" && !this.done) {
      this.done = true;
      this.send("reveal", toBase64(join(this.nonce, this.mine)));
      return this.finish(this.mine, bytes, bytes);
    }
    if (!this.initiator && kind === "commit" && !this.commit) {
      this.commit = bytes;
      this.send("key", toBase64(this.mine));
      return null;
    }
    if (!this.initiator && kind === "reveal" && this.commit && !this.done) {
      this.done = true;
      this.nonce = bytes.slice(0, 32);
      const theirs = bytes.slice(32);
      if (!same(await hash(this.nonce, theirs), this.commit)) throw new Error("commit mismatch");
      return this.finish(theirs, this.mine, theirs);
    }
    throw new Error("unexpected key exchange step");
  }

  async finish(a, b, theirs) {
    const peer = await subtle.importKey("raw", theirs, CURVE, false, []);
    const shared = await subtle.deriveBits({ name: "ECDH", public: peer }, this.pair.privateKey, 256);
    const base = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey", "deriveBits"]);
    const salt = await hash(a, b, this.nonce);
    const params = (info) => ({ name: "HKDF", hash: "SHA-256", salt, info: text.encode(info) });
    const key = (info, use) =>
      subtle.deriveKey(params(info), base, { name: "AES-GCM", length: 256 }, false, [use]);

    const [out, into] = this.initiator ? ["a to b", "b to a"] : ["b to a", "a to b"];
    const code = new DataView(await subtle.deriveBits(params("safety code"), base, 64));
    const digits = String(code.getBigUint64(0) % 100000000n).padStart(8, "0");
    this.pair = null;
    return new Session(await key(out, "encrypt"), await key(into, "decrypt"), digits);
  }
}

export class Session {
  constructor(sealKey, openKey, code) {
    this.sealKey = sealKey;
    this.openKey = openKey;
    this.code = `${code.slice(0, 4)} ${code.slice(4)}`;
  }

  // Each direction has its own key and n never repeats, so the nonce is unique.
  // A changed or renumbered message fails to open.
  static iv(n) {
    const iv = new Uint8Array(12);
    new DataView(iv.buffer).setUint32(8, n);
    return iv;
  }

  async seal(n, message) {
    const params = { name: "AES-GCM", iv: Session.iv(n) };
    return toBase64(new Uint8Array(await subtle.encrypt(params, this.sealKey, text.encode(message))));
  }

  async open(n, data) {
    const params = { name: "AES-GCM", iv: Session.iv(n) };
    return new TextDecoder().decode(await subtle.decrypt(params, this.openKey, fromBase64(data)));
  }
}
