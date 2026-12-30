# Access and security

## Security

Without a [login](#login), anyone who can open the app can download and delete files. kiwix-serve has none of its own: anyone who can open it can read your files, but not change them, unless you [protect it too](#a-login-for-your-books). **Don't make either reachable from the internet**, with or without a login.

To use them away from home, connect through a VPN such as WireGuard or Tailscale, or put them behind a [reverse proxy](#reverse-proxy) that asks for a password.

## Login

To ask for a name and password, set them in the [`.env` file](configuration.md#the-env-file), with a colon in between. Keep the single quotes, so characters like `$` work:

```bash
APP_AUTH='anna:a long password'
```

Then run `docker compose up -d`. The browser asks once and remembers the login until you close it. If the app doesn't start, look at `docker compose logs shelfstead`: the value may have no colon.

- It protects the app on port 3000, but **not kiwix-serve** on port 8080, so your books can still be read without it. To change that, see [A login for your books](#a-login-for-your-books).
- Without HTTPS, others in the same network could intercept the password, so use one you don't use elsewhere. A [reverse proxy](#reverse-proxy) can add HTTPS.

To keep devices such as guests' phones or smart TVs away from both, put them in a separate network, for example the guest Wi-Fi of your router or a VLAN, or block the two ports for them in your firewall. This works well together with the login.

## A login for your books

The app can also stand in front of kiwix-serve and let only those in who can open the app. Change your `docker-compose.yml` like this:

```yaml
services:
  shelfstead:
    ports:
      - "${APP_PORT:-3000}:3000"
      - "${KIWIX_PORT:-8080}:3001" # add this line
    environment:
      # keep the others, and add these two
      APP_PORT: ${APP_PORT:-3000}
      KIWIX_INTERNAL_URL: http://kiwix-serve:8080

  kiwix-serve:
    # remove "ports:" and the line below it, so it can't be opened directly
```

Then run `docker compose up -d`. **Read** works as before. Whoever opens port 8080 directly is sent to the app first, and has to log in there.

- Clear **Address of Kiwix** under **Advanced** on the settings page if you set one, as **Read** would go there instead.
- Apps that read from kiwix-serve, such as the Kiwix app on your phone, can't log in. Leave this off if you use them.
- It works with the ports of your server, not with a separate domain for Kiwix behind a reverse proxy.

## Using several addresses

You can open the app through any address that reaches your server, without setting anything up. The **Read** buttons use the same address with the port of kiwix-serve:

| You open | Read opens |
|----------|------------|
| `http://192.168.1.10:3000` | `http://192.168.1.10:8080` |
| `http://myserver.local:3000` | `http://myserver.local:8080` |
| `http://myserver:3000` (e.g. Tailscale) | `http://myserver:8080` |

Names ending in `.local` need Avahi (mDNS) on the server and only work in your home network. Short Tailscale names need MagicDNS.

If you don't use the compose file from this project, set the environment variable `KIWIX_PORT` of the app to the port of your kiwix-serve.

## A fixed address for Kiwix

If you use a reverse proxy or HTTPS, kiwix-serve usually has an address of its own. Set it in the [`.env` file](configuration.md#the-env-file):

```bash
KIWIX_SERVE_URL=https://kiwix.example.com
```

**Read** then always opens that address. You can also enter it as **Address of Kiwix** under **Advanced** on the settings page.

## Reverse proxy

The proxy has to pass on the original `Host` header, otherwise buttons fail with "Forbidden". Caddy and Traefik do this by default. For nginx, add:

```nginx
proxy_set_header Host $http_host;
```
