import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';
import path from 'path';
import { fileURLToPath } from 'url';
import { listsRouter } from './routes/lists.js';
import {postgresMode} from './utils/list-store.js';
import {oidcRouter} from './routes/oidc.js';
import { authRouter } from './routes/auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = parseInt(process.env.PORT || '3100');

if (!postgresMode) app.use(cors());
app.use(express.json());
app.use(cookieParser());
if (!postgresMode) app.use(morgan('tiny'));

// API routes
app.use('/api/auth', postgresMode ? oidcRouter() : authRouter);
app.use('/api/lists', listsRouter);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Serve static frontend in production
const clientDist = path.join(__dirname, '..', 'client', 'dist');
app.use(express.static(clientDist));

// SPA fallback
app.get('*', (_req, res) => {
  res.sendFile(path.join(clientDist, 'index.html'));
});

app.listen(PORT, () => {
  console.log(`Listwise running on http://localhost:${PORT}`);
});
