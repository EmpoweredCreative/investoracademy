/**
 * Set (or reset) a login's password, creating the user if it doesn't exist.
 * WealthOS has no sign-up page; this is the only way to add or recover a login.
 *
 *   npx tsx --env-file=.env scripts/set-password.ts you@example.com
 *
 * The password is typed at a hidden prompt (never passed on the command line,
 * so it doesn't land in shell history). Also clears any sign-in lockout.
 * Point DATABASE_URL at the database you mean to change (local or production).
 */
import bcrypt from "bcryptjs";
import { prisma } from "../src/lib/db";

function ask(question: string, hidden: boolean): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    let value = "";
    if (hidden && stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n") {
          if (hidden && stdin.isTTY) stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(value);
        }
        if (c === "\u0003") process.exit(130); // Ctrl-C
        if (c === "\u007f") value = value.slice(0, -1);
        else value += c;
        if (!hidden) process.stdout.write(c);
      }
    };
    stdin.on("data", onData);
  });
}

async function main() {
  const email = process.argv[2]?.trim().toLowerCase();
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
    console.error("Usage: npx tsx --env-file=.env scripts/set-password.ts you@example.com");
    process.exit(1);
  }
  const host = (() => {
    try {
      return new URL(process.env.DATABASE_URL ?? "").hostname;
    } catch {
      return "unknown";
    }
  })();
  console.log(`Database: ${host}`);

  const password = await ask("New password (min 12 characters): ", true);
  if (password.length < 12) {
    console.error("Too short: use at least 12 characters.");
    process.exit(1);
  }
  if ((await ask("Repeat it: ", true)) !== password) {
    console.error("Passwords don't match.");
    process.exit(1);
  }

  const hashedPassword = await bcrypt.hash(password, 12);
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    await prisma.user.update({ where: { email }, data: { hashedPassword, failedLogins: 0, lockedUntil: null } });
    console.log(`Password updated for ${email}.`);
  } else {
    await prisma.user.create({ data: { email, hashedPassword } });
    console.log(`Created login ${email}.`);
  }
  await prisma.$disconnect();
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
