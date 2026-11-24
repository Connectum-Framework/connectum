---
"@connectum/auth": minor
---

feat(auth): one identity mapping for the JWT interceptor, `signedTokenTrust` and the gateway interceptor, so role and scope claims of ZITADEL, Auth0, Entra ID, Keycloak and other providers can be read without rewriting authentication, plus an opt-in check that refuses an ID token sent where an access token is expected.

Before, only an array of strings became roles. ZITADEL sends roles as an object keyed by role name, Entra ID and RFC 9068 send `scp` or `scope` as one space-delimited string, and Auth0 puts roles under a claim named like a URL, which a dot path could never reach. Each of these silently gave `roles: []` while the caller stayed authenticated. The rules also differed between interceptors: the gateway read a JSON object as a comma list.

New:

- Each `claimsMapping` field (`subject`, `name`, `roles`, `scopes`), in `createJwtAuthInterceptor` and in the `claimsMapping` of a `signedTokenTrust` issuer, takes a dot path as before, an array of literal path segments for a claim whose own name contains dots (`["https://example.com/roles"]`), or a synchronous function of the verified claims.
- `claimKeys(path)` reads the keys of an object or of an array of objects (the ZITADEL role map); `claimList(path, { separator })` reads a delimited string. `normalizeList`, `resolvePath`, `IdentityMappingError` and the types `ClaimPath`, `ClaimMapper`, `ClaimsMapping` and `MappedField` are exported, so a mapping function can be composed from them.
- A roles or scopes claim may be an array of strings or a string split on whitespace; a single role string is now one role.
- `createGatewayAuthInterceptor`: `headerMapping.roles` and `headerMapping.scopes` take a header name as before, or `{ header, format }` with `format` of `"auto"` (the default, as before), `"list"`, `"json"` or `"base64-json"` (what Envoy `claim_to_headers` and Istio send for a list claim). There is no function form: a function would read headers that are neither stripped nor size-checked.
- `createJwtAuthInterceptor` takes `typ` (the expected JOSE header type, for example `"at+jwt"`) and `acceptToken(claims, header)`, run after signature, issuer, audience and expiry. Only the literal `true` accepts; any other result, a promise or a throw ends the call with `Unauthenticated: Authentication failed`, and the thrown message is never sent. Reason: a ZITADEL ID token passed `createJwtAuthInterceptor` as an access token, because both share key, issuer and, with the project audience scope, audience, and both carry the header type `JWT`. Both options are off by default, so nothing changes until they are set.
- A mapping that can never work (an empty array, an empty segment, an object that is not a function) throws a `TypeError` that names the factory and the field when the interceptor is created; the same for a bad `typ`, `acceptToken` or gateway format.

Changed results, each as before -> now:

- A mapped roles or scopes claim that is present but unreadable (an object, a number, a boolean, or an array that holds a non-string), before: the call was authenticated, the array's non-strings were dropped and any other shape gave an empty list. Now: `Unauthenticated: Invalid identity claim: roles at <path>: expected string list, got <kind>`; the message names the field and the claim and never the value. An absent claim, or one whose value is JSON `null`, gives an empty list (also `null` in a gateway `json` or `base64-json` header). In `signedTokenTrust` the same claim gives `Unauthenticated: Untrusted internal request`.
- `createJwtAuthInterceptor` with no `scopes` mapping reads the standard `scope` claim: before, a string was read and any other value gave no scopes. Now: a string or an array of strings is read, any other present value is `Unauthenticated`.
- `createJwtAuthInterceptor` with a mapped `scopes` claim that is absent, before: the standard `scope` claim was read instead. Now: no scopes.
- A mapped `subject` that is missing, not a string or an empty string, before: a missing or non-string value fell back to `sub`. Now: `Unauthenticated: JWT missing subject claim`, `sub` is not used (`signedTokenTrust` already refused). Without a `subject` mapping `sub` is read as before.
- A scopes string, before: split on the space character only. Now: split on any whitespace, and empty parts are dropped.
- `createGatewayAuthInterceptor`, a roles or scopes header that holds a JSON object, before: read as a comma list, so `{"admin":true}` became the single role `{"admin":true}`. Now: `Unauthenticated: Invalid identity header: <header>: ...`. A scopes header holding a JSON array of strings, before: one scope of that text. Now: the array, as for roles. Any other value is read as before.
- The types widen: `claimsMapping` fields change from `string` to `string | readonly string[] | function`, and `headerMapping.roles` and `headerMapping.scopes` from `string` to `string | { header, format }`. Code that reads its own mapping back as a string must narrow the type.

**BREAKING** only for code that relied on one of the changed results above: a deployment that maps a roles or scopes claim of another shape and never checked the roles, one that relied on the `sub` fallback of a mapped subject, or a gateway that sent a JSON object. To find the claim shape, decode a token and look at the claim; then give the mapping the right form (a segment array, `claimKeys`, `claimList` or a function), or remove the mapping if the roles are not used. See the migration guide section "Identity mapping in 1.4".
