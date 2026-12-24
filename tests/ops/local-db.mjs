export function localMigrationUrl(){
  const url=new URL(process.env.DATABASE_MIGRATION_URL);
  if(!(["postgresql:","postgres:"].includes(url.protocol) &&
    ["localhost","127.0.0.1"].includes(url.hostname) && url.port==="54322" &&
    url.username==="turnosbahia_migrator" && url.pathname==="/postgres" && !url.search && !url.hash))throw new Error("Solo integración local");
  url.hostname="127.0.0.1";
  return url;
}
