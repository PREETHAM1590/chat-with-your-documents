# AI Notes

A running log of things the AI assistant got wrong during this project, appended at the moment each was caught. Entries are never invented or back-filled.

## Entry format

### YYYY-MM-DD: short title
- **What the AI did:** the incorrect output or action.
- **How it was caught:** test, review, runtime error, or manual check.
- **Fix:** what was changed, with the commit if relevant.

## Entries

### 2026-12-10: Session token written to request logs
- **What the AI did:** The AI implementer for the auth task wired `pino-http` with its default serializers and redacted only `req.headers.cookie`, `req.headers.authorization` and password fields. The default serializers also log response headers, so the `Set-Cookie` header carrying the signed 7-day session JWT was written to the request logs on every signup and login. Anyone with log access could replay a user's session.
- **How it was caught:** A separate AI reviewer, reading the diff against the "no secrets in logs" requirement, flagged it from how pino-http's defaults behave. It was then confirmed with a test: the new test captures log output during signup and login and asserts the token never appears. With the redaction removed the test fails, so the leak was real and not just theoretical.
- **Fix:** Redacted `res.headers["set-cookie"]` and added the log-capture test (commit `9bdaf85`).
