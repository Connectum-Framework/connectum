<!--
  Curated release highlights for the NEXT release. Maintainer-edited.
  `scripts/build-release-notes.mjs` prepends this verbatim as the "## Highlights"
  section of both the GitHub Release notes and the Version Packages PR body.
  Keep it SHORT: the few most important user-facing changes, ONE concise line
  each. The per-package sections below already carry the full detail — do NOT
  duplicate it here. Update (or clear) this file when cutting a new release.
-->
- **Breaking change for RPC retries.** A lost reply can surface as `Unavailable` after a write succeeds on Connect-ES 2.4.1. Enabled retry policies now require `IDEMPOTENT` or `NO_SIDE_EFFECTS` by default. Unmarked methods run once. [Migrate retry policies](https://github.com/Connectum-Framework/connectum/blob/main/packages/interceptors/README.md#migrating-retries-to-140).
- **No identity without a usable subject** — an identity whose subject holds no character after the control characters are removed is now refused with `Unauthenticated` by every auth interceptor, whatever produced it and with or without `propagateHeaders`, and a gateway type header of control characters only now falls back to `defaultType`.
- Per-object authorization in the contract: declare `resources { action, id_field, type }` on a method and `createProtoAuthzInterceptor` asks your `resourceAuthorizer` (OpenFGA, SpiceDB, OPA, Cedar, Cerbos or your own) before the handler runs, instead of every handler repeating the check.
- **Roles and scopes from any identity provider** — `claimsMapping` reads a claim named like a URL (segment arrays), ZITADEL role maps (`claimKeys`), space-delimited scope strings and functions, the gateway declares its header format (`json`, `base64-json`), and `typ` / `acceptToken` refuse an ID token sent as an access token; a claim that is present but unreadable now fails with `Unauthenticated` instead of silently giving no roles.
