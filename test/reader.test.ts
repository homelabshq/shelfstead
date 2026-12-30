import "./setup.js";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { gzipSync } from "node:zlib";
import { createReader, isValid, readRoutes } from "../src/reader.js";
import { getKiwixUrl } from "../src/services/kiwix-url.js";
import { getAllSettings, saveSettings } from "../src/services/settings.js";

const requests: IncomingMessage[] = [];
const kiwix = createServer((req, res) => {
  requests.push(req);
  if (req.url === "/video") {
    res.writeHead(206, { "Content-Range": "bytes 0-3/9", "Content-Length": 4 });
    return res.end("part");
  }
  if (req.url === "/moved") return res.writeHead(302, { Location: "/viewer" }).end();
  res.writeHead(200, { "Content-Encoding": "gzip", "Content-Type": "text/html" });
  res.end(gzipSync(`page ${req.url}`));
});

let reader: ReturnType<typeof createReader>;
before(async () => {
  process.env.APP_PORT = "8897";
  process.env.KIWIX_PORT = "8900";
  await new Promise<void>((done) => kiwix.listen(0, "127.0.0.1", done));
  reader = createReader(`http://127.0.0.1:${(kiwix.address() as AddressInfo).port}/`);
});
after(() => kiwix.close());

const open = (path: string, headers: Record<string, string> = {}, method = "GET") =>
  reader.request(`http://home.local:8900${path}`, {
    method,
    headers: { host: "home.local:8900", accept: "text/html", ...headers },
  });

/** Go through the app, as a visitor who is logged in there */
async function enter(path: string) {
  const app = await readRoutes.request(`http://home.local:8897${path}`, {
    headers: { host: "home.local:8897" },
  });
  const location = new URL(app.headers.get("location")!);
  assert.equal(location.host, "home.local:8900");
  const entered = await open(location.pathname + location.search);
  return {
    location: entered.headers.get("location"),
    cookie: entered.headers.get("set-cookie")!,
  };
}

test("sends visitors through the app, and back to the same page", async () => {
  const first = await open("/viewer?a=1");
  assert.equal(first.status, 302);
  assert.equal(first.headers.get("location"), "http://home.local:8897/read/viewer?a=1");

  const { location, cookie } = await enter("/read/viewer?a=1");
  assert.equal(location, "http://home.local:8900/viewer?a=1");
  assert.match(cookie, /HttpOnly/);
  assert.equal(requests.length, 0, "nothing reached kiwix-serve so far");

  const page = await open("/viewer?a=1", { cookie, authorization: "Basic x" });
  assert.equal(await page.text(), "page /viewer?a=1");
  assert.equal(page.headers.get("content-encoding"), null);
  assert.equal(requests[0].headers.cookie, undefined);
  assert.equal(requests[0].headers.authorization, undefined);
});

test("passes on parts of videos and redirects", async () => {
  const { cookie } = await enter("/read");
  const video = await open("/video", { cookie, range: "bytes=0-3" });
  assert.equal(video.status, 206);
  assert.equal(video.headers.get("content-range"), "bytes 0-3/9");
  assert.equal(requests.at(-1)!.headers.range, "bytes=0-3");
  assert.equal((await open("/moved", { cookie })).headers.get("location"), "/viewer");
});

test("lets nobody in without a valid cookie", async () => {
  const count = requests.length;
  const later = Math.floor(Date.now() / 1000) + 999;
  const { cookie } = await enter("/read");
  const value = cookie.match(/=([^;]+)/)![1];
  for (const bad of ["", "x", `${later}.${"0".repeat(64)}`, value.replace(/^\d/, "9")]) {
    const headers = { cookie: `shelfstead_reader=${bad}` };
    assert.equal((await open("/viewer", headers)).status, 302);
    assert.equal((await open("/viewer", { ...headers, accept: "*/*" })).status, 401);
    assert.equal((await open("/viewer", headers, "POST")).status, 401);
  }
  // One can't be used as the other
  assert.equal(isValid("cookie", value), true);
  assert.equal(isValid("pass", value), false);
  const wrongPass = await open(`/viewer?pass=${value}`);
  assert.match(wrongPass.headers.get("location")!, /^http:\/\/home\.local:8897\/read\/viewer$/);
  assert.equal(requests.length, count);
});

test("a pass is only valid for a moment", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const app = await readRoutes.request("http://home.local/read/");
  const pass = new URL(app.headers.get("location")!).searchParams.get("pass")!;
  assert.equal(isValid("pass", pass), true);
  t.mock.timers.tick(61_000);
  assert.equal(isValid("pass", pass), false);
});

test("never leads to another server", async () => {
  assert.match((await enter("/read//evil.example/x")).location!, /^http:\/\/home\.local:8900\//);
  const away = await open("//evil.example/x");
  assert.match(away.headers.get("location")!, /^http:\/\/home\.local:8897\/read\//);
});

test("links go through the app only if it guards the reader", () => {
  const save = (kiwixServeUrl: string) =>
    saveSettings({ ...getAllSettings(), kiwixServeUrl });
  assert.equal(getKiwixUrl("home.local:8897"), "http://home.local:8900");
  process.env.KIWIX_INTERNAL_URL = "http://kiwix:8080";
  assert.equal(getKiwixUrl("home.local:8897"), "/read");
  save("https://kiwix.example.com");
  assert.equal(getKiwixUrl("home.local:8897"), "https://kiwix.example.com");
  save("");
  delete process.env.KIWIX_INTERNAL_URL;
});
