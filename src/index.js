// Gato Portal: passes small messages between two to four Gatos. Stores nothing, inspects nothing.
import { DurableObject } from "cloudflare:workers";

const MAX_BYTES = 256;     // a message is only looks, a position or an emote
const MAX_GATOS = 4;
const MAX_PER_SEC = 40;    // no real Gato sends more than that

export default {
  async fetch(req, env) {
    const m = new URL(req.url).pathname.match(/^\/r\/([0-9a-f]{64})$/);
    if (!m) return new Response("Gato Portal, up to " + MAX_GATOS + " Gatos", { status: 200 });
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Gatos only", { status: 426 });
    return env.ROOM.get(env.ROOM.idFromName(m[1])).fetch(req);
  },
};

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.rate = new WeakMap();
  }
  live() { return this.ctx.getWebSockets().filter((s) => s.readyState === 1); }
  info(s) { return s.deserializeAttachment() ?? { v: 1, slot: 0 }; }
  // 2 = state. Old Gatos: is anyone here? New ones: who is here (one bit per seat) and which seat is mine
  state(list) {
    const mask = list.reduce((m, s) => m | (1 << this.info(s).slot), 0);
    for (const s of list) {
      const { v, slot } = this.info(s);
      try { s.send(new Uint8Array(v === 2 ? [2, mask, slot, 255] : [2, list.length > 1 ? 1 : 0])); } catch {}
    }
  }
  async fetch(req) {
    const id = req.headers.get("X-Gato") ?? "";
    if (!/^[0-9a-f]{16}$/.test(id)) return new Response("Not a Gato", { status: 400 });
    // same PC again: the old connection is dead, drop it
    for (const s of this.ctx.getWebSockets(id)) { try { s.close(4001, "replaced"); } catch {} }
    const others = this.live().filter((s) => !this.ctx.getTags(s).includes(id));
    // New Gatos (V: 2) are told who is speaking, and four of them fit in. With an old one inside it stays at two
    const v = req.headers.get("X-Gato-V") === "2" ? 2 : 1;
    const max = v === 2 && others.every((s) => this.info(s).v === 2) ? MAX_GATOS : 2;
    if (others.length >= max) return new Response("Full", { status: 409 });
    const taken = others.map((s) => this.info(s).slot);
    let slot = 0;
    while (taken.includes(slot)) slot++;
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [id]);
    server.serializeAttachment({ v, slot });
    this.state([...others, server]);
    return new Response(null, { status: 101, webSocket: client });
  }
  webSocketMessage(ws, msg) {
    if (typeof msg === "string" || msg.byteLength > MAX_BYTES) return ws.close(1009, "too large");
    const now = Date.now(), r = this.rate.get(ws);
    if (!r || now - r.t > 1000) this.rate.set(ws, { t: now, n: 1 });
    else if (++r.n > MAX_PER_SEC) return;
    const from = this.info(ws).slot, body = new Uint8Array(msg), tagged = new Uint8Array(body.length + 1);
    tagged[0] = 0xf0 | from;
    tagged.set(body, 1);
    for (const s of this.live()) if (s !== ws) { try { s.send(this.info(s).v === 2 ? tagged : body); } catch {} }
  }
  gone(ws) { this.state(this.live().filter((s) => s !== ws)); }
  webSocketClose(ws, code) {
    if (code !== 4001) this.gone(ws);
    try { ws.close(1000); } catch {}
  }
  webSocketError(ws) { this.gone(ws); }
}
