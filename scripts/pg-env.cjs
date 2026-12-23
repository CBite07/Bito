const fs = require("node:fs");
const { URL } = require("node:url");

const pgpassPath = process.argv[2];
const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
    process.stderr.write("DATABASE_URL is required\n");
    process.exit(78);
}

const url = new URL(databaseUrl);
if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    process.stderr.write("DATABASE_URL must use postgres or postgresql scheme\n");
    process.exit(78);
}

const host = url.hostname || "127.0.0.1";
const port = url.port || "5432";
const user = decodeURIComponent(url.username || "");
const password = decodeURIComponent(url.password || "");
const database = decodeURIComponent((url.pathname || "").replace(/^\//, ""));
const sslmode = url.searchParams.get("sslmode") || "";

const escapePgPass = (value) => value.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
if (pgpassPath && password) {
    const line = `${escapePgPass(host)}:${escapePgPass(port)}:${escapePgPass(database || "*")}:${escapePgPass(user)}:${escapePgPass(password)}\n`;
    fs.writeFileSync(pgpassPath, line, { mode: 0o600 });
}

const shQuote = (value) => `'${value.replace(/'/g, "'\\''")}'`;
process.stdout.write(`export PGHOST=${shQuote(host)}\n`);
process.stdout.write(`export PGPORT=${shQuote(port)}\n`);
if (user) process.stdout.write(`export PGUSER=${shQuote(user)}\n`);
if (database) process.stdout.write(`export PGDATABASE=${shQuote(database)}\n`);
if (sslmode) process.stdout.write(`export PGSSLMODE=${shQuote(sslmode)}\n`);
