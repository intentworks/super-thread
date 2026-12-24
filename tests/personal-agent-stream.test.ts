import assert from "node:assert/strict";
import test from "node:test";
import { visibleReply } from "../src/main/application/personal-agent";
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
  receive({id:"config",result:{config:{mcp_servers:{remote:{enabled:true,url:"private"}}}}});
  receive({id:2,result:{thread:{id:"chat"}}});
  receive({id:3,result:{turn:{id:"turn"}}});
  return {turn, sent, progress, phases, notify, receive};
}

test("Codex streams only matching assistant text and reconciles completed items without duplication", () => {
  const {sent,progress,notify,receive} = conversation();
  assert.deepEqual(sent.map(entry => (entry as {method:string}).method), ["initialize","initialized","config/read","thread/start","turn/start"]);
  assert.match(JSON.stringify(sent[3]), /"sandbox":"read-only"/);
  assert.match(JSON.stringify(sent[3]), /"ephemeral":true/);
  notify("item/agentMessage/delta", {delta:"**读"});
  notify("item/reasoning/textDelta", {delta:"hidden"});
  notify("item/agentMessage/delta", {turnId:"other",delta:"ignore"});
  notify("item/agentMessage/delta", {threadId:"other",delta:"ignore"});
  notify("item/agentMessage/delta", {delta:"书**"});
  assert.deepEqual(progress, ["**读","**读书**"]);
  notify("item/completed", {item:{id:"a",type:"agentMessage",text:"**读书**"}});
  notify("item/completed", {item:{id:"b",type:"agentMessage",text:"Next"}});
  receive({id:4,method:"item/commandExecution/requestApproval",params:{}});
  assert.ok("error" in sent[5]!);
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
  assert.equal(visibleReply("x < y"),"x < y");
});

test("Codex reports transport setup separately from waiting for assistant text", () => {
  const {phases, progress, notify} = conversation();
  assert.deepEqual(phases, ["starting", "connecting", "thinking"]);
  assert.deepEqual(progress, []);
  notify("item/reasoning/textDelta", {delta:"private reasoning"});
  assert.deepEqual(progress, []);
  notify("item/agentMessage/delta", {delta:"Ready"});
  assert.deepEqual(progress, ["Ready"]);
});

test("a late turn acknowledgement does not replace an already streaming reply with a waiting status", () => {
  const phases: string[] = [];
  const progress: string[] = [];
  const turn = new CodexTurn("/tmp/Agent Home", "plan", "question", () => {}, text => progress.push(text), phase => phases.push(phase));
  turn.receive(JSON.stringify({id:1,result:{}}));
  turn.receive(JSON.stringify({id:"config",result:{config:{}}}));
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
    assert.equal(visibleReply(body + marker.slice(0, i)), body);
  }
  assert.equal(visibleReply("<plan>{"), "");
});

test("a warm turn skips setup and only exposes lookup to its own active turn", () => {
  const sent: any[] = [];
  const queries: string[] = [];
  const turn = new CodexTurn("/tmp", "role", "next", request => sent.push(request), () => {}, undefined, {
    started: performance.now(), threadId: "native", effort: "low",
    context: {}, recoveryHistory: () => assert.fail("must not rebuild history"),
    call: (name, args) => { queries.push(name); return args; }
  });
  turn.start(3,"native");
  assert.deepEqual(sent.map(r => r.method), ["turn/start"]);
  assert.equal(sent[0].params.effort, "low");
  assert.equal(sent[0].params.input[0].text, "next");
  turn.receive(JSON.stringify({id:6,result:{turn:{id:"new"}}}));
  for (const [threadId,turnId,tool] of [["other","new","search_work_threads"],["native","old","search_work_threads"],
    ["native","new","shell"],["native","new","search_work_threads"]]) {
    turn.receive(JSON.stringify({id:"call",method:"item/tool/call",params:{threadId,turnId,tool,arguments:{query:"status"}}}));
  }
  assert.deepEqual(queries,["search_work_threads"]);
  assert.ok(sent.slice(1,4).every(r => r.error));
  assert.equal(sent.at(-1).result.contentItems[0].text,JSON.stringify({query:"status"}));
  turn.receive(JSON.stringify({method:"item/agentMessage/delta", params:{threadId:"native", turnId:"new", delta:"ok"}}));
  turn.receive(JSON.stringify({method:"turn/completed", params:{threadId:"native", turn:{id:"new",status:"completed"}}}));
  turn.receive(JSON.stringify({id:"late",method:"item/tool/call",params:{threadId:"native",turnId:"new",tool:"list_todos",arguments:{}}}));
  assert.ok(sent.at(-1).error);
  assert.equal(turn.timings().queries, 1);
});

