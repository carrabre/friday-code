// What leads a crew mate's turn (Arun, 2026-12-26, on par with Grok's bots): its job on its first (mate-first.ts), a word to offer a
// routine for what the person keeps asking for, and the facts every mate knows (crew-facts.ts).
import assert from "node:assert/strict";
import test from "node:test";
import { crewFacts, crewFactsNote, factNamed, MAX_CREW_FACTS } from "../src/crew-facts.js";
import { againNote, askedAgain, askWords, firstNote, sameAsk } from "../src/mate-first.js";

const DAY = 86_400_000;
const NOW = new Date("2026-12-26T12:00:00").getTime();

test("a new mate's first turn: the sentence is its job, looked into, with offers and nothing sent", () => {
  const n = firstNote("Take the busywork\n off my hands");
  assert.match(n, /your job: "Take the busywork off my hands"/);
  assert.match(n, /Never answer that there is no task/);
  assert.match(n, /send nothing, change nothing/);
  assert.match(n, /up to three offers/);
});

test("asks are the same whatever small words, endings or slips they carry; talk is no ask", () => {
  assert.ok(sameAsk(askWords("friday downloads"), askWords("how many downlaods for Friday today?")));
  assert.ok(!sameAsk(askWords("friday downloads"), askWords("draft the launch post")));
  assert.deepEqual(askWords("ok go"), []);
  assert.deepEqual(askWords(Array(20).fill("downloads").join(" and ")), [], "a piece of work told in full");
});

test("asked again: three times on two days within two weeks, and not once a routine or an offer covers it", () => {
  const at = (days: number) => ({ text: "downloads?", ts: NOW - days * DAY });
  assert.deepEqual(askedAgain("downloads", [at(1), at(3)], [], NOW), { times: 3, days: 3 });
  assert.equal(askedAgain("downloads", [at(1)], [], NOW), null);
  assert.equal(askedAgain("downloads", [at(0), at(0), at(0)], [], NOW), null, "one sitting is one question");
  assert.equal(askedAgain("downloads", [at(20), at(30)], [], NOW), null, "too long ago");
  assert.equal(askedAgain("downloads", [at(1), at(3)], ["Daily downloads: count them"], NOW), null);
  assert.equal(askedAgain("yes please", [{ text: "yes please", ts: NOW - DAY }, { text: "yes please", ts: NOW - 2 * DAY }], [], NOW), null);
  assert.match(againNote({ times: 3, days: 2 }), /3 times on 2 days.*propose_routine/s);
});

test("the crew's facts: kept once, replaced, undone, forgotten, held to a number, safe when two save at once", async () => {
  const kv = new Map<string, string>();
  const redis = { get: async (k: string) => kv.get(k) ?? null, set: async (k: string, v: string) => (kv.set(k, v), "OK") } as unknown as Parameters<typeof crewFacts>[0]["redis"];
  const f = crewFacts({ redis, prefix: "t:", now: () => NOW });
  assert.equal(crewFactsNote(await f.list()), "");
  const [a, b] = await Promise.all([f.add("Works from Toronto", "Ivy"), f.add("Prefers short answers", "Juno")]);
  assert.ok(a.ok && b.ok);
  assert.equal((await f.list()).length, 2);
  assert.equal((await f.add("works from toronto", "Juno")).ok, false, "known already");
  const c = await f.add("Works from Lisbon", "Juno", "toronto");
  assert.ok(c.ok);
  assert.deepEqual((await f.list()).map((x) => x.text), ["Works from Lisbon", "Prefers short answers"]);
  assert.match(crewFactsNote(await f.list()), /- Works from Lisbon\n- Prefers short answers/);
  await f.undo(c.fact.id);
  assert.deepEqual((await f.list()).map((x) => x.text), ["Works from Toronto", "Prefers short answers"]);
  assert.equal(await f.undo(c.fact.id), null, "undone once");
  // Replaced twice: each Undo steps back one, by its own line.
  const two = await f.add("Works from Oslo", "Juno", "toronto");
  const three = await f.add("Works from Rome", "Kit", "oslo");
  assert.ok(two.ok && three.ok);
  await f.undo(three.fact.id);
  assert.deepEqual((await f.list())[0], two.fact);
  await f.undo(two.fact.id);
  assert.equal((await f.list())[0]!.text, "Works from Toronto");
  assert.equal(factNamed(await f.list(), "or"), "many");
  await f.remove(b.fact.id);
  assert.equal((await f.list()).length, 1);
  for (let i = 1; i < MAX_CREW_FACTS; i++) await f.add(`Fact ${i}`, "Ivy");
  assert.equal((await f.add("One too many", "Ivy")).ok, false);
  assert.equal((await f.add("In its place", "Ivy", "toronto")).ok, true);
  kv.set("t:crew:facts", "not json");
  assert.deepEqual(await f.list(), []);
});

