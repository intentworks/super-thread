import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { CodexTurn } from "../src/main/runtime/codex-app-server";
import { SelectionOrganizer } from "../src/main/application/selection-organizer";

const request = { action:"organize", id:randomUUID(), from:"A", to:"B", text:"example" };

test("selections never use saved conversations, custom instructions or work tools", async () => {
  const home = await mkdtemp(join(tmpdir(), "organizer-"));
  await writeFile(join(home,"preferences.json"),JSON.stringify({language:"zh", text:"private preference"}));
  const organizer = new SelectionOrganizer(home, {
    async check() { return "test"; },
    async reply(_home, _prompt, _signal, _progress, _phase, session) {
      assert.equal(session.threadId, undefined);
      assert.equal(session.recoveryHistory(), undefined);
      assert.throws(() => session.call("read_document",{}));
      const sent: object[] = [];
      const turn = new CodexTurn(home, "organize", "request", msg => sent.push(msg), () => {}, undefined, session);
      turn.start();
      for (const [id, result] of [[1,{}],["config",{config:{}}],[2,{thread:{id:"temp"}}],[3,{turn:{id:"turn"}}]]) {
        turn.receive(JSON.stringify({id,result}));
      }
      assert.match(JSON.stringify(sent), /"ephemeral":true,"dynamicTools":\[\]/);
      assert.match(JSON.stringify(sent), /Simplified Chinese/);
      assert.doesNotMatch(JSON.stringify(sent), /private preference/);
      turn.receive(JSON.stringify({id:"bad",method:"item/tool/call",params:{threadId:"temp",turnId:"turn",tool:"list_todos"}}));
      assert.match(JSON.stringify(sent.at(-1)), /Unsupported request/);
      return "整理";
    }
  });
  assert.equal(await organizer.request(request), "整理");
  assert.equal(await organizer.request(request), "整理");
  assert.deepEqual(await readdir(home), ["preferences.json"]);
});

test("cancellation discards a delayed response and does not affect another request", async () => {
  const home = await mkdtemp(join(tmpdir(), "organizer-cancel-"));
  let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; });
  const organizer = new SelectionOrganizer(home, {
    async check() { return "test"; },
    async reply(_home, _prompt, signal) {
      started();
      return new Promise<string>(resolve => signal.addEventListener("abort", () => resolve("stale")));
    }
  });
  const pending = organizer.request(request);
  await ready;
  await organizer.request({action:"cancel", id:randomUUID()});
  await assert.rejects(organizer.request(request), /Another selection/);
  await organizer.request({action:"cancel", id:request.id});
  assert.equal(await pending, undefined);
  assert.deepEqual(await readdir(home), []);
});
