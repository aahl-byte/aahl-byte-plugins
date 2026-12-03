// Records its pid in the file named first, starts a child that does the same, and runs until killed; given a port, it
// also answers HTTP there, as an app would.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";

const [file, port] = process.argv.slice(2);
fs.appendFileSync(file, `${process.pid}\n`);
if (port !== "child") spawn(process.execPath, [import.meta.filename, file, "child"], { stdio: "ignore" });
if (port && port !== "child") http.createServer((_, res) => res.end("ok")).listen(Number(port));
setInterval(() => {}, 1000);
