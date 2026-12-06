import readline from "node:readline";
import { webcrypto as crypto } from "node:crypto";

function ask(q, hidden = false) {
  return new Promise((res) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    if (hidden) rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); };
    rl.question(q, (a) => { rl.close(); if (hidden) console.log(); res(a); });
  });
}

const username = (await ask("Username (huruf kecil/angka, tanpa : atau ,): ")).trim().toLowerCase();
const password = await ask("Password: ", true);
if (!/^[a-z0-9_-]+$/.test(username) || password.length < 8) {
  console.error("Username hanya a-z, 0-9, _ atau -. Password minimal 8 karakter.");
  process.exit(1);
}

const salt = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString("hex");
const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
const bits = await crypto.subtle.deriveBits(
  { name: "PBKDF2", salt: new TextEncoder().encode(salt), iterations: 100000, hash: "SHA-256" },
  key, 256
);
const hash = Buffer.from(bits).toString("hex");
console.log("\nSalin baris ini ke AUTH_USERS:\n" + `${username}:${salt}:${hash}`);