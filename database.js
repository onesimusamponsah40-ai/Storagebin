const sqlite3 = require('sqlite3').verbose();

// Docker sets DB_PATH to a folder outside the container; otherwise use the normal file
const db = new sqlite3.Database(process.env.DB_PATH || 'storagebin.db');

// serialize = run these one at a time, in order
db.serialize(() => {

db.run(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    recovery_hash TEXT NOT NULL
  )
`);

db.run(`
  CREATE TABLE IF NOT EXISTS folders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    section TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id) REFERENCES users(id)
  )
`);

db.run(`
  CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    folder_id INTEGER NOT NULL,
    deleted INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (folder_id) REFERENCES folders(id)
  )
`);

// "Migration": add the deleted column to a folders table made before it existed.
// If the column is already there, SQLite gives an error, and we just ignore it.
db.run('ALTER TABLE folders ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0', () => {});

// Migrations for email password reset (each is ignored if the column already exists)
db.run('ALTER TABLE users ADD COLUMN email TEXT', () => {});
db.run('ALTER TABLE users ADD COLUMN reset_hash TEXT', () => {});
db.run('ALTER TABLE users ADD COLUMN reset_expires INTEGER', () => {});
db.run('ALTER TABLE users ADD COLUMN reset_attempts INTEGER NOT NULL DEFAULT 0', () => {});

// Migrations for email verification
db.run('ALTER TABLE users ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0', () => {});
db.run('ALTER TABLE users ADD COLUMN verify_hash TEXT', () => {});
db.run('ALTER TABLE users ADD COLUMN verify_expires INTEGER', () => {});
db.run('ALTER TABLE users ADD COLUMN verify_attempts INTEGER NOT NULL DEFAULT 0', () => {});

// No two accounts can use the same email (empty emails are still allowed for old accounts)
db.run('CREATE UNIQUE INDEX IF NOT EXISTS users_email ON users(email)', () => {});
});

module.exports = db;