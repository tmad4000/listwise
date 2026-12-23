import {createHash, randomBytes} from 'node:crypto';
import {CompactEncrypt, compactDecrypt} from 'jose';
import {database} from './list-store.js';

export const sessionCookie = '__Host-listwise-session';
export const boundSession = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const logoutMarker = (key: string) => hash('listwise-logout:' + key);
const encryptionKey = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) throw Error('Missing session encryption key');
  return createHash('sha256').update('listwise-oidc-session:').update(secret).digest();
};

export async function createBrowserSession(username: string, receipt: string, hint: string) {
  const key = randomBytes(32).toString('base64url'), id = hash(key);
  const payload = new TextEncoder().encode(JSON.stringify({id, receipt, hint}));
  const sealed = await new CompactEncrypt(payload).setProtectedHeader({alg:'dir', enc:'A256GCM'}).encrypt(encryptionKey());
  await database().query("INSERT INTO listwise.browser_sessions (id,username,binding,expires_at) VALUES ($1,$2,$3,now()+interval '7 days')",[id,username,sealed]);
  return key;
}

export async function browserSession(key: string) {
  const id = hash(key);
  const {rows} = await database().query('SELECT s.binding,u.username,u.display_name AS "displayName" FROM listwise.browser_sessions s JOIN listwise.users u USING (username) WHERE s.id=$1 AND s.expires_at>now()',[id]);
  if (!rows.length) return null;
  const {plaintext} = await compactDecrypt(rows[0].binding,encryptionKey(),{keyManagementAlgorithms:['dir'],contentEncryptionAlgorithms:['A256GCM']});
  const binding = JSON.parse(new TextDecoder().decode(plaintext));
  if (binding.id !== id || !boundSession(binding.receipt) || typeof binding.hint !== 'string') throw Error('Invalid session binding');
  return {user:{username:String(rows[0].username),displayName:String(rows[0].displayName)},receipt:binding.receipt as string,hint:binding.hint as string};
}

export async function activeReceipt(receipt: string) {
  const response = await fetch(process.env.LISTWISE_ISSUER + '/oauth2/session-status', {
    method:'POST', redirect:'error', signal:AbortSignal.timeout(3500),
    headers:{'content-type':'application/json'}, body:JSON.stringify({receipt, client_id:process.env.LISTWISE_CLIENT_ID})
  });
  if (!response.ok) throw Error('Issuer session check unavailable');
  const {active} = await response.json();
  if (typeof active !== 'boolean') throw Error('Invalid issuer session response');
  return active;
}

export async function forgetBrowserSession(key: string) {
  await database().query('DELETE FROM listwise.browser_sessions WHERE id=$1',[hash(key)]);
}
