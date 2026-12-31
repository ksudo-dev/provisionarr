# Passkeys

Passkeys are optional. You can still sign in with your password. Provisionarr uses WebAuthn and `@simplewebauthn/server`. Your biometric data and private key stay off the server.

## HTTPS and RP configuration

Set one browser-facing HTTPS origin and one relying party ID:

```dotenv
PROVISIONARR_WEBAUTHN_ORIGIN=https://provisionarr.example.net
PROVISIONARR_WEBAUTHN_RP_ID=provisionarr.example.net
PROVISIONARR_WEBAUTHN_RP_NAME=Provisionarr
PROVISIONARR_SECURE_COOKIES=true
```

`PROVISIONARR_WEBAUTHN_ORIGIN` must match the browser origin exactly, including a non-default port. It can't contain a path. `PROVISIONARR_WEBAUTHN_RP_ID` contains a hostname only. It must equal the origin hostname or a parent domain of that hostname.

For a Tailscale Serve address, use the full HTTPS name assigned to the service in both fields:

```dotenv
PROVISIONARR_WEBAUTHN_ORIGIN=https://TAILSCALE_SERVE_HOST
PROVISIONARR_WEBAUTHN_RP_ID=TAILSCALE_SERVE_HOST
```

For a reverse proxy, configure the public proxy origin. Provisionarr doesn't derive the WebAuthn origin or RP ID from `Host`, `Forwarded`, or `X-Forwarded-Host`. Block direct access to the application port when the proxy is the security boundary.

Plain HTTP is not accepted for passkey production configuration. Leave both WebAuthn variables empty when Provisionarr is available only through LAN HTTP. Password sign-in continues to work.

## Account behavior

Owners manage their own passkeys in **Settings → Users**. Other users manage theirs under **Account**. Choose **Add passkey** and confirm on your device. You don't need to enter your password again to enroll. Removing a passkey still requires your current password.

Anyone with access to your signed-in session could add a passkey for your account. Sign out on shared devices. Check the list for unfamiliar passkeys if someone else used your session.

Provisionarr requests a discoverable credential with user verification. You can use a built-in authenticator, a synced passkey, or a compatible security key. You don't need a username to sign in with a passkey.

Provisionarr stores the credential ID, public key, signature counter, transport hints, backup state, user ID, name, and timestamps in `/data/passkeys.json`. The file mode is `0600`. Private keys stay in the authenticator.

Passwords remain the recovery path. Removing the last passkey is allowed because it doesn't remove password sign-in. A browser without WebAuthn support shows the password form and an unsupported-browser message instead of a passkey button.

## Request checks

Registration challenges are bound to the authenticated user and session. Authentication flow tokens are stored in an `HttpOnly`, `SameSite=Strict` cookie. Both challenge types expire after five minutes and are consumed before signature verification, which rejects retries and concurrent replay.

Verification checks the configured origin, RP ID, challenge, user verification flag, credential public key, user handle, and account identity. Account routes use the existing session and CSRF checks. Passkey sign-in issues a new Provisionarr session instead of reusing a session supplied by the browser.

Single-device credentials retain the authenticator signature counter. Multi-device or backed-up passkeys store a zero counter because synchronized copies don't share one dependable counter; signature, challenge, origin, RP ID, user verification, and user handle checks still apply.

Challenges are held in the Node.js process. A restart invalidates outstanding ceremonies. The current server runs as one process; a future multi-replica deployment would need a shared atomic challenge store before passkeys could work across replicas.

## Origin and RP ID changes

Changing the RP ID makes credentials created for the old RP ID unusable at the new one. Keep password access working during a hostname migration:

1. Back up `/data`, including `users.json`, `sessions.json`, and `passkeys.json`.
2. Confirm the owner and users can sign in with passwords.
3. Change the exact origin and RP ID configuration, then restart Provisionarr through the normal release procedure.
4. Sign in with a password and add a passkey for the new RP ID.
5. Remove old credential records after every required account has migrated.

An origin-only change still requires an exact `PROVISIONARR_WEBAUTHN_ORIGIN` value and a hostname allowed by the existing RP ID. Don't use a wildcard origin.

## Backup and rollback

The normal `/data` backup includes `passkeys.json`. Store that backup with the account data because the public keys identify registered authenticators.

Rolling application code back to a version without passkey support leaves `passkeys.json` unused. Password sign-in remains available. Restore the complete pre-upgrade `/data` backup if account data and passkey records must return to the same checkpoint; don't restore `passkeys.json` by itself over newer account data.

The protocol behavior follows [Web Authentication Level 3](https://www.w3.org/TR/webauthn-3/). Server-side option generation and verification use [SimpleWebAuthn](https://simplewebauthn.dev/docs/packages/server/).
