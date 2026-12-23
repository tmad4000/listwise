import { Router,type Request,type Response,type NextFunction } from 'express';
import { nanoid } from 'nanoid';
import * as store from '../utils/list-store.js';
import { type ListMeta } from '../utils/frontmatter.js';
import { slugify } from '../utils/slugify.js';
import { optionalAuth, requireAuth, signEditToken, verifyEditToken } from '../middleware/auth.js';

export const listsRouter = Router();
const route = (handler:(req:Request,res:Response)=>Promise<void>) =>
  (req:Request,res:Response,next:NextFunction)=>{void handler(req,res).catch(next);};

// Browse all public lists (+ own private lists if logged in)
listsRouter.get('/', optionalAuth, route(async (req, res) => {
  const { category, tag, user, q } = req.query;
  const lists = await store.browse({
    category: category as string,
    tag: tag as string,
    user: user as string,
    q: q as string,
    viewer: req.user?.username,
  });
  res.json({ lists });
}));

// Get categories
listsRouter.get('/categories', route(async (_req, res) => {
  res.json({ categories: await store.categories() });
}));

// Get single list
listsRouter.get('/:owner/:slug', optionalAuth, route(async (req, res) => {
  const owner = req.params.owner as string;
  const slug = req.params.slug as string;
  const list = await store.get(owner, slug);
  if (!list) {
    res.status(404).json({ error: 'List not found' });
    return;
  }
  // Private lists only visible to the owner
  if (list.meta.visibility === 'private' && req.user?.username !== owner) {
    res.status(404).json({ error: 'List not found' });
    return;
  }
  res.json(list);
}));

// Create list
listsRouter.post('/', optionalAuth, route(async (req, res) => {
  const { title, description, category, tags, content, visibility } = req.body;

  if (!title || !content) {
    res.status(400).json({ error: 'title and content are required' });
    return;
  }

  const owner = req.user?.username || '_anonymous';
  const slug = req.user ? slugify(title) : nanoid(8);

  let finalSlug = slug;

  const now = new Date().toISOString();
  const meta: ListMeta = {
    title,
    description: description || '',
    category: category || 'uncategorized',
    tags: tags || [],
    created: now,
    updated: now,
    visibility: visibility || 'public',
  };

  if (!['public','unlisted','private'].includes(meta.visibility)) {
    res.status(400).json({error:'Invalid visibility'});return;
  }
  while (!await store.create(owner, finalSlug, meta, content)) finalSlug = slug+'-'+nanoid(8);

  const response: Record<string, unknown> = {
    owner,
    slug: finalSlug,
    meta,
  };

  // For anonymous lists, return an edit token
  if (!req.user) {
    response.editToken = signEditToken(owner, finalSlug);
  }

  res.status(201).json(response);
}));

// Update list
listsRouter.put('/:owner/:slug', optionalAuth, route(async (req, res) => {
  const owner = req.params.owner as string;
  const slug = req.params.slug as string;
  const existing = await store.get(owner, slug);

  if (!existing) {
    res.status(404).json({ error: 'List not found' });
    return;
  }

  // Check authorization
  const isOwner = req.user?.username === owner;
  const editToken = req.headers['x-edit-token'] as string;
  const tokenValid = editToken ? verifyEditToken(editToken) : null;
  const hasEditAccess = tokenValid && tokenValid.owner === owner && tokenValid.slug === slug;

  if (!isOwner && !hasEditAccess) {
    res.status(403).json({ error: 'Not authorized to edit this list' });
    return;
  }

  const { title, description, category, tags, content, visibility } = req.body;

  if (visibility != null && !['public','unlisted','private'].includes(visibility)) {
    res.status(400).json({error:'Invalid visibility'});return;
  }
  const patch: Partial<ListMeta> = Object.fromEntries(Object.entries({title,description,category,tags,visibility}).filter(([,v])=>v!=null));
  patch.updated=new Date().toISOString();
  const meta=await store.update(owner,slug,patch,content);
  if(!meta){res.status(404).json({error:'List not found'});return;}
  res.json({ owner, slug, meta });
}));

// Delete list
listsRouter.delete('/:owner/:slug', requireAuth, route(async (req, res) => {
  const owner = req.params.owner as string;
  const slug = req.params.slug as string;

  if (req.user!.username !== owner) {
    res.status(403).json({ error: 'Not authorized to delete this list' });
    return;
  }

  if (!await store.remove(owner, slug)) {
    res.status(404).json({ error: 'List not found' });
    return;
  }

  res.json({ deleted: true });
}));
