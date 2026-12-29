import { lstatSync, mkdirSync, unlinkSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { createServer, request } from "node:http";
import { ServerService } from "./service";

process.umask(0o077);
const home = process.env.SUPERTHREAD_SERVER_DIR || join(homedir(), ".superthread", "server");
mkdirSync(home, { recursive: true, mode: 0o700 });
const socketPath = join(home, "api.sock");

if (process.argv[2] === "request") {
  const call = request({ socketPath, method: "POST", path: "/v1" }, (response) =>
    response.pipe(process.stdout),
  );
  call.on("error", () => {
    process.exitCode = 1;
  });
  process.stdin.pipe(call);
} else {
  let service: ServerService;
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== "POST" || req.url !== "/v1") throw Error("Invalid endpoint.");
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 128 * 1024 * 1024) throw Error("Upload exceeds 128 MiB.");
        chunks.push(chunk);
      }
      const reply = await service.request(JSON.parse(Buffer.concat(chunks).toString()));
      res.end(JSON.stringify({ reply }));
    } catch (error) {
      res.end(JSON.stringify({ error: error instanceof Error ? error.message : "Request failed." }));
    }
  });
  // A killed LaunchAgent can leave its socket behind. Never unlink a live listener.
  if (process.platform === "darwin" && lstatSync(socketPath, { throwIfNoEntry: false })?.isSocket()) {
    await new Promise<void>((resolve, reject) => {
      const probe = createConnection(socketPath);
      probe.once("connect", () => {
        probe.destroy();
        reject(Error("SuperThread Server is already running."));
      });
      probe.once("error", (error) => {
        if ((error as NodeJS.ErrnoException).code === "ECONNREFUSED") {
          try {
            unlinkSync(socketPath);
          } catch (failure) {
            reject(failure);
          }
          resolve();
        } else reject(error);
      });
    });
  }
  server.listen(socketPath, () => {
    service = new ServerService(home);
    console.info("SuperThread Server ready · protocol 1");
  });
  process.once("SIGTERM", () =>
    server.close(async () => {
      await service.shutdown();
      process.exit();
    }),
  );
}
