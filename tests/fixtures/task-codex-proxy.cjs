const { WebSocketServer } = require("ws");
const { createServer } = require("node:http");
const { Duplex } = require("node:stream");
const { appendFileSync } = require("node:fs");
const server = createServer();
const proxy = new WebSocketServer({ noServer: true });
const transport = Duplex.from({ readable: process.stdin, writable: process.stdout });
server.on("upgrade", (request, socket, head) =>
  proxy.handleUpgrade(request, socket, head, (ws) => {
    const threadId = "task-session";
    const turnId = "assigned";
    const send = (value) => ws.send(JSON.stringify(value));
    const emit = (method, params) => send({ method, params: { threadId, turnId, ...params } });
    ws.on("message", (bytes) => {
      const msg = JSON.parse(bytes.toString());
      appendFileSync("invocation", JSON.stringify(msg) + "\n");
      const reply = (result) => send({ id: msg.id, result });
      switch (msg.method) {
        case "initialize":
          return reply({});
        case "thread/start":
          return reply({ thread: { id: threadId } });
        case "thread/name/set":
          return reply({});
        case "turn/start":
          if (msg.params.input[0].text === "# Hold" && process.env.TASK_FORWARD)
            require("node:fs").writeFileSync("forward", process.env.TASK_FORWARD);
          if (msg.params.input[0].text === "disconnect") return ws.close();
          emit("item/started", { item: { type: "commandExecution", command: "private" } });
          reply({ turn: { id: turnId } });
          if (msg.params.input[0].text === "commentary") {
            emit("item/completed", { item: { type: "agentMessage", phase: "commentary", text: "Completed step one." } });
            emit("turn/completed", { turn: { id: turnId, status: "completed" } });
            return;
          }
          if (["cancel", "# Hold"].includes(msg.params.input[0].text)) return;
          send({ id: 7, method: "item/commandExecution/requestApproval", params: { threadId, turnId } });
          return;
        case "turn/interrupt":
          return reply({});
        default:
          if (msg.id !== 7 || !msg.error) return;
          emit("turn/completed", { turn: { id: "other", status: "failed" } });
          emit("item/completed", { item: { type: "agentMessage", phase: "final_answer", text: "fixture result" } });
          for (const foreign of [{ threadId: "other" }, { turnId: "other" }])
            emit("item/completed", { ...foreign, item: { type: "agentMessage", text: "unrelated" } });
          emit("turn/completed", { turn: { id: turnId, status: "completed" } });
      }
    });
  }),
);
server.emit("connection", transport);
