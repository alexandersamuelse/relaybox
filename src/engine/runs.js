const db = require('../db');

function recordRun(automation, status, summary) {
  db.prepare('INSERT INTO runs (automation_id, user_id, status, summary, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(automation.id, automation.user_id, status, String(summary).slice(0, 500), Date.now());
}

module.exports = { recordRun };
