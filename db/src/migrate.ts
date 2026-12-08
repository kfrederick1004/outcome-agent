import { migrate } from "drizzle-orm/node-postgres/migrator";
import { createDb } from "./client";
import { migrationsFolder } from "./migrations-folder";

const { db, close } = createDb();
try {
  // node-postgres migrator needs the concrete driver type; our Db type is the shared base.
  await migrate(db as Parameters<typeof migrate>[0], { migrationsFolder });
  console.log("Migrations applied.");
} finally {
  await close();
}
