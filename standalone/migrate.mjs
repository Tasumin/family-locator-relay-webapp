import pg from 'pg';
import {readFile} from 'node:fs/promises';
if(!process.env.DATABASE_URL) throw Error('DATABASE_URL required');
const pool=new pg.Pool({connectionString:process.env.DATABASE_URL});
try{
  const c=await pool.connect();
  try{
    await c.query('BEGIN');
    await c.query('SELECT pg_advisory_xact_lock(784130912)');
    await c.query('CREATE TABLE IF NOT EXISTS standalone_migrations(version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    if(!(await c.query('SELECT version FROM standalone_migrations WHERE version=1')).rowCount){
      await c.query(await readFile(new URL('./migrations/001.sql',import.meta.url),'utf8'));
      await c.query('INSERT INTO standalone_migrations(version) VALUES(1)');
    }
    await c.query('COMMIT');
    console.log('Standalone migration ready');
  }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
}finally{await pool.end()}
