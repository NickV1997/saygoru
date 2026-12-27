// Create independent credentials for this installation.
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const owner = randomBytes(24).toString("hex");
const app = randomBytes(24).toString("hex");
const config = readFileSync(new URL("../.env.example", import.meta.url), "utf8")
  .replace(
    /^SANDBOX_COMPUTER_EGRESS=restricted$/m,
    process.argv.includes("--allow-open-egress")
      ? "SANDBOX_COMPUTER_EGRESS=open"
      : "SANDBOX_COMPUTER_EGRESS=restricted",
  )
  .replace(/^POSTGRES_PASSWORD=$/m, `POSTGRES_PASSWORD=${owner}`)
  .replace(/^POSTGRES_APP_PASSWORD=$/m, `POSTGRES_APP_PASSWORD=${app}`)
  .replaceAll("REPLACE_WITH_POSTGRES_APP_PASSWORD", app)
  .replaceAll("REPLACE_WITH_POSTGRES_PASSWORD", owner)
  .replace(
    /^(BETTER_AUTH_SECRET|ENCRYPTION_KEY|SCREEN_PROXY_SECRET|SANDBOX_SUPERVISOR_TOKEN)=.*$/gm,
    (_, key) => `${key}=${randomBytes(32).toString("hex")}`,
  );
writeFileSync(new URL("../.env", import.meta.url), config, { flag: "wx", mode: 0o600 });
