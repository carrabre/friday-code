// A picture in the chat (ChatPictures.tsx PictureFrame) that loads before its effects run (one the page already had: the same
// screenshot in a step and under the reply, a turn drawn again) still shows: it was left an empty frame that never filled
// (2026-12-16: preview_screenshot tiles drawn blank under the preview card).
import assert from "node:assert/strict";
import { test } from "node:test";
import { container, propsOf, type FakeElement } from "./fake-dom.js";

// After the fake page: react-dom decides whether it has a page when it loads.
const { act, createElement: h, Fragment, useLayoutEffect } = await import("react");
const { createRoot } = await import("react-dom/client");
const { PictureFrame } = await import("../src/client/ChatPictures.js");

const find = (n: FakeElement, pick: (e: FakeElement) => boolean): FakeElement | null => {
  if (n.nodeType === 1 && pick(n)) return n;
  for (const c of n.childNodes as FakeElement[]) {
    const f = c.nodeType === 1 ? find(c, pick) : null;
    if (f) return f;
  }
  return null;
};
const frameOf = (el: FakeElement) => find(el, (e) => !!e.className?.split(" ").includes("cpic"))!;
const imgOf = (el: FakeElement) => find(el, (e) => e.nodeName.toLowerCase() === "img")!;
const loaded = (img: FakeElement) => (propsOf(img).onLoad as (e: unknown) => void)({ currentTarget: { naturalWidth: 800, naturalHeight: 500 } });

test("a picture that loads before the frame's effects run is shown, not left waiting", async () => {
  const el = container();
  const root = createRoot(el as never);
  // Its load, as a cached picture's comes: during the commit, before any passive effect has run.
  function LoadsAtOnce() {
    useLayoutEffect(() => loaded(imgOf(el)), []);
    return null;
  }
  await act(async () => root.render(h(Fragment, null, h(PictureFrame, { src: "/api/sessions/s/work/file?abs=%2Fa.png", name: "Screenshot", retry: true }), h(LoadsAtOnce))));
  const cls = frameOf(el).className;
  assert.ok(!cls.split(" ").includes("wait"), `ready, not waiting: ${cls}`);
  assert.ok(find(el, (e) => !!e.className?.split(" ").includes("pic-tools")), "its Copy and Save are there, as for any picture shown");
  await act(async () => root.unmount());
});

test("drawn again with the same picture it stays shown; another picture is waited for afresh", async () => {
  const el = container();
  const root = createRoot(el as never);
  const draw = (src: string) => act(async () => root.render(h(PictureFrame, { src, name: "Screenshot", retry: true })));
  await draw("/a.png");
  assert.ok(frameOf(el).className.split(" ").includes("wait"), "waits for its picture");
  await act(async () => loaded(imgOf(el)));
  assert.ok(!frameOf(el).className.split(" ").includes("wait"));
  await draw("/a.png");
  assert.ok(!frameOf(el).className.split(" ").includes("wait"), "the turn drawn again keeps it");
  await draw("/b.png");
  assert.ok(frameOf(el).className.split(" ").includes("wait"), "a new picture waits for its own load");
  await act(async () => root.unmount());
});

test("a picture that can't load says so, never an empty frame", async () => {
  const el = container();
  const root = createRoot(el as never);
  await act(async () => root.render(h(PictureFrame, { src: "/gone.png", name: "Screenshot" })));
  await act(async () => (propsOf(imgOf(el)).onError as () => void)());
  const gone = frameOf(el);
  assert.ok(gone.className.split(" ").includes("pic-gone"), gone.className);
  assert.match(String(gone.getAttribute?.("aria-label") ?? ""), /not on this computer/);
  await act(async () => root.unmount());
});

test("deleted on this page, it says so wherever it is shown; only one the session serves can be", async () => {
  const el = container();
  const root = createRoot(el as never);
  const src = "/api/sessions/s/work/file?abs=%2Fa.png";
  await act(async () => root.render(h(PictureFrame, { src, name: "Screenshot", path: "/a.png", retry: true })));
  await act(async () => void dispatchEvent(new CustomEvent("friday:picture-gone", { detail: { src, said: "Deleted." } })));
  assert.match(frameOf(el).className, /pic-gone/);
  assert.match(String(frameOf(el).getAttribute?.("aria-label")), /deleted/);
  await act(async () => root.unmount());
  const { useDeletePicture } = await import("../src/client/picture-gone.js");
  const seen: unknown[] = [];
  const Ask = (p: { src: string }) => (seen.push(useDeletePicture({ src: p.src, name: "x" }, () => {}).item), null);
  const two = createRoot(container() as never);
  await act(async () => two.render(h(Fragment, null, h(Ask, { src }), h(Ask, { src: "https://example.com/a.png" }))));
  assert.equal((seen[0] as { label: string }).label, "Delete picture…");
  assert.equal(seen[1], null);
  await act(async () => two.unmount());
});

test("one deleted before the page was opened says that in the chat and the side panel, with no Try again; one only missing still offers it", async (t) => {
  const was = globalThis.fetch;
  t.after(() => void (globalThis.fetch = was));
  let status = 410;
  globalThis.fetch = (async () => new Response("{}", { status })) as never;
  const { default: PictureView } = await import("../src/client/PictureView.js");
  const el = container();
  const root = createRoot(el as never);
  const src = "/api/sessions/s/work/file?invite=i&path=docs%2Fshot.png";
  const again = () => find(el, (e) => e.nodeName.toLowerCase() === "button" && /Try again/.test(e.textContent ?? ""));
  await act(async () => root.render(h(PictureFrame, { src, name: "/private/tmp/x-1/docs/shot.png", retry: true })));
  await act(async () => (propsOf(imgOf(el)).onError as () => void)());
  assert.equal(frameOf(el).getAttribute?.("aria-label"), "shot.png: deleted");
  assert.match(frameOf(el).textContent ?? "", /^shot\.pngDeleted\.$/);
  assert.equal(again(), null);
  await act(async () => root.render(h(PictureView, { src: `${src}&v=2`, path: "docs/shot.png" })));
  await act(async () => (propsOf(imgOf(el)).onError as () => void)());
  assert.match(frameOf(el).textContent ?? "", /Deleted\./);
  assert.equal(again(), null);
  // A video there too, and the viewer.
  const { default: LightboxView } = await import("../src/client/LightboxView.js");
  const page = document.body as unknown as FakeElement;
  Object.assign(globalThis, { innerWidth: 1200, innerHeight: 800 });
  const video = (e: FakeElement) => e.nodeName.toLowerCase() === "video";
  await act(async () => root.render(h(PictureView, { src: src.replace("shot.png", "clip.mp4"), path: "docs/clip.mp4" })));
  await act(async () => (propsOf(find(el, video)!).onError as () => void)());
  assert.match(el.textContent ?? "", /clip\.mp4: Deleted\./);
  assert.equal(again(), null);
  await act(async () => root.render(h(LightboxView, { src: `${src}&v=4`, alt: "docs/shot.png", onClose() {} })));
  await act(async () => (propsOf(imgOf(page)).onError as () => void)());
  assert.match(page.textContent ?? "", /shot\.png: Deleted\./);
  assert.doesNotMatch(page.textContent ?? "", /Try again|isn't on this computer/);
  status = 404;
  await act(async () => root.render(h(PictureFrame, { key: "missing", src: `${src}&v=3`, name: "shot.png" })));
  await act(async () => (propsOf(imgOf(el)).onError as () => void)());
  assert.match(frameOf(el).textContent ?? "", /Not on this computer/);
  await act(async () => root.unmount());
});
