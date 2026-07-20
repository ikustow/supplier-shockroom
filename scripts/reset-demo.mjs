import { resolve } from "node:path";
import { openDatabase, resetDemoData } from "@supplier-shockroom/data";

const databasePath = resolve(process.env.DATABASE_PATH ?? "data/supplier-shockroom.db");
const database = openDatabase(databasePath);
resetDemoData(database);
database.close();
console.log(`Demo database reset: ${databasePath}`);
