const testUrl = process.env.TEST_DATABASE_URL;
if (!testUrl) throw new Error("Set TEST_DATABASE_URL to a disposable database to run integration tests.");
const dbName = new URL(testUrl).pathname.replace(/^\//, "");
if (!/test/i.test(dbName)) throw new Error(`Refusing to run integration tests against "${dbName}": the database name must contain "test".`);
process.env.DATABASE_URL = testUrl;
export {};
