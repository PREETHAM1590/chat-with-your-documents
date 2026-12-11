#!/bin/sh
# Shared entrypoint for the api and worker containers.
#
# A compose run with no .env must still be safe: instead of shipping a default JWT secret in the
# repo, a random one is generated once and kept in the `secrets` volume (shared by api + worker,
# so both always agree). A real JWT_SECRET from the environment always wins. The .env.example
# placeholder counts as "not set". Generation is atomic (temp file + hard link), so api and
# worker starting at the same moment cannot end up with different secrets.
set -eu

case "${JWT_SECRET:-}" in
  '' | change-me* | CHANGE-ME*)
    SECRET_FILE="${SECRETS_DIR:-/data/secrets}/jwt_secret"
    JWT_SECRET="$(node -e '
      const fs = require("fs"), crypto = require("crypto"), path = require("path");
      const f = process.argv[1];
      fs.mkdirSync(path.dirname(f), { recursive: true });
      if (!fs.existsSync(f)) {
        const tmp = f + "." + process.pid + ".tmp";
        fs.writeFileSync(tmp, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
        try { fs.linkSync(tmp, f); } catch (e) { if (e.code !== "EEXIST") throw e; } finally { fs.unlinkSync(tmp); }
      }
      process.stdout.write(fs.readFileSync(f, "utf8").trim());
    ' "$SECRET_FILE")"
    export JWT_SECRET
    echo "entrypoint: JWT_SECRET not provided; using a generated secret stored in the secrets volume" >&2
    ;;
esac

exec "$@"
