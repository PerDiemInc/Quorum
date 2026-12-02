import test from "node:test";
import assert from "node:assert/strict";
import {
  companyMemory,
  decisionFromMemo,
  handoffContext,
  logDecision,
  makePrompt,
  MAX_DECISION_CHARS,
  normalizeAgent,
  turnContext,
} from "../src/engine.ts";
import type { Company, Meeting } from "../src/engine.ts";
import { handoffPrompt } from "../src/handoff.ts";
import { fakeModel, startServer } from "./helpers/server.ts";

const cfo = normalizeAgent({ id: "cfo", name: "CFO", provider: "ollama", model: "fake" });
const call = (id: string, kind?: "exec"): Meeting => ({
  id,
  goal: "Raise prices 15%?",
  participants: [cfo],
  status: "paused",
  transcript: [{ speaker: "Host", text: "Go with B." }],
  ...(kind ? { kind } : {}),
});
const memo = [
  "# Decision memo",
  "## Decision needed",
  "Whether to raise prices.",
  "## Recommendation",
  "**Decided by the Host: Option B.**",
  "## Where each executive stands",
  "- CFO: cap the build.",
  "## Action items",
  "- CTO: billing check, Dec 4.",
  "## Open questions for the CEO",
  "- Who owns rollback?",
].join("\n");

test("a memo is logged as its decision, outcome and actions only", () => {
  assert.equal(
    decisionFromMemo(memo),
    "Decision needed:\nWhether to raise prices.\n\nRecommendation:\n**Decided by the Host: Option B.**\n\nAction items:\n- CTO: billing check, Dec 4.",
  );
  // Without those headings the memo itself is kept, within a limit.
  assert.equal(decisionFromMemo("Just do B."), "Just do B.");
  const long = decisionFromMemo("## Recommendation\n" + "word ".repeat(1000));
  assert.equal(long.length, MAX_DECISION_CHARS);
  assert.ok(long.endsWith("…"));
});

test("logging a call again replaces its decision, and memory leaves out the call itself", () => {
  const company: Company = { profile: "  Seed stage. $2.1M cash.  ", decisions: [] };
  const entry = (id: string, meetingId: string, text: string) =>
    ({ id, meetingId, goal: "Goal " + meetingId, text, at: "2026-12-0" + id + "T10:00:00.000Z" });
  logDecision(company, entry("1", "a", "First"));
  logDecision(company, entry("2", "b", "Second"));
  logDecision(company, entry("3", "a", "First, revised"));
  assert.deepEqual(company.decisions.map((d) => d.text), ["Second", "First, revised"]);
  assert.deepEqual(companyMemory(company), {
    company: "Seed stage. $2.1M cash.",
    decisions: [
      { at: "2026-12-03", goal: "Goal a", decision: "First, revised" },
      { at: "2026-12-02", goal: "Goal b", decision: "Second" },
    ],
  });
  assert.deepEqual(companyMemory(company, "a").decisions?.map((d) => d.decision), ["Second"]);
  // Only the newest decisions that fit are shown.
  const many: Company = { profile: "", decisions: [] };
  for (let i = 0; i < 10; i++) logDecision(many, entry(String(i), "m" + i, "x".repeat(1000)));
  assert.equal(companyMemory(many).decisions?.length, 3);
  assert.equal(companyMemory(many).decisions?.[0].goal, "Goal m9");
  assert.deepEqual(companyMemory(undefined), {});
  assert.deepEqual(companyMemory({ profile: 7, decisions: "no" }), { company: "7" });
});

test("only an executive call is given the company and earlier decisions", () => {
  const memory = companyMemory({ profile: "Seed stage.", decisions: [{ id: "1", goal: "Old", text: "Kept prices.", at: "2026-11-01" }] });
  const exec = { ...turnContext(call("m", "exec")), ...memory };
  const prompt = makePrompt(cfo, exec);
  const data = JSON.parse(prompt.user) as { company?: string; decisions?: unknown[] };
  assert.equal(data.company, "Seed stage.");
  assert.equal(data.decisions?.length, 1);
  assert.match(prompt.system, /"company" field is the CEO's own description[\s\S]*conflicts with an earlier decision/);
  // A product meeting is not, even when the fields are there.
  const product = makePrompt(cfo, { ...turnContext(call("m")), ...memory });
  assert.equal("company" in JSON.parse(product.user), false);
  assert.doesNotMatch(product.system, /"company" field/);
  // An executive call with no memory says nothing about it.
  assert.doesNotMatch(makePrompt(cfo, turnContext(call("m", "exec"))).system, /"company" field/);
  const writer = JSON.parse(handoffPrompt({ ...handoffContext(call("m", "exec")), ...memory }).user) as { company?: string };
  assert.equal(writer.company, "Seed stage.");
});

test("the server gives an executive turn the stored company, never the browser's", async (t) => {
  const model = await fakeModel(t, () => "Noted.");
  const server = await startServer(t, { OLLAMA_URL: model.url });
  const company: Company = {
    profile: "Seed stage, $2.1M cash.",
    decisions: [
      { id: "1", meetingId: "old", goal: "Pricing", text: "Option B.", at: "2026-12-01T10:00:00.000Z" },
      { id: "2", meetingId: "m", goal: "This call", text: "Own decision.", at: "2026-12-02T10:00:00.000Z" },
    ],
  };
  const saved = await server.send("/api/state", { agents: [cfo], meetings: [], company, _revision: 0 }, { method: "PUT" });
  assert.equal(saved.status, 200);
  const sentTo = async (meeting: Meeting, extra = {}) => {
    const response = await server.send("/api/turn", { agent: cfo, meeting: { ...turnContext(meeting), ...extra } });
    assert.equal(response.status, 200);
    const sent = JSON.parse(model.requests.at(-1)!) as { messages: Array<{ content: string }> };
    return JSON.parse(sent.messages[1].content) as { company?: string; decisions?: Array<{ decision: string }> };
  };
  const exec = await sentTo(call("m", "exec"), { company: "Forged", decisions: [{ at: "x", goal: "x", decision: "Forged" }] });
  assert.equal(exec.company, "Seed stage, $2.1M cash.");
  assert.deepEqual(exec.decisions?.map((d) => d.decision), ["Option B."]);
  const product = await sentTo(call("m"), { company: "Forged" });
  assert.equal(product.company, undefined);
});