test("switching chats resumes the requested ID and only missing history permits a fresh start", () => {
  for (const missing of [true,false]) {
    const sent: any[] = [];
    const turn = new CodexTurn("/tmp", "role", "next", request => sent.push(request), () => {}, undefined, {
      persistent: true, started: performance.now(), threadId: "native", effort: "medium",
      context: {}, recoveryHistory: () => "history", call: () => ""
    });
    turn.start(6,"other");
    assert.equal(sent.shift().method,"thread/unsubscribe");
    assert.equal(sent[0].method,"thread/resume");
    assert.equal(sent[0].params.threadId,"native");
    if (missing) {
      turn.receive(JSON.stringify({id:8,error:{message:"no rollout found for thread id native"}}));
      assert.equal(sent[1].method,"thread/start");
      assert.equal(sent[1].params.ephemeral, false);
    }
    turn.receive(JSON.stringify({id:8,result:{thread:{id:missing ? "replacement" : "native"}}}));
    assert.equal(sent.at(-1).params.input[0].text, "next");
    assert.equal(sent.at(-1).params.additionalContext.history?.value, missing ? "history" : undefined);
    assert.equal(sent.at(-1).params.effort,"medium");
    assert.throws(() => turn.receive(JSON.stringify({id:9,error:{message:"thread not found"}})));
    assert.equal(sent.filter(r => r.method === "turn/start").length,1);
  }
});

test("Personal Agent overrides inherited MCP entries without forwarding their configuration", () => {
  const {sent} = conversation();
  assert.deepEqual((sent[3] as any).params.config.mcp_servers, {remote:{enabled:false}});
  assert.doesNotMatch(JSON.stringify(sent),/private/);
});

test("retry metrics are scoped to the active turn and exclude server messages", () => {
  const {turn, notify, progress} = conversation();
  const retry = {willRetry:true,error:{message:"private",codexErrorInfo:{httpConnectionFailed:{httpStatusCode:503}}}};
  notify("error", {...retry,turnId:"other"});
  notify("error", retry);
  notify("error", {...retry,willRetry:false});
  assert.equal(turn.timings().retries,1);
  assert.equal(turn.timings().retryHttpStatus,503);
  assert.doesNotMatch(JSON.stringify(turn.timings()), /private/);
  assert.deepEqual(progress,[]);
});

test("native input metrics only include counters from the matching turn", () => {
  const {turn, notify} = conversation();
  const last = {inputTokens:9000,cachedInputTokens:6500,reasoningOutputTokens:300,detail:"private"};
  notify("thread/tokenUsage/updated", {turnId:"old", tokenUsage:{last}});
  assert.equal(turn.timings().inputTokens, undefined);
  notify("thread/tokenUsage/updated", {tokenUsage:{last}});
  assert.equal(turn.timings().inputTokens,9000);
  assert.equal(turn.timings().cachedInputTokens,6500);
  assert.equal(turn.timings().reasoningOutputTokens,300);
  assert.doesNotMatch(JSON.stringify(turn.timings()), /private/);
});

test("confirmation sends only the literal question until context changes", () => {
  const context = {language:{kind:"application" as const, value:"Simplified Chinese"}};
  const synced = JSON.stringify(context);
  for (const previous of [synced, "old preferences", undefined]) {
    const sent: any[] = [];
    const turn = new CodexTurn("/tmp", "role", "是的", request => sent.push(request), () => {}, undefined, {
      started: performance.now(), threadId:"native", effort:"medium", context,
      recoveryHistory: () => assert.fail("warm turn"), call: () => ({status:"awaiting_confirmation"})
    });
    turn.start(3, "native", previous);
    assert.deepEqual([...sent], [{id:6, method:"turn/start", params:{
      threadId:"native", effort:"medium", input:[{type:"text", text:"是的", text_elements:[]}],
      ...(previous === synced ? {} : {additionalContext:context})
    }}]);
    assert.equal(turn.timings().inputChars, 2);
    assert.equal(turn.timings().contextChars, previous === synced ? 0 : synced.length);
    turn.receive(JSON.stringify({id:6,result:{turn:{id:"active"}}}));
    turn.receive(JSON.stringify({id:"call",method:"item/tool/call",params:{
      threadId:"native",turnId:"active",tool:"request_preview_confirmation",arguments:{}
    }}));
    assert.equal(sent.at(-1).result.success,true);
    assert.equal(turn.timings().queries,0);
  }
});
