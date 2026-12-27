// Deleting one picture from a session (src/picture-delete.ts, app.ts): the file goes, Friday's copy of it too, and nothing else; the
// person is told where the same picture is still saved. On a real app with a home of its own.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { MAIN_LANE } from "../src/types.js";
import { createApp } from "../src/app.js";
import { localKV } from "../src/local/kv.js";
import { NO_MODELS } from "../src/local/no-models.js";
import { keepPictures } from "../src/runner/tool-pictures.js";
import { deletePicture, fileHash } from "../src/picture-delete.js";
import { proofOf, whatGoes } from "../src/client/picture-same.js";
import { placeOf } from "../src/picture-route.js";
import { shotsDir } from "../src/work-files.js";

async function rig(t: { after(f: () => unknown): void }) {
  const home = await mkdtemp(path.join(tmpdir(), "friday-pictures-"));
  let kv = await localKV(home);
  const start = () => createApp({ port: 0, redisUrl: "", prefix: "friday:", secret: "s", driverGraceMs: 15_000, llm: NO_MODELS, dataDir: path.join(home, "uploads"), local: { redis: kv.redis, sub: kv.sub, user: { id: "local", name: "Me" } } } as never);
  let app = await start();
  t.after(async () => (await app.close(), await kv.close(), await rm(home, { recursive: true, force: true })));
  const res = await fetch(`${app.url}/api/sessions`, { method: "POST", headers: { "Content-Type": "application/json", "x-friday-local": "1" }, body: JSON.stringify({ title: "Pictures" }) });
  const made = (await res.json()) as { sessionId: string; invites: { owner: string } };
  const repo = path.join(home, "repo");
  await mkdir(repo);
  await app.store.append(made.sessionId, { id: "engine:local", name: "Claude Code", kind: "agent" } as never, { type: "engine.attached", engine: { tool: "claude", hostId: "local", hostName: "Me", cwd: repo, mode: "full" } } as never, { lane: MAIN_LANE });
  return { get app() { return app; }, sid: made.sessionId, invite: made.invites.owner, repo, restart: async () => (await app.close(), await kv.close(), (kv = await localKV(home)), (app = await start())) };
}

const HOST = { "x-friday-local": "1" };
/** What the page asks as Delete is pressed: the bytes at that address now, whose file they are, and their hash. */
const proof = async (url: string) => {
  const res = await fetch(`${url}&stamp=1`, { headers: HOST });
  return { status: res.status, file: decodeURIComponent(res.headers.get("x-friday-file") ?? ""), hash: res.headers.get("x-friday-hash") ?? "", loose: res.headers.get("x-friday-loose") === "1", bytes: Buffer.from(await res.arrayBuffer()) };
};
const del = async (url: string, p?: { file: string; hash: string }) => {
  const q = p ?? (await proof(url));
  return fetch(`${url}&file=${encodeURIComponent(q.file)}&hash=${q.hash}`, { method: "DELETE", headers: HOST });
};

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const OTHER = Buffer.concat([Buffer.from(PNG, "base64"), Buffer.from("x")]);

