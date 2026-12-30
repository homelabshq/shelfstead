import assert from "node:assert/strict";
import { test } from "node:test";
import { Hono } from "hono";
import { requireLogin } from "../src/auth.js";

const open = async (login: string | undefined, sent?: string) => {
  const app = new Hono();
  app.use(requireLogin(login));
  app.get("/", (c) => c.text("ok"));
  const headers: Record<string, string> = sent
    ? { Authorization: `Basic ${Buffer.from(sent).toString("base64")}` }
    : {};
  const response = await app.request("/", { headers });
  return response.status;
};

test("asks for the login only if there is one", async () => {
  assert.equal(await open(undefined), 200);
  assert.equal(await open(""), 200, "as the compose file passes it on");

  assert.equal(await open("anna:pässword:1$"), 401);
  assert.equal(await open("anna:pässword:1$", "anna:pässword:1$"), 200);
  assert.equal(await open("anna:pässword:1$", "anna:pässword"), 401);
  assert.equal(await open("anna:pässword:1$", "bob:pässword:1$"), 401);
});

test("refuses a login that would not protect anything", () => {
  for (const login of ["secret", ":secret", "anna:", " "]) {
    assert.throws(() => requireLogin(login), /name:password/);
  }
});
