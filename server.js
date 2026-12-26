require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { db, initDB } = require('./database/database');
const { evaluateSubmission } = require('./services/judge0Service');
const { calculateScore } = require('./services/scoringService');

initDB();

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CORS_ORIGIN || '*', credentials: true }
});

app.use(cors({ origin: process.env.CORS_ORIGIN || '*', credentials: true }));
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, maxAge: 24 * 60 * 60 * 1000 }
}));

// Track online participants via socket
const onlineParticipants = new Map(); // socket.id -> participant_id

function getLeaderboard(callback) {
  const query = `
    SELECT 
      p.participant_id,
      p.name,
      COALESCE(SUM(s.total_marks), 0) AS total_score,
      COUNT(s.id) AS questions_completed,
      COALESCE(SUM(s.passed_cases), 0) AS total_passed,
      COALESCE(SUM(s.total_cases), 0) AS total_cases,
      COALESCE(SUM(s.time_taken_seconds), 0) AS total_time
    FROM Participants p
    LEFT JOIN Submissions s ON p.participant_id = s.participant_id
    GROUP BY p.participant_id
    ORDER BY total_score DESC, total_time ASC
  `;
  db.all(query, [], (err, rows) => {
    if (err) return callback(err, []);
    const ranked = rows.map((row, index) => ({
      rank: index + 1,
      ...row,
      total_score: Number(row.total_score.toFixed(2)),
      total_time: Number(row.total_time.toFixed(2)),
      online: Array.from(onlineParticipants.values()).includes(row.participant_id)
    }));
    callback(null, ranked);
  });
}

function broadcastLeaderboard() {
  getLeaderboard((err, board) => {
    if (!err) io.emit('leaderboard_update', board);
  });
}

function broadcastCompetitionState() {
  db.get(`SELECT * FROM Competition WHERE id = 1`, [], (err, comp) => {
    if (err || !comp) return;
    db.get(`SELECT COUNT(*) AS count FROM Participants`, [], (err2, pCount) => {
      const payload = { ...comp, participant_count: pCount?.count || 0, server_time: Date.now() };
      if (comp.current_question_id) {
        db.get(
          `SELECT id, title, description, language_id, buggy_code, duration_seconds, max_marks FROM Questions WHERE id = ?`,
          [comp.current_question_id],
          (err3, q) => {
            payload.question = q || null;
            io.emit('competition_state', payload);
          }
        );
      } else {
        io.emit('competition_state', payload);
      }
    });
  });
}

// Middleware for Admin routes
function requireAdmin(req, res, next) {
  if (req.session && req.session.isAdmin) return next();
  res.status(401).json({ error: 'Unauthorized' });
}

// --- STUDENT ROUTES ---
app.post('/api/register', (req, res) => {
  const name = (req.body.name || '').trim();
  if (!name || name.length < 2) {
    return res.status(400).json({ error: 'Please enter a valid name.' });
  }
  const participantId = 'DBG-' + crypto.randomBytes(3).toString('hex').toUpperCase();
  db.run(
    `INSERT INTO Participants (participant_id, name) VALUES (?, ?)`,
    [participantId, name],
    function (err) {
      if (err) {
        return res.status(409).json({ error: 'That name is already registered.' });
      }
      broadcastCompetitionState();
      broadcastLeaderboard();
      res.json({ participant_id: participantId, name });
    }
  );
});

app.get('/api/competition/state', (req, res) => {
  db.get(`SELECT * FROM Competition WHERE id = 1`, [], (err, comp) => {
    if (err) return res.status(500).json({ error: err.message });
    db.get(`SELECT COUNT(*) AS count FROM Participants`, [], (e2, pCount) => {
      db.get(`SELECT COUNT(*) AS total_questions FROM Questions`, [], (e3, qCount) => {
        const result = {
          ...comp,
          participant_count: pCount?.count || 0,
          total_questions: qCount?.total_questions || 0,
          server_time: Date.now()
        };
        if (comp.current_question_id) {
          db.get(
            `SELECT id, title, description, language_id, buggy_code, duration_seconds, max_marks FROM Questions WHERE id = ?`,
            [comp.current_question_id],
            (e4, q) => {
              result.question = q || null;
              res.json(result);
            }
          );
        } else {
          res.json(result);
        }
      });
    });
  });
});

