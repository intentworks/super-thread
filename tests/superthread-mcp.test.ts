import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { SuperThreadMcp, type SuperThreadMcpTerminal } from "../src/main/runtime/superthread-mcp";
import { codexRecordingScript } from "../src/main/runtime/codex-recording-script";
import { createPlannedWorkThreadsSchema } from "../src/shared/contract";
import type { WorkThread } from "../src/shared/domain";

const exec = promisify(execFile);

test("planning is available in confirmed Terminals while document access stays scoped to its Work Thread", async (context) => {
  const documents = new Map([["A", { name: "Project A", content: "Alpha", revision: 0 }], ["B", { name: "Project B", content: "Beta", revision: 0 }]]);
  const openThreads: WorkThread[] = Array.from({ length: 26 }, (_, index) => ({
    id: `existing-${index.toString().padStart(2, "0")}`, name: `Existing ${index}`, pinned: false,
    status: (["active", "planned", "pending"] as const)[index % 3]!,
    document: "x".repeat(799) + "📚", createdAt: "", updatedAt: ""
  }));
  const createdFrom: object[] = [];
  const server = new SuperThreadMcp({
    read: (id) => documents.get(id)!,
    edit: async (id, revision, edit, authorized) => {
      assert.ok(authorized());
      const document = documents.get(id)!;
      if (document.revision !== revision) return { ...document, status: "conflict" };
      assert.equal(edit.kind, "append");
      document.content += edit.markdown;
      document.revision++;
      return { ...document, status: "saved" };
    },
    listWorkThreads: (afterId = "") => openThreads.filter((thread) => thread.id > afterId),
    createPlannedThreads: async (scope, raw, authorized) => {
      assert.ok(authorized());
      const { threads } = createPlannedWorkThreadsSchema.parse(raw);
      createdFrom.push(scope);
      const predecessorId = "workThreadId" in scope ? scope.workThreadId : null;
      return threads.map(({ key, name }) => ({ key, id: "new-thread", name, status: "planned", predecessorId, activation: predecessorId ? "manual" : null, todoCount: 0 }));
    }
  });
  await server.start();
  context.after(() => server.stop());
  const baseUrl = `http://127.0.0.1:${server.port}`;
  const a = server.registerTerminal("terminal-a", server.port!, { workThreadId: "A" });
  const b = server.registerTerminal("terminal-b", server.port!, { workThreadId: "B" });
  const standalone = server.registerTerminal("standalone", server.port!, { workspaceId: "standalone-workspace" });
  const control = async (terminal: SuperThreadMcpTerminal, fields: object): Promise<{ token?: string; error?: string }> => {
    const nonce = randomBytes(32).toString("hex");
    const body = JSON.stringify(fields);
    const sign = (message: string): string => createHmac("sha256", terminal.secret).update(message).digest("hex");
    const response = await fetch(baseUrl + "/session", { method: "POST", body, headers: {
      "X-SuperThread-Terminal": terminal.id, "X-SuperThread-Nonce": nonce, "X-SuperThread-Proof": sign(nonce + "\n" + body)
    } });
    assert.equal(response.status, 200);
    const content = await response.text();
    assert.equal(response.headers.get("X-SuperThread-Proof"), sign(nonce + "\nresponse\n" + content));
    return JSON.parse(content);
  };
  const rpc = (token: string, method: string, params?: object) => fetch(baseUrl + "/mcp", {
    method: "POST", headers: { Authorization: "Bearer " + token },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  });
  const call = async (token: string, name: string, args: object = {}) => {
    const response = await rpc(token, "tools/call", { name, arguments: args });
    assert.equal(response.status, 200);
    const { result } = await response.json();
    return { data: JSON.parse(result.content[0].text), error: result.isError };
  };
  await control(a, { action: "resume", codexId: "cold-session" });
  assert.match((await control(b, { action: "resume", codexId: "cold-session" })).error!, /another WorkThread/);
  const { token: aToken } = await control(a, { action: "start" });
  assert.ok(aToken);
  const handshake = await rpc(aToken, "initialize", { protocolVersion: "2025-11-25" });
  assert.equal((await handshake.json()).result.serverInfo.name, "superthread");
  const batch = { threads: [{ key: "chapter", name: "Read Chapter 1", content: "Write a summary", predecessor: "current" }] };
  assert.equal((await call(aToken, "read_document")).error, true);
  assert.equal((await call(aToken, "create_work_threads", batch)).error, true);
  assert.equal((await call(aToken, "list_work_threads")).error, true);
  await control(a, { action: "confirm", token: aToken, codexId: "codex-a" });
  const { token: bToken } = await control(b, { action: "start" });
  assert.ok(bToken);
  await control(b, { action: "confirm", token: bToken, codexId: "codex-b" });
  assert.equal((await call(aToken, "read_document")).data.markdown, "Alpha");
  assert.equal((await call(bToken, "read_document")).data.markdown, "Beta");
  const tools = await (await rpc(aToken, "tools/list")).json();
  assert.deepEqual(tools.result.tools.map(({ name }: { name: string }) => name), ["read_document", "list_work_threads", "update_document", "create_work_threads"]);
  server.memory = (thread,sessions,input) => ({thread,sessions,input});
  assert.deepEqual((await call(aToken, "search_memories", {query:"test"})).data,
    {thread:"A",sessions:["terminal-a"],input:{query:"test",limit:5}});
  assert.equal((await call(aToken, "search_memories", {query:"test",project:"outside"})).error,true);
  const firstPage = (await call(aToken, "list_work_threads")).data;
  assert.equal(firstPage.currentWorkThreadId, "A");
  assert.equal(firstPage.threads.length, 25);
  assert.equal(firstPage.threads[0].documentExcerpt, "x".repeat(799));
  assert.equal(firstPage.nextAfterId, "existing-24");
  const secondPage = (await call(aToken, "list_work_threads", { afterId: firstPage.nextAfterId })).data;
  assert.equal(secondPage.threads[0].id, "existing-25");
  assert.equal(secondPage.nextAfterId, null);
  const badBatch = { threads: [{ ...batch.threads[0], todos: [{ title: "Read", date: "2026-02-30" }] }] };
  const invalid = await call(aToken, "create_work_threads", badBatch);
  assert.equal(invalid.error, true);
  assert.deepEqual(invalid.data.issues[0].path, ["threads", 0, "todos", 0, "date"]);
  assert.deepEqual((await call(aToken, "create_work_threads", batch)).data.threads, [
    { key: "chapter", id: "new-thread", name: "Read Chapter 1", status: "planned", predecessorId: "A", activation: "manual", todoCount: 0 }
  ]);
  const { token: standaloneToken } = await control(standalone, { action: "start" });
  assert.ok(standaloneToken);
  await control(standalone, { action: "confirm", token: standaloneToken, codexId: "codex-standalone" });
  const standaloneTools = await (await rpc(standaloneToken, "tools/list")).json();
  assert.deepEqual(standaloneTools.result.tools.map(({ name }: { name: string }) => name), ["list_work_threads", "create_work_threads"]);
  assert.equal((await call(standaloneToken, "list_work_threads")).data.currentWorkThreadId, null);
  assert.equal((await call(standaloneToken, "read_document")).error, true);
  assert.equal((await call(standaloneToken, "update_document")).error, true);
  const standaloneBatch = { threads: [{ ...batch.threads[0], predecessor: undefined }] };
  assert.equal((await call(standaloneToken, "create_work_threads", standaloneBatch)).error, false);
  assert.deepEqual(createdFrom, [{ workThreadId: "A" }, { workspaceId: "standalone-workspace" }]);
  assert.match((await control(b, { action: "resume", codexId: "codex-standalone" })).error!, /another WorkThread or standalone Workspace/);
  const edit = { kind: "append", markdown: " updated" };
  assert.deepEqual((await call(aToken, "update_document", { baseRevision: 0, edit })).data, { status: "saved", revision: 1 });
  assert.equal((await call(aToken, "update_document", { baseRevision: 0, edit })).error, true);
  assert.equal((await call(aToken, "read_document")).data.markdown, "Alpha updated");
  assert.equal((await call(bToken, "read_document")).data.markdown, "Beta");
  assert.match((await control(b, { action: "resume", codexId: "codex-a" })).error!, /another WorkThread/);
  assert.match((await control(standalone, { action: "fork", codexId: "codex-a" })).error!, /another WorkThread/);
  assert.equal((await fetch(baseUrl + "/mcp", { method: "POST", headers: { Origin: "http://example.test" } })).status, 403);
  server.closeTerminal("terminal-a");
  assert.equal((await rpc(aToken, "tools/list")).status, 401);
  assert.equal((await rpc(aToken, "tools/call", { name: "create_work_threads", arguments: batch })).status, 401);
  const reopened = server.registerTerminal("terminal-a-reopened", server.port!, { workThreadId: "A" });
  assert.equal((await control(reopened, { action: "resume", codexId: "codex-a" })).token, aToken);
  assert.equal((await call(aToken, "read_document")).data.markdown, "Alpha updated");
});

