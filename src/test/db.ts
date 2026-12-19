import { prisma } from "@/lib/db";

/** Empty every table (test database only; integrationSetup refuses anything else). */
export async function resetDb() {
  const tables = await prisma.$queryRaw<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`;
  const list = tables.map((t) => `"public"."${t.tablename}"`).join(", ");
  if (list) await prisma.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
}

let n = 0;
export async function makeUser(label = "user") {
  n++;
  return prisma.user.create({ data: { email: `${label}${n}-${Date.now()}@example.test`, hashedPassword: "x", timezone: "America/Chicago" } });
}
