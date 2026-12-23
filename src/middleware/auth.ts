import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import {activeReceipt, boundSession, browserSession, forgetBrowserSession, sessionCookie} from '../utils/browser-session.js';
import {database} from '../utils/list-store.js';

const JWT_SECRET = process.env.JWT_SECRET || 'listwise-dev-secret';

export interface AuthPayload {
  username: string;
  displayName: string;
}

export interface EditTokenPayload {
  owner: string;
  slug: string;
  type: 'edit-token';
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

export function signToken(payload: AuthPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
}

export function signEditToken(owner: string, slug: string): string {
  const payload: EditTokenPayload = { owner, slug, type: 'edit-token' };
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '30d' });
}

export function verifyEditToken(token: string): EditTokenPayload | null {
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as EditTokenPayload;
    if (decoded.type !== 'edit-token') return null;
    return decoded;
  } catch {
    return null;
  }
}

export async function optionalAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  let authHeader = req.headers.authorization;
  if (!authHeader && process.env.LISTWISE_STORE==='postgres' && req.cookies?.['__Host-listwise-session']) {
    if (!['GET','HEAD','OPTIONS'].includes(req.method) && req.headers.origin!=='https://listwise.stg.ideaflow.page:9026') {
      res.sendStatus(403);return;
    }
    const key = req.cookies[sessionCookie];
    if (boundSession(key)) {
      try {
        const session = await browserSession(key);
        if (session && await activeReceipt(session.receipt)) req.user = session.user;
        else if (session) await forgetBrowserSession(key);
      } catch {
        res.sendStatus(503);return;
      }
      next();return;
    }
    if (process.env.IDEAFLOW_REQUIRE_SESSION_STATUS === '1') {next();return;}
    authHeader='Bearer '+key;
  }
  if (!authHeader?.startsWith('Bearer ')) {
    next();
    return;
  }
  try {
    const token = authHeader.slice(7);
    const decoded = jwt.verify(token, JWT_SECRET) as AuthPayload;
    if (decoded.username) {
      if (process.env.LISTWISE_STORE==='postgres' && process.env.IDEAFLOW_REQUIRE_SESSION_STATUS==='1') {
        const {rowCount}=await database().query('SELECT 1 FROM listwise.users WHERE username=$1 AND sample AND subject IS NULL',[decoded.username]);
        if (!rowCount) {next();return;}
      }
      req.user = decoded;
    }
  } catch {
    // invalid token, continue without auth
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  optionalAuth(req, res, () => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    next();
  });
}
