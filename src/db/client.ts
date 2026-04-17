import { drizzle } from "drizzle-orm/node-postgres";
import pool from "../utils/db";

export const db = drizzle(pool);
