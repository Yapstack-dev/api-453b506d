const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const { createClient } = require('redis');

const app = express();
app.use(cors());
app.use(express.json());

const STATUSES = ['To Do', 'In Progress', 'Done'];
const CACHE_KEY = 'tasks:board';
let dbReady = false;
let redisReady = false;
let pool = null;
let redis = null;

function isReady() {
  return dbReady && redisReady;
}

async function connectDb() {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    let p;
    try {
      p = new Pool({ connectionString: process.env.DATABASE_URL });
      p.on('error', () => {});
      await p.query(
        'CREATE TABLE IF NOT EXISTS tasks (' +
          'id SERIAL PRIMARY KEY,' +
          'title TEXT NOT NULL,' +
          'assignee TEXT,' +
          'due_date DATE,' +
          "status TEXT NOT NULL DEFAULT 'To Do')"
      );
      pool = p;
      dbReady = true;
      console.log('database ready');
      return;
    } catch (e) {
      console.error('db connect failed: ' + e.message);
      if (p) p.end().catch(() => {});
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  console.error('gave up connecting to database');
}

async function connectRedis() {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    let c;
    try {
      c = createClient({
        url: process.env.REDIS_URL,
        socket: { reconnectStrategy: (n) => Math.min(n * 200, 2000) }
      });
      c.on('error', (e) => console.error('redis error: ' + e.message));
      c.on('end', () => { if (redis === c) redisReady = false; });
      c.on('ready', () => { if (redis === c) redisReady = true; });
      await c.connect();
      redis = c;
      redisReady = true;
      console.log('redis ready');
      return;
    } catch (e) {
      console.error('redis connect failed: ' + e.message);
      if (c) c.disconnect().catch(() => {});
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  console.error('gave up connecting to redis');
}

const COLS = "id, title, assignee, to_char(due_date, 'YYYY-MM-DD') AS due_date, status";

function needDb(req, res, next) {
  if (!isReady()) return res.status(503).json({ error: 'service not ready' });
  next();
}

async function invalidate() {
  try {
    await redis.del(CACHE_KEY);
  } catch (e) {
    console.error('cache invalidate failed: ' + e.message);
  }
}

function validDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return !isNaN(d) && d.toISOString().slice(0, 10) === v;
}

function validate(body, partial) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'body must be a JSON object';
  const out = {};
  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || !body.title.trim()) return 'title must be a non-empty string';
    out.title = body.title.trim();
  } else if (!partial) return 'title is required';
  if (body.assignee !== undefined) {
    if (body.assignee !== null && typeof body.assignee !== 'string') return 'assignee must be a string or null';
    out.assignee = body.assignee;
  }
  if (body.due_date !== undefined) {
    if (body.due_date !== null && !validDate(body.due_date)) return 'due_date must be YYYY-MM-DD or null';
    out.due_date = body.due_date;
  }
  if (body.status !== undefined) {
    if (!STATUSES.includes(body.status)) return 'status must be one of: ' + STATUSES.join(', ');
    out.status = body.status;
  }
  if (partial && Object.keys(out).length === 0) return 'no updatable fields provided';
  return { value: out };
}

function parseId(s) {
  return /^\d{1,9}$/.test(s) ? parseInt(s, 10) : null;
}

app.get('/health', (req, res) => {
  if (isReady()) return res.json({ ok: true });
  res.status(503).json({ ok: false });
});

app.get('/', (req, res) => {
  res.json({
    service: 'api',
    description: 'Task tracker backed by Postgres with a Redis cached board',
    endpoints: [
      'GET /health',
      'GET /tasks',
      'POST /tasks',
      'GET /tasks/{id}',
      'PATCH /tasks/{id}'
    ]
  });
});

app.get('/tasks', needDb, async (req, res) => {
  try {
    try {
      const cached = await redis.get(CACHE_KEY);
      if (cached) return res.json(JSON.parse(cached));
    } catch (e) {
      console.error('cache read failed: ' + e.message);
    }
    const r = await pool.query('SELECT ' + COLS + ' FROM tasks ORDER BY id');
    try {
      await redis.set(CACHE_KEY, JSON.stringify(r.rows));
    } catch (e) {
      console.error('cache write failed: ' + e.message);
    }
    res.json(r.rows);
  } catch (e) {
    res.status(500).json({ error: 'internal error' });
  }
});

app.post('/tasks', needDb, async (req, res) => {
  const v = validate(req.body, false);
  if (typeof v === 'string') return res.status(400).json({ error: v });
  const t = v.value;
  try {
    const r = await pool.query(
      'INSERT INTO tasks (title, assignee, due_date, status) VALUES ($1, $2, $3, $4) RETURNING ' + COLS,
      [t.title, t.assignee === undefined ? null : t.assignee, t.due_date === undefined ? null : t.due_date, t.status || 'To Do']
    );
    await invalidate();
    res.status(201).json(r.rows[0]);
  } catch (e) {
    res.status(500).json({ error: 'internal error' });
  }
});

app.get('/tasks/:id', needDb, async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: 'invalid id' });
  try {
    const r = await pool.query('SELECT ' + COLS + ' FROM tasks WHERE id = $1', [id]);
    if (!r.rows.length) return res.status(404).json({ error: 'task not found' });
    res.json(r.rows[0]);
  } catch (e) {
    res.status(500).json({ error: 'internal error' });
  }
});

app.patch('/tasks/:id', needDb, async (req, res) => {
  const id = parseId(req.params.id);
  if (id === null) return res.status(400).json({ error: 'invalid id' });
  const v = validate(req.body, true);
  if (typeof v === 'string') return res.status(400).json({ error: v });
  const sets = [];
  const vals = [];
  for (const k of ['title', 'assignee', 'due_date', 'status']) {
    if (v.value[k] !== undefined) {
      vals.push(v.value[k]);
      sets.push(k + ' = $' + vals.length);
    }
  }
  vals.push(id);
  try {
    const r = await pool.query(
      'UPDATE tasks SET ' + sets.join(', ') + ' WHERE id = $' + vals.length + ' RETURNING ' + COLS,
      vals
    );
    if (!r.rows.length) return res.status(404).json({ error: 'task not found' });
    await invalidate();
    res.json(r.rows[0]);
  } catch (e) {
    res.status(500).json({ error: 'internal error' });
  }
});

app.use((err, req, res, next) => {
  if (err && err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
  res.status(500).json({ error: 'internal error' });
});

const port = process.env.PORT || 3000;
app.listen(port, '0.0.0.0', () => console.log('listening on ' + port));
connectDb();
connectRedis();
