import "./setup.js";
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  forgetTransfer,
  getMirrorSpeeds,
  getTransfer,
  removeTransfer,
  stopAria2,
} from "../src/services/aria2.js";

// It would keep running after the app has stopped it, and this test with it
test("only new downloads start aria2", async (t) => {
  t.after(stopAria2);
  const notRunning = /aria2 stopped/;
  await assert.rejects(getMirrorSpeeds("1"), notRunning);
  await assert.rejects(getTransfer("1"), notRunning);
  await removeTransfer("1");
  await forgetTransfer("1");
});
