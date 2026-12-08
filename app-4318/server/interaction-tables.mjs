export function createInteractionTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS watch_tracking (
      id INTEGER PRIMARY KEY CHECK (id=1), enabled_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS watch_visits (
      id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, project_name TEXT NOT NULL,
      user_id TEXT NOT NULL, draft_id TEXT NOT NULL, version INTEGER NOT NULL, last_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS watch_visit_merge ON watch_visits(project_id,user_id,draft_id,last_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS watch_project_history ON watch_visits(project_id,last_at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS watch_personal_history ON watch_visits(user_id,last_at DESC,id DESC);
    CREATE TABLE IF NOT EXISTS watch_entries (
      request_key TEXT PRIMARY KEY, visit_id INTEGER NOT NULL REFERENCES watch_visits(id)
    );
    CREATE INDEX IF NOT EXISTS watch_entry_visits ON watch_entries(visit_id);
    CREATE TABLE IF NOT EXISTS watch_comments (
      id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, version INTEGER NOT NULL,
      request_key TEXT NOT NULL, body TEXT, UNIQUE(project_id,request_key)
    );
    CREATE INDEX IF NOT EXISTS watch_comments_by_project ON watch_comments(project_id,id DESC) WHERE body IS NOT NULL;
    CREATE TABLE IF NOT EXISTS watch_comment_deletions (
      comment_id INTEGER PRIMARY KEY, admin_id TEXT NOT NULL, deleted_at INTEGER NOT NULL
    );
  `);
  db.prepare('INSERT OR IGNORE INTO watch_tracking(id,enabled_at) VALUES(1,?)').run(Date.now());
}

export function purgeProjectInteractions(db,ids){
  if(!ids.size)return;
  const statements=[
    'DELETE FROM watch_entries WHERE visit_id IN (SELECT id FROM watch_visits WHERE project_id=?)',
    'DELETE FROM watch_visits WHERE project_id=?',
    'DELETE FROM watch_comment_deletions WHERE comment_id IN (SELECT id FROM watch_comments WHERE project_id=?)',
    'DELETE FROM watch_comments WHERE project_id=?',
  ].map(sql=>db.prepare(sql));
  for(const id of ids)for(const statement of statements)statement.run(id);
}
