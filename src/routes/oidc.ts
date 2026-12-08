import {createHash,randomBytes} from 'node:crypto';
import {Router,type Request,type Response,type NextFunction} from 'express';
import {createRemoteJWKSet,jwtVerify} from 'jose';
import {database} from '../utils/list-store.js';
import {optionalAuth,signToken} from '../middleware/auth.js';

// This backend is staging-only until each production principal has an approved binding.
const base='https://listwise.stg.ideaflow.page:9026',issuer='https://id.stg.ideaflow.page:9026/api/auth';
const callback=base+'/api/auth/callback';
const cookie={secure:true,httpOnly:true,sameSite:'lax' as const,path:'/'};
const random=()=>randomBytes(32).toString('base64url');
type Flow={nonce:string,verifier:string,until:number};
const flows=new Map<string,Flow>();
const route=(fn:(req:Request,res:Response)=>Promise<void>)=>(req:Request,res:Response,next:NextFunction)=>{void fn(req,res).catch(next);};

export function oidcRouter(){
  const client=process.env.LISTWISE_CLIENT_ID,secret=process.env.LISTWISE_CLIENT_SECRET;
  if(!client||!secret||process.env.LISTWISE_ISSUER!==issuer||!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)
    throw Error('Listwise requires an explicit isolated issuer, client and session key');
  const router=Router();
  let jwks:ReturnType<typeof createRemoteJWKSet>|undefined;
  async function discovery(){
    const r=await fetch(issuer+'/.well-known/openid-configuration',{redirect:'error',signal:AbortSignal.timeout(5000)});
    if(!r.ok)throw Error('Issuer discovery unavailable');
    const d=await r.json();
    if(d.issuer!==issuer||[d.authorization_endpoint,d.token_endpoint,d.jwks_uri].some(x=>new URL(x).origin!==new URL(issuer).origin))
      throw Error('Unexpected issuer metadata');
    return d;
  }
  router.use((_req,res,next)=>{res.set('Cache-Control','no-store').set('Referrer-Policy','no-referrer');next();});
  router.get('/ideaflow',route(async (_req,res)=>{
    for(const [k,f] of flows)if(f.until<Date.now())flows.delete(k);
    if(flows.size>=1000){res.sendStatus(429);return;}
    const state=random(),nonce=random(),verifier=random(),d=await discovery();
    flows.set(state,{nonce,verifier,until:Date.now()+600000});
    res.cookie('__Host-listwise-flow',state,{...cookie,maxAge:600000});
    const dest=new URL(d.authorization_endpoint);
    dest.search=new URLSearchParams({client_id:client,scope:'openid profile email',redirect_uri:callback,
      response_type:'code',state,nonce,code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')}).toString();
    res.redirect(dest.toString());
  }));
  router.get('/callback',route(async(req,res)=>{
    const {state,code}=req.query;
    const f=typeof state==='string'?flows.get(state):undefined;
    if(!f||typeof state!=='string'||typeof code!=='string'||f.until<Date.now()||req.cookies['__Host-listwise-flow']!==state){res.sendStatus(400);return;}
    flows.delete(state);res.clearCookie('__Host-listwise-flow',cookie);
    const d=await discovery();
    const response=await fetch(d.token_endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
      headers:{authorization:'Basic '+Buffer.from(client+':'+secret).toString('base64'),'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'authorization_code',code,redirect_uri:callback,code_verifier:f.verifier})});
    if(!response.ok){res.sendStatus(401);return;}
    const tokens=await response.json(),verified=await jwtVerify(tokens.id_token,jwks??=createRemoteJWKSet(new URL(d.jwks_uri)),
      {issuer,audience:client,algorithms:['RS256','ES256','EdDSA']});
    const {sub,nonce,name}=verified.payload;
    if(!sub||nonce!==f.nonce){res.sendStatus(401);return;}
    // A new staging subject cannot claim a historical username by presentation or email.
    const username='id-'+createHash('sha256').update(issuer+'\n'+sub).digest('hex').slice(0,32);
    const q=await database().query(`INSERT INTO listwise.users(username,display_name,sample,created_at,issuer,subject)
      VALUES($1,$2,false,$3,$4,$5) ON CONFLICT(issuer,subject) DO UPDATE SET display_name=excluded.display_name
      RETURNING username,display_name AS "displayName"`,[username,typeof name==='string'?name:'Listwise user',new Date().toISOString(),issuer,sub]);
    res.cookie('__Host-listwise-session',signToken(q.rows[0]),{...cookie,maxAge:604800000});res.redirect('/');
  }));
  router.post('/logout',(req,res)=>{if(req.headers.origin!==base){res.sendStatus(403);return;}res.clearCookie('__Host-listwise-session',cookie);res.sendStatus(204);});
  router.get('/me',optionalAuth,(req,res)=>{res.json({user:req.user??null});});
  // Source sample accounts are intentionally public demo identities. They have no issuer binding.
  router.get('/sample-accounts',route(async(_req,res)=>{const result=await database().query(`SELECT username,display_name AS "displayName",true AS "isSample",created_at AS "createdAt" FROM listwise.users WHERE sample ORDER BY username`);res.json({accounts:result.rows});}));
  router.post('/sample-login',route(async(req,res)=>{
    const q=await database().query('SELECT username,display_name AS "displayName" FROM listwise.users WHERE username=$1 AND sample AND subject IS NULL',[req.body?.username]);
    if(!q.rowCount){res.sendStatus(404);return;}
    res.json({user:q.rows[0],token:signToken(q.rows[0])});
  }));
  return router;
}