test("in the app: a hire's first turn is told its job, and what is asked for day after day is told to offer a routine", async (t) => {
  process.env.FRIDAY_TEAMMATES_DRY = "1";
  process.env.FRIDAY_EDITION = "local";
  const { createApp } = await import("../src/app.js");
  const { localKV } = await import("../src/local/kv.js");
  const { NO_MODELS } = await import("../src/local/no-models.js");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const home = await mkdtemp(path.join(tmpdir(), "friday-first-"));
  const kv = await localKV(home);
  const app = await createApp({ port: 0, redisUrl: "", prefix: "friday:", secret: "s", driverGraceMs: 15_000, llm: NO_MODELS, dataDir: path.join(home, "uploads"), local: { redis: kv.redis, sub: kv.sub, user: { id: "local", name: "Me" } }, teammatesHome: home });
  const real = Date.now;
  t.after(async () => ((Date.now = real), await app.close(), await kv.close(), await rm(home, { recursive: true, force: true })));
  const make = async (body: object) => (await (await fetch(`${app.url}/api/teammates`, { method: "POST", headers: { "Content-Type": "application/json", "x-friday-local": "1" }, body: JSON.stringify(body) })).json()) as { sid: string; teammates: { name: string; lane: string }[] };
  await make({ name: "Ivy", tool: "claude", folder: path.join(home, "Ivy"), first: "Take the busywork off my hands" });
  const team = await make({ name: "Kit", tool: "claude", folder: path.join(home, "Kit") });
  const lane = (n: string) => team.teammates.find((m) => m.name === n)!.lane;
  const led = async (n: string) => Object.fromEntries(((await app.hub.teammate!(team.sid, lane(n)))?.preamble ?? []).map((p) => [p.key, p.text]));
  assert.match((await led("Ivy")).first!, /your job: "Take the busywork off my hands"/);
  assert.equal((await led("Kit")).first, "", "made without a sentence, it has no job to look into");
  const me = { kind: "human", id: "local", name: "Me" } as const;
  const say = (n: string, text: string) => app.store.append(team.sid, me, { type: "instruction", text, interrupt: false }, { lane: lane(n) });
  Date.now = () => real() - 3 * DAY;
  await say("Ivy", "downloads?");
  Date.now = () => real() - 1 * DAY;
  await say("Kit", "how many downloads");
  Date.now = real;
  await say("Kit", "friday downloads");
  assert.match((await led("Kit")).again!, /3 times on 3 days/, "whichever mate was asked");
  // The crew's facts are its person's: read in a place of theirs, and not where someone else is too.
  await crewFacts({ redis: kv.redis as never, prefix: "friday:" }).add("Works from Toronto", "Ivy");
  assert.match((await led("Kit")).crew!, /Toronto/);
  const state = app.store.state.bind(app.store);
  app.store.state = (async (sid: string) => ({ ...(await state(sid)), members: { local: { role: "owner", name: "Me" }, sam: { role: "editor", name: "Sam" } } })) as never;
  assert.equal((await led("Kit")).crew, "");
  assert.equal((await app.mesh.call(team.sid, lane("Kit"), "propose_memory", { text: "Likes tea", everyone: true })).isError, true);
  assert.doesNotMatch((await app.mesh.call(team.sid, lane("Kit"), "list_memory", {})).output, /Toronto/);
  assert.equal((await app.mesh.call(team.sid, lane("Kit"), "forget", { what: "toronto" })).isError, true);
  app.store.state = state;
  await say("Kit", "draft the launch post");
  assert.equal((await led("Kit")).again, "");
});
