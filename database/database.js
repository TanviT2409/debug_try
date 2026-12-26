const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcryptjs');
const path = require('path');

const dbPath = path.join(__dirname, 'competition.db');
const db = new sqlite3.Database(dbPath);

function initDB() {
  db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS Admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS Participants (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      participant_id TEXT UNIQUE NOT NULL,
      name TEXT UNIQUE NOT NULL,
      registered_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS Questions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      language_id INTEGER DEFAULT 71,
      buggy_code TEXT NOT NULL,
      duration_seconds INTEGER DEFAULT 300,
      max_marks INTEGER DEFAULT 100
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS TestCases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question_id INTEGER NOT NULL,
      input TEXT NOT NULL,
      expected_output TEXT NOT NULL,
      FOREIGN KEY (question_id) REFERENCES Questions(id) ON DELETE CASCADE
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS Competition (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      name TEXT DEFAULT 'College Debugging Championship',
      status TEXT DEFAULT 'waiting', -- waiting, live, between_questions, completed
      current_question_id INTEGER,
      question_start_time INTEGER, -- Unix ms
      question_deadline INTEGER    -- Unix ms
    )`);

    db.run(`CREATE TABLE IF NOT EXISTS Submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      participant_id TEXT NOT NULL,
      question_id INTEGER NOT NULL,
      code TEXT NOT NULL,
      passed_cases INTEGER DEFAULT 0,
      total_cases INTEGER DEFAULT 0,
      status TEXT,
      correctness_marks REAL DEFAULT 0,
      speed_bonus REAL DEFAULT 0,
      total_marks REAL DEFAULT 0,
      time_taken_seconds REAL DEFAULT 0,
      submitted_at INTEGER NOT NULL,
      UNIQUE(participant_id, question_id)
    )`);

    // Initialize single competition row
    db.run(`INSERT OR IGNORE INTO Competition (id, status) VALUES (1, 'waiting')`);

    // Seed default admin
    const adminUser = process.env.ADMIN_USERNAME || 'admin';
    const adminPass = process.env.ADMIN_PASSWORD || 'admin123';
    const hash = bcrypt.hashSync(adminPass, 10);
    db.run(
      `INSERT OR IGNORE INTO Admins (username, password_hash) VALUES (?, ?)`,
      [adminUser, hash]
    );
  });
}

module.exports = { db, initDB };