app.post('/api/submit', (req, res) => {
  const { participant_id, question_id, code } = req.body;
  const submittedAt = Date.now();

  if (!participant_id || !question_id || typeof code !== 'string') {
    return res.status(400).json({ error: 'Invalid submission payload.' });
  }

  db.get(`SELECT * FROM Competition WHERE id = 1`, [], (err, comp) => {
    if (err || !comp || comp.status !== 'live' || comp.current_question_id !== Number(question_id)) {
      return res.status(400).json({ error: 'Submissions are closed for this question.' });
    }
    if (submittedAt > comp.question_deadline) {
      return res.status(400).json({ error: 'Deadline has passed! Submission rejected.' });
    }

    db.get(
      `SELECT id FROM Submissions WHERE participant_id = ? AND question_id = ?`,
      [participant_id, question_id],
      (err2, existing) => {
        if (existing) {
          return res.status(409).json({ error: 'You have already submitted for this question.' });
        }

        db.all(`SELECT input, expected_output FROM TestCases WHERE question_id = ?`, [question_id], async (err3, testCases) => {
          if (err3 || !testCases.length) {
            return res.status(500).json({ error: 'Test cases not found.' });
          }

          const evalResult = await evaluateSubmission(code, 71, testCases);
          const score = calculateScore({
            passedCases: evalResult.passedCount,
            totalCases: evalResult.totalCases,
            startTime: comp.question_start_time,
            deadline: comp.question_deadline,
            submittedAt
          });

          db.run(
            `INSERT INTO Submissions 
            (participant_id, question_id, code, passed_cases, total_cases, status, correctness_marks, speed_bonus, total_marks, time_taken_seconds, submitted_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              participant_id, question_id, code,
              evalResult.passedCount, evalResult.totalCases, evalResult.status,
              score.correctnessMarks, score.speedBonus, score.totalMarks,
              score.timeTakenSeconds, submittedAt
            ],
            function (err4) {
              if (err4) return res.status(500).json({ error: 'Failed to save submission.' });
              broadcastLeaderboard();
              res.json({
                status: evalResult.status,
                passed: evalResult.passedCount,
                total: evalResult.totalCases,
                ...score
              });
            }
          );
        });
      }
    );
  });
});

app.get('/api/leaderboard', (req, res) => {
  getLeaderboard((err, board) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(board);
  });
});

// --- ADMIN ROUTES ---
app.post('/api/admin/login', (req, res) => {
  const { username, password } = req.body;
  db.get(`SELECT * FROM Admins WHERE username = ?`, [username], (err, admin) => {
    if (err || !admin || !bcrypt.compareSync(password, admin.password_hash)) {
      return res.status(401).json({ error: 'Invalid credentials.' });
    }
    req.session.isAdmin = true;
    res.json({ success: true });
  });
});

app.post('/api/admin/logout', (req, res) => {
  req.session.destroy();
  res.json({ success: true });
});

app.post('/api/admin/load-sample-questions', requireAdmin, (req, res) => {
  const samplePath = path.join(__dirname, 'data', 'sampleQuestions.json');
  const questions = JSON.parse(fs.readFileSync(samplePath, 'utf8'));
  questions.forEach((q) => {
    db.run(
      `INSERT INTO Questions (title, description, language_id, buggy_code, duration_seconds, max_marks) VALUES (?, ?, ?, ?, ?, ?)`,
      [q.title, q.description, q.language_id || 71, q.buggy_code, q.duration_seconds || 300, q.max_marks || 100],
      function (err) {
        if (!err && q.test_cases) {
          const qId = this.lastID;
          q.test_cases.forEach((tc) => {
            db.run(`INSERT INTO TestCases (question_id, input, expected_output) VALUES (?, ?, ?)`, [qId, tc.input, tc.expected_output]);
          });
        }
      }
    );
  });
  res.json({ success: true, count: questions.length });
});

app.get('/api/admin/questions', requireAdmin, (req, res) => {
  db.all(`SELECT * FROM Questions ORDER BY id ASC`, [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

app.post('/api/admin/questions', requireAdmin, (req, res) => {
  const { title, description, buggy_code, duration_seconds, max_marks, test_cases } = req.body;
  db.run(
    `INSERT INTO Questions (title, description, language_id, buggy_code, duration_seconds, max_marks) VALUES (?, ?, 71, ?, ?, ?)`,
    [title, description, buggy_code, duration_seconds || 300, max_marks || 100],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      const qId = this.lastID;
      if (Array.isArray(test_cases)) {
        test_cases.forEach((tc) => {
          db.run(`INSERT INTO TestCases (question_id, input, expected_output) VALUES (?, ?, ?)`, [qId, tc.input, tc.expected_output]);
        });
      }
      res.json({ success: true, id: qId });
    }
  );
});

app.post('/api/admin/start-question/:id', requireAdmin, (req, res) => {
  const qId = Number(req.params.id);
  db.get(`SELECT duration_seconds FROM Questions WHERE id = ?`, [qId], (err, q) => {
    if (err || !q) return res.status(404).json({ error: 'Question not found.' });
    const now = Date.now();
    const deadline = now + q.duration_seconds * 1000;
    db.run(
      `UPDATE Competition SET status = 'live', current_question_id = ?, question_start_time = ?, question_deadline = ? WHERE id = 1`,
      [qId, now, deadline],
      () => {
        broadcastCompetitionState();
        res.json({ success: true, deadline });
      }
    );
  });
});

app.post('/api/admin/end-question', requireAdmin, (req, res) => {
  db.run(
    `UPDATE Competition SET status = 'between_questions' WHERE id = 1`,
    [],
    () => {
      broadcastCompetitionState();
      res.json({ success: true });
    }
  );
});

app.post('/api/admin/end-competition', requireAdmin, (req, res) => {
  db.run(
    `UPDATE Competition SET status = 'completed', current_question_id = NULL WHERE id = 1`,
    [],
    () => {
      broadcastCompetitionState();
      res.json({ success: true });
    }
  );
});

app.get('/api/admin/export-csv', requireAdmin, (req, res) => {
  getLeaderboard((err, board) => {
    if (err) return res.status(500).json({ error: err.message });
    let csv = 'Rank,Participant ID,Name,Total Score,Questions Completed,Passed Cases,Total Cases,Total Time (s)\n';
    board.forEach((r) => {
      csv += `${r.rank},${r.participant_id},"${r.name}",${r.total_score},${r.questions_completed},${r.total_passed},${r.total_cases},${r.total_time}\n`;
    });
    res.header('Content-Type', 'text/csv');
    res.attachment('debugging-competition-results.csv');
    res.send(csv);
  });
});

// --- SOCKET.IO ---
io.on('connection', (socket) => {
  socket.on('identify', (participantId) => {
    onlineParticipants.set(socket.id, participantId);
    broadcastLeaderboard();
  });

  socket.on('disconnect', () => {
    onlineParticipants.delete(socket.id);
    broadcastLeaderboard();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));