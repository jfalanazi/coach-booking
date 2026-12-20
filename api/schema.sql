-- Database schema. Run once: npx wrangler d1 execute coach-booking --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS clients (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT NOT NULL UNIQUE, token TEXT NOT NULL UNIQUE, lang TEXT DEFAULT 'ar', gym TEXT, area TEXT, consent_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS packages (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, plan INTEGER NOT NULL, sessions_total INTEGER NOT NULL, price INTEGER NOT NULL, valid_days INTEGER NOT NULL, start_date TEXT, expires_on TEXT, paid INTEGER DEFAULT 0, pay_method TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, package_id INTEGER NOT NULL, gym TEXT NOT NULL, slots TEXT NOT NULL, proposal TEXT, status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, updated_at TEXT);
CREATE TABLE IF NOT EXISTS sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, package_id INTEGER NOT NULL, client_id INTEGER NOT NULL, starts_at TEXT NOT NULL, gym TEXT NOT NULL, area TEXT, status TEXT NOT NULL DEFAULT 'scheduled', updated_at TEXT);
CREATE INDEX IF NOT EXISTS idx_sessions_start ON sessions(starts_at);
CREATE INDEX IF NOT EXISTS idx_sessions_pkg ON sessions(package_id);
CREATE INDEX IF NOT EXISTS idx_requests_status ON requests(status);