test("a picture a step gave back: the file and Friday's copy go, the one it was read from is named, a guest is refused", async (t) => {
  const r = await rig(t);
  const out = await mkdtemp(path.join(tmpdir(), "friday-picture-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  const original = path.join(out, "grab.png");
  const other = path.join(out, "other.png");
  await writeFile(original, Buffer.from(PNG, "base64"));
  await writeFile(other, OTHER);
  const [kept, keptOther] = keepPictures([{ data: PNG, mimeType: "image/png" }, { data: OTHER.toString("base64"), mimeType: "image/png" }]);
  assert.ok(kept!.startsWith(shotsDir()));
  const by = { id: "engine:local", name: "Claude Code", kind: "agent" } as never;
  await r.app.store.append(r.sid, by, { type: "tool.call", callId: "c1", tool: "read_file", input: { path: original, also: other } } as never, { lane: MAIN_LANE });
  await r.app.store.append(r.sid, by, { type: "tool.result", callId: "c1", ok: true, output: "", pictures: [kept] } as never, { lane: MAIN_LANE });
  const at = (p: string) => `${r.app.url}/api/sessions/${r.sid}/work/file?invite=${encodeURIComponent(r.invite)}&abs=${encodeURIComponent(p)}`;
  const go = async (p: string, method = "DELETE") => (method === "GET" ? fetch(at(p), { headers: HOST }) : del(at(p)));

  assert.equal((await go(kept!, "GET")).status, 200);
  const res = await go(kept!);
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(((await res.json()) as { left: string[] }).left.map((p) => path.basename(p)), ["grab.png"], "still saved there, and only told");
  assert.ok(!existsSync(kept!) && existsSync(original) && existsSync(keptOther!) && existsSync(other));
  assert.equal((await go(kept!, "GET")).status, 410);

  // The one it was read from, then: Friday's copy of it goes with it.
  const [again] = keepPictures([{ data: PNG, mimeType: "image/png" }]);
  assert.equal((await go(original)).status, 200);
  assert.ok(!existsSync(original) && !existsSync(again!));
  // Nothing that isn't a picture, and nothing the session never showed.
  assert.notEqual((await go(path.join(out, "never.png"))).status, 200);
  const doc = path.join(r.repo, "notes.md");
  await writeFile(doc, "# Notes");
  assert.equal((await go(doc)).status, 400);
  assert.ok(existsSync(doc));
});

test("only the very file that was shown: a newer one of that name, one written over it, or no proof at all is refused", async (t) => {
  const r = await rig(t);
  const named = (rel: string) => `${r.app.url}/api/sessions/${r.sid}/work/file?invite=${encodeURIComponent(r.invite)}&path=${encodeURIComponent(rel)}`;
  const png = Buffer.from(PNG, "base64");
  const top = path.join(r.repo, "shot.png");
  const deep = path.join(r.repo, "docs", "shot.png");
  await mkdir(path.dirname(deep));
  await writeFile(top, png);
  await writeFile(deep, OTHER);
  const shown = await proof(named("shot.png"));
  assert.deepEqual([path.relative(await realpath(r.repo), shown.file), shown.loose, shown.bytes.equals(png)], ["shot.png", false, true]);
  // Moved away since: its name now finds the one in docs, which nobody asked to delete.
  await rm(top);
  assert.equal((await del(named("shot.png"), shown)).status, 409);
  assert.ok(existsSync(deep));
  // As the page before this did: only the address.
  assert.equal((await fetch(named("shot.png"), { method: "DELETE", headers: HOST })).status, 409);
  // Written over since.
  await writeFile(top, OTHER);
  const no = await del(named("shot.png"), shown);
  assert.equal(no.status, 409);
  assert.match(((await no.json()) as { error: string }).error, /changed or moved.*nothing was deleted/);
  assert.ok(existsSync(top) && existsSync(deep));
  // A file outside what the session shows, however well its hash is known.
  const out = await mkdtemp(path.join(tmpdir(), "friday-picture-"));
  t.after(() => rm(out, { recursive: true, force: true }));
  await writeFile(path.join(out, "mine.png"), png);
  assert.equal((await del(named("shot.png"), { file: path.join(await realpath(out), "mine.png"), hash: shown.hash })).status, 409);
  assert.ok(existsSync(path.join(out, "mine.png")));
  // One found only by its name further in says so; the one shown goes even when a newer one of its name has come since.
  await rm(top);
  const loose = await proof(named("shot.png"));
  assert.deepEqual([path.basename(path.dirname(loose.file)), loose.loose], ["docs", true]);
  await writeFile(top, png);
  assert.equal((await del(named("shot.png"), loose)).status, 200);
  assert.ok(existsSync(top) && !existsSync(deep));
});

test("the same picture or video saved elsewhere is named, whatever its path has in it", async (t) => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "friday-picture-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await mkdir(path.join(dir, "Multi Proj"));
  const put = async (name: string, data: Buffer = Buffer.from(PNG, "base64")) => (await writeFile(path.join(dir, name), data), path.join(dir, name));
  const copies = [await put("Multi Proj/x copy.png"), await put("Multi Proj/b (1).png"), await put("Multi Proj/c'd.PNG"), await put("Multi Proj/said in words.png"), await put("rel.png"), await put("Multi Proj/linked one.png")];
  await put("Multi Proj/not it.png", OTHER);
  const bodies = [
    { type: "tool.call", input: { path: copies[0], deep: [{ to: copies[1] }] } },
    { type: "tool.call", input: { command: `cp a.png ${copies[2]!.replace(/[ ']/g, "\\$&")} && cp a.png rel.png` } },
    { type: "message", text: `I saved it from /tmp/x to ${copies[3]}, and ${path.join(dir, "Multi Proj/not it.png")} is another.\n![](${encodeURI(copies[5]!)})` },
  ].map((b) => JSON.stringify(b));
  const shot = await put("shot.png");
  const r = await deletePicture(shot, await fileHash(shot), bodies, [dir]);
  assert.deepEqual([...r!.left].sort(), [...copies].sort());
  const clip = await put("clip.mp4", OTHER);
  const twin = await put("Multi Proj/clip copy.mov", OTHER);
  assert.deepEqual((await deletePicture(clip, await fileHash(clip), [JSON.stringify({ text: `Clip: ${twin}` })], []))!.left, [twin]);
  // Not the bytes that were shown: nothing goes.
  assert.equal(await deletePicture(twin, "0".repeat(64), [], []), null);
  assert.ok(existsSync(twin));
  // A long log is gone through quickly.
  const big = [JSON.stringify({ text: "/a ".repeat(100_000) + ".png" }), JSON.stringify({ text: "/x.png".repeat(20_000) })];
  const t0 = Date.now();
  await deletePicture(twin, await fileHash(twin), big, [dir]);
  assert.ok(Date.now() - t0 < 3_000, `${Date.now() - t0} ms`);
});

test("the page deletes only what every copy of it on screen shows", async () => {
  const bytes = (b: Buffer) => async () => new Response(new Uint8Array(b), { headers: { "x-friday-file": encodeURIComponent("/r/ü a.png"), "x-friday-hash": "h", ...(b === OTHER ? { "x-friday-loose": "1" } : {}) } });
  const png = Buffer.from(PNG, "base64");
  const on = (...shown: string[]) => ({ shown: () => shown, pixels: async (x: unknown) => (typeof x === "string" ? x : Buffer.from(await (x as Blob).arrayBuffer()).equals(png) ? "A" : "B") });
  assert.deepEqual(await proofOf("/x?a", false, { get: bytes(png), ...on("A", "A") }), { file: "/r/ü a.png", hash: "h" });
  for (const shown of [["B"], ["A", "B"], []]) await assert.rejects(proofOf("/x?a", false, { get: bytes(png), ...on(...shown) }), /changed or moved/);
  // A video isn't compared: only one named exactly.
  assert.equal((await proofOf("/x?a", true, { get: bytes(png), ...on() })).file, "/r/ü a.png");
  await assert.rejects(proofOf("/x?a", true, { get: bytes(OTHER), ...on() }), /which file/);
  await assert.rejects(proofOf("/x?a", false, { get: async () => new Response(JSON.stringify({ error: "x" }), { status: 404 }), ...on("A") }), /isn't there any more/);
});

test("one attached to a message: gone from the session, and the copy handed to the tool with it", async (t) => {
  const r = await rig(t);
  const base = `${r.app.url}/api/sessions/${r.sid}/files`;
  const q = `?invite=${encodeURIComponent(r.invite)}`;
  const up = await fetch(base + q, { method: "POST", headers: { "x-friday-local": "1", "Content-Type": "image/png", "x-file-name": "shot.png" }, body: Buffer.from(PNG, "base64") });
  const { file } = (await up.json()) as { file: { id: string } };
  const handed = path.join(tmpdir(), `friday-${r.sid}`);
  await mkdir(handed, { recursive: true });
  t.after(() => rm(handed, { recursive: true, force: true }));
  await writeFile(path.join(handed, `${file.id}-shot.png`), "x");
  await writeFile(path.join(handed, "another-shot.png"), "x");
  assert.equal((await fetch(`${base}/${file.id}${q}`, { method: "DELETE", headers: { "x-friday-local": "1" } })).status, 200);
  assert.equal((await fetch(`${base}/${file.id}${q}`, { headers: { "x-friday-local": "1" } })).status, 410, "deleted, and it says so");
  assert.equal((await fetch(`${base}/neverwashere${q}`, { headers: { "x-friday-local": "1" } })).status, 404);
  assert.deepEqual(await readdir(handed), ["another-shot.png"]);
});

test("a picture the person deleted says so by every address it had, after Friday starts again too; one made again shows, and one never there is only missing", async (t) => {
  const r = await rig(t);
  const at = (q: string) => `${r.app.url}/api/sessions/${r.sid}/work/file?invite=${encodeURIComponent(r.invite)}&${q}`;
  const status = async (q: string) => (await fetch(at(q), { headers: HOST })).status;
  const deep = path.join(r.repo, "docs", "shot.png");
  await mkdir(path.dirname(deep));
  await writeFile(deep, Buffer.from(PNG, "base64"));
  const [copy] = keepPictures([{ data: PNG, mimeType: "image/png" }]);
  const ways = ["path=docs%2Fshot.png", "path=.%2Fdocs%2Fshot.png", "path=shot.png", `abs=${encodeURIComponent(deep)}`, `abs=${encodeURIComponent(copy!)}`, "root=0&path=docs%2Fshot.png"];
  for (const w of ways) assert.equal(await status(w), 200, w);
  assert.equal((await del(at("path=shot.png"))).status, 200);
  for (const w of ways) assert.equal(await status(w), 410, w);
  // Its folder gone too, and Friday started again.
  await rm(path.dirname(deep), { recursive: true });
  await r.restart();
  for (const w of ways) assert.equal(await status(w), 410, `${w} after a restart`);
  for (const w of ["path=other.png", "path=hot.png", "path=other%2Fshot.png", `abs=${encodeURIComponent(path.join(r.repo, "never.png"))}`]) assert.equal(await status(w), 404, w);
  // Made again: shown, and once that one goes some other way it is only missing.
  await mkdir(path.dirname(deep));
  await writeFile(deep, OTHER);
  assert.equal(await status(ways[0]!), 200);
  await rm(deep);
  assert.equal(await status(ways[0]!), 404);
});

test("the question says which picture in plain words, never a path or a name a program made up", async (t) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "friday-place-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(shotsDir(), { recursive: true });
  const kept = path.join(await realpath(shotsDir()), "tool-63b6f08b72f57e5a02e5.png");
  assert.deepEqual(await placeOf(path.join(root, "docs", "img", "shot.png"), [root]), { folder: "docs/img", copy: false });
  assert.deepEqual(await placeOf(path.join(root, "shot.png"), [root]), { folder: "", copy: false });
  assert.deepEqual(await placeOf(path.join(path.parse(root).root, "Users", "ada", "My Pictures", "a.png"), [root]), { folder: "My Pictures", copy: false });
  assert.deepEqual(await placeOf(path.join(root, "a.png"), []), { folder: /^\p{L}[\p{L} '&_.-]*$/u.test(path.basename(root)) ? path.basename(root) : "", copy: false });
  assert.deepEqual(await placeOf(kept, [root]), { folder: "", copy: true });
  const says = (file: string, name: string, more = {}) => whatGoes({ file, hash: "h", ...more }, name, "picture");
  assert.equal(says("/r/w-7d3b/docs/shot.png", "shot.png", { folder: "docs" }), "Deletes shot.png from docs.");
  assert.equal(says("C:\\r\\shot.png", "C:\\r\\shot.png"), "Deletes shot.png.");
  assert.equal(says(kept, "Read shot.png", { copy: true }), "Deletes Friday's copy of shot.png.");
  assert.equal(says(kept, "preview_screenshot", { copy: true }), "Deletes this picture.");
  assert.equal(says("/r/0b9c1f63-7a52-4a0e-9f0e-2f6f0c1d2e3f.png", "x"), "Deletes this picture.");
  assert.equal(whatGoes(null, "shot.png", "picture"), "Deletes it from this session.");
});
