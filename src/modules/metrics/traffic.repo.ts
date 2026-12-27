import "server-only";
import { sql } from "drizzle-orm";
import { getRuntimeDb } from "@/db";
import type { Channel, Landing } from "./source";

export function recordEntry(channel:Channel,landing:Landing){
  return getRuntimeDb().execute(sql`select private.record_site_entry(${channel},${landing})`);
}
