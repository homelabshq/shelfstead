import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { Hono, type Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { proxy } from "hono/proxy";
import { getHostname, getReaderUrl } from "./services/kiwix-url.js";

/**
 * An entrance to kiwix-serve, which has no login of its own, for everyone who
 * can open this app.
 *
 * It has its own port, because books can contain scripts: on the address of the
 * app, those could use it like the visitor, for example to delete files. So the
 * app, behind its login, sends visitors here with a pass that is valid for a
 * moment. They get a cookie for it, and are sent back to the app without one.
 * Browsers keep the part after the # in all of these steps.
 */

const COOKIE = "shelfstead_reader";
const PASS_SECONDS = 60;
const COOKIE_SECONDS = 24 * 60 * 60;

// After a restart, visitors get a new cookie without noticing
const secret = randomBytes(32);

type Kind = "pass" | "cookie";

function sign(kind: Kind, expires: string): string {
  return createHmac("sha256", secret).update(`${kind}.${expires}`).digest("hex");
}

function issue(kind: Kind, seconds: number): string {
  const expires = String(Math.floor(Date.now() / 1000) + seconds);
  return `${expires}.${sign(kind, expires)}`;
}

export function isValid(kind: Kind, value: string | undefined): boolean {
  const [, expires, signature] = value?.match(/^(\d{1,12})\.([0-9a-f]{64})$/) ?? [];
  if (!expires || !signature) return false;
  return (
    timingSafeEqual(Buffer.from(signature), Buffer.from(sign(kind, expires))) &&
    Number(expires) > Date.now() / 1000
  );
}

/** Redirect to a page on another port, or the same one, of this server */
function redirect(c: Context, base: string, path: string, pass?: string) {
  // Put together as text, so a path like //example.com can't change the host
  const url = new URL(base + path);
  url.searchParams.delete("pass");
  if (pass) url.searchParams.set("pass", pass);
  c.header("Cache-Control", "no-store");
  c.header("Referrer-Policy", "no-referrer");
  return c.redirect(url.href);
}

const pathOf = (c: Context) => {
  const { pathname, search } = new URL(c.req.url);
  return pathname + search;
};

/** Part of the app: sends visitors, who are logged in here, to the reader */
export const readRoutes = new Hono();
readRoutes.get("/*", (c) => {
  const path = pathOf(c).replace(/^\/read(?=[/?]|$)/, "");
  return redirect(
    c,
    getReaderUrl(c.req.header("host")),
    path.startsWith("/") ? path : `/${path}`,
    issue("pass", PASS_SECONDS)
  );
});

/** The app for the port of the reader */
export function createReader(kiwixUrl: string): Hono {
  const reader = new Hono();

  reader.all("/*", async (c) => {
    const host = c.req.header("host");

    if (c.req.method === "GET" && isValid("pass", c.req.query("pass"))) {
      setCookie(c, COOKIE, issue("cookie", COOKIE_SECONDS), {
        httpOnly: true,
        sameSite: "Lax",
        maxAge: COOKIE_SECONDS,
      });
      return redirect(c, getReaderUrl(host), pathOf(c));
    }

    if (!isValid("cookie", getCookie(c, COOKIE))) {
      const isPage =
        c.req.method === "GET" && c.req.header("accept")?.includes("text/html");
      if (!isPage) return c.text("Open the reader from Shelfstead first.", 401);
      const app = `http://${getHostname(host)}:${process.env.APP_PORT || "3000"}`;
      return redirect(c, app, `/read${pathOf(c)}`);
    }

    try {
      return await proxy(kiwixUrl.replace(/\/+$/, "") + pathOf(c), {
        raw: c.req.raw,
        redirect: "manual",
        headers: {
          ...c.req.header(),
          // None of these are meant for kiwix-serve
          host: undefined,
          cookie: undefined,
          authorization: undefined,
        },
      });
    } catch (err) {
      if (c.req.raw.signal.aborted) return c.body(null, 499 as 500);
      console.error("Could not reach kiwix-serve:", err);
      return c.text("The reader is not running. Try again in a minute.", 502);
    }
  });

  return reader;
}
