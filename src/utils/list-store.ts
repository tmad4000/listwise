import {Pool} from 'pg';
import * as files from './frontmatter.js';

export const postgresMode=process.env.LISTWISE_STORE==='postgres';
let pool:Pool|undefined;
export function database(){
  if(!postgresMode||!process.env.LISTWISE_DATABASE_URL)throw Error('PostgreSQL storage requires an explicit database');
  return pool??=new Pool({connectionString:process.env.LISTWISE_DATABASE_URL});
}

export async function browse(filters:Parameters<typeof files.getAllLists>[0]={}){
  if(!postgresMode)return files.getAllLists(filters);
  const {rows}=await database().query(`SELECT owner,slug,meta FROM listwise.lists
    WHERE ((meta->>'visibility'='private' AND owner=$1) OR meta->>'visibility'='public')
    AND ($2::text IS NULL OR owner=$2)
    ORDER BY owner COLLATE "C",slug COLLATE "C"`,[filters.viewer??null,filters.user||null]);
  const results:files.ListSummary[]=[];
  for(const {owner,slug,meta} of rows){
    if(filters.category&&meta.category!==filters.category)continue;
    if(filters.tag&&!meta.tags.includes(filters.tag))continue;
    if(filters.q){
      const q=filters.q.toLowerCase();
      if(![meta.title,meta.description,...meta.tags].some((s:string)=>s.toLowerCase().includes(q)))continue;
    }
    results.push({owner,slug,title:meta.title,description:meta.description,category:meta.category,tags:meta.tags,updated:meta.updated,visibility:meta.visibility});
  }
  return results.sort((a,b)=>Date.parse(b.updated)-Date.parse(a.updated));
}
export async function categories(){
  if(!postgresMode)return files.getCategories();
  return [...new Set((await browse()).map(x=>x.category))].sort();
}
export async function get(owner:string,slug:string):Promise<files.ListData|null>{
  if(!postgresMode)return files.getList(owner,slug);
  return (await database().query('SELECT owner,slug,meta,content FROM listwise.lists WHERE owner=$1 AND slug=$2',[owner,slug])).rows[0]??null;
}
export async function create(owner:string,slug:string,meta:files.ListMeta,content:string){
  if(!postgresMode){if(files.getList(owner,slug))return false;files.saveList(owner,slug,meta,content);return true;}
  return Boolean((await database().query('INSERT INTO listwise.lists(owner,slug,meta,content) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING',[owner,slug,meta,content])).rowCount);
}

export async function update(owner:string,slug:string,patch:Partial<files.ListMeta>,content?:string):Promise<files.ListMeta|null>{
  if(postgresMode){
    const result=await database().query(`UPDATE listwise.lists SET meta=meta||$3::jsonb,content=coalesce($4,content)
      WHERE owner=$1 AND slug=$2 RETURNING meta`,[owner,slug,patch,content??null]);
    return result.rows[0]?.meta??null;
  }
  const current=files.getList(owner,slug);
  if(!current)return null;
  const meta={...current.meta,...patch};
  files.saveList(owner,slug,meta,content??current.content);return meta;
}
export async function remove(owner:string,slug:string){
  if(!postgresMode)return files.deleteList(owner,slug);
  return Boolean((await database().query('DELETE FROM listwise.lists WHERE owner=$1 AND slug=$2',[owner,slug])).rowCount);
}
