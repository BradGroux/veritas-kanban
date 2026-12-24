import { WebSocketServer, WebSocket } from "ws";

// Presence is ephemeral. Only authenticated account slots and visible task IDs
// leave this process. All work and permissions still use the HTTP routes.
export function attachLive(server, store, authorize, clock = Date.now) {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 128,
    perMessageDeflate: false,
  });
  function update(ws, attempts = false) {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      const current = store.session(ws.key);
      if (!current || current.id !== ws.user || store.workspace !== ws.workspace)
        return ws.close(4401, "Sign in again");
      if (current.role !== ws.role) return ws.close(4403, "Access changed");
      const revision = store.revision();
      const chat = store.discussion.revision();
      if (
        (attempts && current.role === "owner") ||
        ws.revision !== revision ||
        ws.version !== current.version ||
        ws.chat !== chat
      ) {
        ws.chat = chat;
        ws.send(
          JSON.stringify({
            revision,
            version: current.version,
            ...(chat ? { chat } : {}),
            ...(attempts && current.role === "owner" ? { attempts: true } : {}),
          }),
        );
        ws.revision = revision;
        ws.version = current.version;
      }
      return current;
    } catch {
      ws.close(1011, "Cannot verify session");
    }
  }
  let boardRevision, visible;
  function tick(attempts = false) {
    const now = clock();
    const recipients = [];
    const people = new Map();
    // Revalidate every socket before collecting or delivering any presence.
    for (const socket of sockets.clients) {
      const user = update(socket, attempts);
      if (!user || !socket.pulse) continue;
      if (now - socket.pulse.at >= 35000) {
        socket.close(4000, "Presence expired");
        continue;
      }
      recipients.push(socket);
      const member = people.get(user.slot) ?? {
        slot: user.slot,
        away: true,
        editing: [],
      };
      people.set(user.slot, member);
      if (socket.pulse.away) continue;
      member.away = false;
      const id = socket.pulse.editing;
      if (id == null || !["owner", "admin", "member"].includes(user.role))
        continue;
      if (boardRevision !== socket.revision) {
        visible = store.visibleTaskIds();
        boardRevision = socket.revision;
      }
      if (visible.has(id) && !member.editing.includes(id))
        member.editing.push(id);
      if (visible.has(id) && socket.pulse.field)
        (member.fields ??= {})[id] = socket.pulse.field;
    }
    const snapshot = JSON.stringify({ presence: [...people.values()] });
    for (const socket of recipients) {
      if (socket.lastPresence === snapshot && !socket.ack) continue;
      if (socket.bufferedAmount > 65536) {
        socket.terminate();
        continue;
      }
      socket.send(snapshot);
      socket.lastPresence = snapshot;
      socket.ack = false;
    }
  }
  const timer = setInterval(tick, 1000);
  timer.unref();
  server.on("close", () => clearInterval(timer));
  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy());
    try {
      const { key } = authorize(req);
      const user = store.session(key);
      if (!user || req.url !== "/live/" + store.workspace) throw Error();
      sockets.handleUpgrade(req, socket, head, (ws) => {
        ws.workspace = store.workspace;
        ws.key = key;
        ws.user = user.id;
        ws.role = user.role;
        ws.on("error", () => ws.terminate());
        ws.on("message", (data, binary) => {
          if (!binary && data.toString() === "refresh") return update(ws);
          let pulse;
          try {
            if (!binary) pulse = JSON.parse(data.toString());
          } catch {}
          if (
            !pulse ||
            typeof pulse.away !== "boolean" ||
            !(pulse.editing === null || Number.isSafeInteger(pulse.editing)) ||
            Object.keys(pulse).length !==
              ([
                "Title",
                "Description",
                "Checklist",
                "Work product",
                "Blocker",
                "Handoff",
                "Expected work",
              ].includes(pulse.field)
                ? 3
                : 2) ||
            (pulse.field !== undefined && Object.keys(pulse).length !== 3)
          )
            return ws.close(1008, "Invalid presence");
          // Refresh and presence both require the current account before
          // accepting state. The delivery tick validates the recipient again.
          if (!update(ws)) return;
          ws.pulse = {
            at: clock(),
            away: pulse.away,
            editing: pulse.editing,
            field: pulse.field,
          };
          ws.ack = true;
        });
        update(ws);
      });
    } catch {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    }
  });
  return tick;
}
