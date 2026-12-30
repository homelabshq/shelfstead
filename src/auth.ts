import type { MiddlewareHandler } from "hono";
import { basicAuth } from "hono/basic-auth";

/**
 * Ask for the login in APP_AUTH, written as "name:password". Without one, the
 * app is open to everyone who can reach it.
 */
export function requireLogin(login: string | undefined): MiddlewareHandler {
  if (!login) return (_c, next) => next();

  // Only the password can contain colons
  const [, username, password] = login.match(/^([^:]+):(.+)$/s) ?? [];
  if (!username || !password) {
    // Better not to start than to be open without anyone noticing
    throw new Error("APP_AUTH has to be a name and a password, like name:password");
  }
  return basicAuth({
    username,
    password,
    realm: "Shelfstead",
    invalidUserMessage: "Wrong name or password. Reload the page to try again.",
  });
}
