/** @type {import('drizzle-kit').Config} */
module.exports = {
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  driver: "pg",
  dialect: "postgresql",
  dbCredentials: {
    connectionString: "postgresql://trader:trader@127.0.0.1:5432/trader",
  },
};
