import {createHash,randomBytes} from 'node:crypto';
import {Router,type Request,type Response,type NextFunction} from 'express';
import {createRemoteJWKSet,jwtVerify} from 'jose';
import {activeReceipt, boundSession, browserSession, createBrowserSession, forgetBrowserSession, logoutMarker, sessionCookie} from '../utils/browser-session.js';
import {database} from '../utils/list-store.js';
import {optionalAuth,signToken} from '../middleware/auth.js';

// This backend is staging-only until each production principal has an approved binding.
const base='https://listwise.stg.ideaflow.page:9026',issuer='https://id.stg.ideaflow.page:9026/api/auth';
const callback=base+'/api/auth/callback';
const cookie={secure:true,httpOnly:true,sameSite:'lax' as const,path:'/'};
const random=()=>randomBytes(32).toString('base64url');
type Flow={nonce:string,verifier:string,until:number,silent:boolean,next:string};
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
  router.get('/ideaflow',route(async (req,res)=>{
    for(const [k,f] of flows)if(f.until<Date.now())flows.delete(k);
    if(flows.size>=1000){res.sendStatus(429);return;}
    const state=random(),nonce=random(),verifier=random(),d=await discovery();
    const prompt=req.query.prompt==='select_account'?'select_account':req.query.silent==='1'?'none':undefined;
    const next=typeof req.query.next==='string' && /^\/(?!\/)/.test(req.query.next) && !/[\\\x00-\x1f]/.test(req.query.next) && req.query.next.length<512 ? req.query.next : '/';
    flows.set(state,{nonce,verifier,until:Date.now()+600000,silent:prompt==='none',next});
    res.cookie('__Host-listwise-flow',state,{...cookie,maxAge:600000});
    const dest=new URL(d.authorization_endpoint);
    dest.search=new URLSearchParams({client_id:client,scope:'openid profile email',redirect_uri:callback,
      response_type:'code',...(prompt?{prompt}:{}),state,nonce,code_challenge_method:'S256',code_challenge:createHash('sha256').update(verifier).digest('base64url')}).toString();
    res.redirect(dest.toString());
  }));
  router.get('/callback',route(async(req,res)=>{
    const {state,code}=req.query;
    const f=typeof state==='string'?flows.get(state):undefined;
    if(!f||typeof state!=='string'||f.until<Date.now()||req.cookies['__Host-listwise-flow']!==state){res.sendStatus(400);return;}
    flows.delete(state);res.clearCookie('__Host-listwise-flow',cookie);
    if(f.silent && ['login_required','interaction_required','consent_required','account_selection_required'].includes(String(req.query.error))){
      res.cookie('__Host-listwise-hold','1',{...cookie,maxAge:30000}).redirect(f.next);return;
    }
    if(typeof code!=='string'){res.sendStatus(400);return;}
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
    const receipt=tokens.ideaflow_session_receipt;
    if(!boundSession(receipt) && process.env.IDEAFLOW_REQUIRE_SESSION_STATUS==='1'){res.sendStatus(503);return;}
    const key=boundSession(receipt)?await createBrowserSession(q.rows[0].username,receipt,tokens.id_token):signToken(q.rows[0]);
    const old=req.cookies[sessionCookie];if(boundSession(old))await forgetBrowserSession(old);
    res.clearCookie('__Host-listwise-hold',cookie).cookie(sessionCookie,key,{...cookie,maxAge:604800000}).redirect(f.next);
  }));
  router.post(['/logout','/logout/local'],route(async(req,res)=>{
    if(req.headers.origin!==base){res.sendStatus(403);return;}
    const key=req.cookies[sessionCookie], local=req.path.endsWith('/local');
    if(boundSession(key)){
      if(req.get('x-listwise-session')!==logoutMarker(key)){res.sendStatus(409);return;}
      const stored=await browserSession(key);
      if(!local && stored && await activeReceipt(stored.receipt)){
        const target=new URL((await discovery()).end_session_endpoint);
        if(target.origin!==new URL(issuer).origin)throw Error('Unexpected logout endpoint');
        target.searchParams.set('client_id',client);
        target.searchParams.set('id_token_hint',stored.hint);
        const response=await fetch(target,{redirect:'manual',signal:AbortSignal.timeout(5000)});
        await response.body?.cancel();
        if(!response.ok || await activeReceipt(stored.receipt)){res.sendStatus(502);return;}
      }
      await forgetBrowserSession(key);
    }else if(key && !local && process.env.IDEAFLOW_REQUIRE_SESSION_STATUS==='1'){
      res.status(409).json({error:'Sign in again to coordinate sign-out with Ideaflow ID.'});return;
    }
    res.clearCookie(sessionCookie,cookie).cookie('__Host-listwise-hold','1',{...cookie,maxAge:local?86400000:30000}).sendStatus(204);
  }));
  router.get('/me',optionalAuth,(req,res)=>{
    const key=req.cookies[sessionCookie];
    res.json({user:req.user??null,logoutMarker:req.user && !req.headers.authorization && boundSession(key)?logoutMarker(key):undefined,
      autoSignIn:process.env.IDEAFLOW_AUTO_SIGNIN==='1' && !req.cookies['__Host-listwise-hold']});
  });
  // Source sample accounts are intentionally public demo identities. They have no issuer binding.
  router.get('/sample-accounts',route(async(_req,res)=>{const result=await database().query(`SELECT username,display_name AS "displayName",true AS "isSample",created_at AS "createdAt" FROM listwise.users WHERE sample ORDER BY username`);res.json({accounts:result.rows});}));
  router.post('/sample-login',route(async(req,res)=>{
    const q=await database().query('SELECT username,display_name AS "displayName" FROM listwise.users WHERE username=$1 AND sample AND subject IS NULL',[req.body?.username]);
    if(!q.rowCount){res.sendStatus(404);return;}
    res.json({user:q.rows[0],token:signToken(q.rows[0])});
  }));
  return router;
}
