import "./setup.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import { getKiwixUrl } from "../src/services/kiwix-url.js";
import { getAllSettings, saveSettings } from "../src/services/settings.js";

const save = (kiwixServeUrl: string) =>
  saveSettings({ ...getAllSettings(), kiwixServeUrl });

test("kiwix-serve links follow the address of the visitor", () => {
  delete process.env.KIWIX_PORT;
  assert.equal(getKiwixUrl("192.168.1.10:3000"), "http://192.168.1.10:8080");

  process.env.KIWIX_PORT = "8090";
  assert.equal(getKiwixUrl("myserver.local:3000"), "http://myserver.local:8090");
  assert.equal(getKiwixUrl("myserver"), "http://myserver:8090");
  assert.equal(getKiwixUrl("[fd7a::1]:3000"), "http://[fd7a::1]:8090");
  assert.equal(getKiwixUrl(undefined), "http://localhost:8090");
  assert.equal(getKiwixUrl("not a host"), "http://localhost:8090");
});

test("a fixed address wins until it is cleared", () => {
  process.env.KIWIX_PORT = "8090";
  save("https://kiwix.example.com/");
  assert.equal(getKiwixUrl("myserver:3000"), "https://kiwix.example.com");
  save("");
  assert.equal(getKiwixUrl("myserver:3000"), "http://myserver:8090");
  // Older versions stored this default without the user choosing it
  save("http://localhost:8080");
  assert.equal(getKiwixUrl("myserver:3000"), "http://myserver:8090");
});
