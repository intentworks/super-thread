import assert from "node:assert/strict";
import test from "node:test";
import { parseProposal, replyProgress, visibleReply } from "../src/main/application/personal-agent";
import { CodexTurn } from "../src/main/runtime/codex-app-server";

function conversation() {
  const sent: object[] = [];
  const progress: string[] = [];
  const phases: string[] = [];
  const turn = new CodexTurn("/tmp/Agent Home", "plan", "question", msg => sent.push(msg), text => progress.push(text), phase => phases.push(phase));
  const receive = (event: object) => turn.receive(JSON.stringify(event));
  const notify = (method: string, params: object) =>
    receive({method, params:{threadId:"chat",turnId:"turn",itemId:"a",...params}});
  turn.start();
  receive({id:1,result:{}});
  receive({id:2,result:{thread:{id:"chat"}}});
  receive({id:3,result:{turn:{id:"turn"}}});
  return {sent, progress, phases, notify, receive};
}

test("Codex streams only matching assistant text and reconciles completed items without duplication", () => {
  const {sent,progress,notify,receive} = conversation();
  assert.deepEqual(sent.map(entry => (entry as {method:string}).method), ["initialize","initialized","thread/start","turn/start"]);
  assert.match(JSON.stringify(sent[2]), /"sandbox":"read-only"/);
  assert.match(JSON.stringify(sent[2]), /"ephemeral":true/);
  notify("item/agentMessage/delta", {delta:"**读"});
  notify("item/reasoning/textDelta", {delta:"hidden"});
  notify("item/agentMessage/delta", {turnId:"other",delta:"ignore"});
  notify("item/agentMessage/delta", {threadId:"other",delta:"ignore"});
  notify("item/agentMessage/delta", {delta:"书**"});
  assert.deepEqual(progress, ["**读","**读书**"]);
  notify("item/completed", {item:{id:"a",type:"agentMessage",text:"**读书**"}});
  notify("item/completed", {item:{id:"b",type:"agentMessage",text:"Next"}});
  receive({id:4,method:"item/commandExecution/requestApproval",params:{}});
  assert.ok("error" in sent[4]!);
  assert.equal(notify("turn/completed",{turn:{id:"turn",status:"completed"}}),"**读书**\n\nNext");
});

test("Codex failures and interrupts never resolve as a successful reply", () => {
  for (const status of ["failed","interrupted"]) {
    const {notify} = conversation();
    notify("item/agentMessage/delta",{delta:"partial"});
    assert.throws(() => notify("turn/completed",{turn:{id:"turn",status}}));
  }
  assert.throws(() => conversation().receive({id:3,error:{message:"401 Unauthorized"}}), /codex login/);
});

test("plan markup stays hidden even when tags arrive one character at a time", () => {
  const body = "## 阅读\n";
  const plan = '<plan>{"threads":[{"key":"book","name":"Read","content":"Read a chapter"}]}</plan>';
  for (let i=1;i<=plan.length;i++) assert.equal(visibleReply(body+plan.slice(0,i)),body);
  assert.equal(parseProposal(body+plan).plan?.threads.length,1);
  assert.doesNotMatch(parseProposal(body+plan.slice(0,-2)).answer,/threads/);
  assert.equal(visibleReply("x < y"),"x < y");
});

test("Codex reports transport setup separately from waiting for assistant text", () => {
  const {phases, progress, notify} = conversation();
  assert.deepEqual(phases, ["connecting", "thinking"]);
  assert.deepEqual(progress, []);
  notify("item/reasoning/textDelta", {delta:"private reasoning"});
  assert.deepEqual(progress, []);
  notify("item/agentMessage/delta", {delta:"Ready"});
  assert.deepEqual(progress, ["Ready"]);
});

test("hidden plan generation changes the visible status without leaking proposal JSON", () => {
  const body = "Here is the plan.\n";
  const plan = '<plan>{"threads":[{"key":"a","name":"Read","content":"Read"}]}</plan>';
  assert.deepEqual(replyProgress(body), {answer:body, phase:"writing"});
  for (let i = 6; i <= plan.length; i++) {
    assert.deepEqual(replyProgress(body + plan.slice(0,i)), {answer:body, phase:"generating-plan"});
  }
  assert.deepEqual(replyProgress("<plan>"), {answer:"", phase:"generating-plan"});
});

test("a late turn acknowledgement does not replace an already streaming reply with a waiting status", () => {
  const phases: string[] = [];
  const progress: string[] = [];
  const turn = new CodexTurn("/tmp/Agent Home", "plan", "question", () => {}, text => progress.push(text), phase => phases.push(phase));
  turn.receive(JSON.stringify({id:1,result:{}}));
  turn.receive(JSON.stringify({id:2,result:{thread:{id:"chat"}}}));
  turn.receive(JSON.stringify({method:"item/agentMessage/delta",params:{threadId:"chat",turnId:"turn",itemId:"a",delta:"Hello"}}));
  turn.receive(JSON.stringify({id:3,result:{turn:{id:"turn"}}}));
  assert.deepEqual(progress, ["Hello"]);
  assert.deepEqual(phases, ["connecting"]);
});

test("discussion hides confirmation markers and never signals premature plan generation", () => {
  const body = "Generate a preview?";
  const marker = "<ready/>";
  for (let i = 1; i <= marker.length; i++) {
    assert.deepEqual(replyProgress(body + marker.slice(0, i), false), {answer:body, phase:"writing"});
  }
  assert.deepEqual(replyProgress("<plan>{", false), {answer:"", phase:"writing"});
});