test("the Codex relay waits through a cold tunnel and injects the authenticated MCP connection", async (context) => {
  const server = new SuperThreadMcp({
    read: () => ({ name: "Doc", content: "Bridge notes", revision: 0 }),
    edit: async (id, revision, edit, authorized) => {
      assert.ok(authorized());
      assert.equal(id, "work");
      assert.deepEqual(edit, {kind:"append", markdown:"review"});
      return {status: revision === 0 ? "saved" : "conflict", revision:1, content:"Bridge notes"};
    },
    listWorkThreads: () => [],
    createPlannedThreads: async (scope, raw, authorized) => {
      assert.ok(authorized());
      assert.deepEqual(scope, {workThreadId:"work"});
      const {threads} = createPlannedWorkThreadsSchema.parse(raw);
      return threads.map(({key,name}) => ({key,name,id:"new",status:"planned",predecessorId:null,activation:null,todoCount:0}));
    }
  });
  await server.start();
  context.after(() => server.stop());
  let connections = 0;
  const tunnel = createServer(client => {
    connections++;
    // Drop the first attempt at both preparing and confirming the binding.
    if (connections === 1 || connections === 3) {
      client.destroy();
      return;
    }
    const upstream = connect(server.port!, "127.0.0.1");
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve, reject) => {
    tunnel.once("error", reject);
    tunnel.listen(0, "127.0.0.1", resolve);
  });
  context.after(() => tunnel.close());
  const directory = await mkdtemp(join(tmpdir(), "superthread-doc-relay-"));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const helper = join(directory, "collector.py");
  await writeFile(helper, codexRecordingScript);
  const settings = server.registerTerminal("terminal", (tunnel.address() as AddressInfo).port, { workThreadId: "work" });
  const other = server.registerTerminal("other", server.port!, { workspaceId: "standalone-workspace" });
  const { stdout, stderr } = await exec("python3", ["-c", `
import json, runpy, sys, urllib.request
scope = runpy.run_path(sys.argv[1])
DocumentRelay = scope["DocumentRelay"]
original = {"id": 1, "method": "thread/start", "params": {"cwd": "/tmp", "config": {"mcp_servers": {"other": {"url": "https://example.test"}}}}}
emit = []
relay = DocumentRelay(json.loads(sys.argv[2]), emit.append)
message = json.loads(relay.outgoing(json.dumps(original).encode()))
servers = message["params"]["config"]["mcp_servers"]
assert set(servers) == {"other", "superthread"} and message["params"]["cwd"] == "/tmp"
mcp = servers["superthread"]
denied = []
other = DocumentRelay(json.loads(sys.argv[3]), denied.append)
response = b'{"id":1,"result":{"thread":{"id":"codex-doc"}}}'
assert relay.incoming(response) == response
resume = b'{"id":2,"method":"thread/resume","params":{"threadId":"codex-doc"}}'
assert other.outgoing(resume) is None
assert json.loads(denied[0])["id"] == 2
resumed = json.loads(relay.outgoing(resume))
assert resumed["params"]["config"]["mcp_servers"] == {"superthread": mcp}
resumed_response = b'{"id":2,"result":{"thread":{"id":"codex-doc"}}}'
assert relay.incoming(resumed_response) == resumed_response
helper = b'{"id":3,"method":"thread/start","params":{"ephemeral":true}}'
assert relay.outgoing(helper) == helper
def call(name, args, failed=False):
    data = json.dumps({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":name,"arguments":args}}).encode()
    request = urllib.request.Request(mcp["url"], data=data, headers=mcp["http_headers"])
    with urllib.request.urlopen(request) as opened:
        payload = json.load(opened)["result"]
    assert payload["isError"] == failed
    return json.loads(payload["content"][0]["text"])
assert call("read_document", {})["markdown"] == "Bridge notes"
assert call("list_work_threads", {})["currentWorkThreadId"] == "work"
edit = {"kind":"append","markdown":"review"}
assert call("update_document", {"baseRevision":0,"edit":edit})["status"] == "saved"
assert call("update_document", {"baseRevision":2,"edit":edit}, True)["status"] == "conflict"
assert call("create_work_threads", {"threads":[{"key":"a","name":"Review","content":"Check"}]})["threads"][0]["name"] == "Review"
print("DOCUMENT_RELAY_OK")
`, helper, JSON.stringify(settings), JSON.stringify(other)], { timeout: 10_000 });
  assert.match(stdout, /DOCUMENT_RELAY_OK/);
  assert.equal(stderr, "");
  assert.equal(connections, 11);
});
