const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("Set TEST_DATABASE_URL to a disposable database to run integration tests.");
const name = new URL(url).pathname.replace(/^\//, "");
if (!/test/i.test(name)) throw new Error(`Refusing to run integration tests against "${name}": the database name must contain "test".`);
process.env.DATABASE_URL = url;
