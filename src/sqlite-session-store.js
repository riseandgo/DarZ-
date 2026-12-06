"use strict";

const Database = require("better-sqlite3");
const path = require("node:path");

function createSqliteSessionStore(session, filename) {
  if (!session || typeof session.Store !== "function") {
    throw new TypeError("An express-session module is required.");
  }
  if (!filename) throw new TypeError("A SQLite session database path is required.");

  class SqliteSessionStore extends session.Store {
    constructor() {
      super();
      this.db = new Database(path.resolve(filename));
      this.db.pragma("journal_mode = WAL");
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS darz_sessions (
          sid TEXT PRIMARY KEY,
          sess TEXT NOT NULL,
          expire INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS darz_sessions_expire_idx ON darz_sessions(expire);
      `);
      this.getStatement = this.db.prepare("SELECT sess FROM darz_sessions WHERE sid = ? AND expire > ?");
      this.setStatement = this.db.prepare("INSERT INTO darz_sessions (sid, sess, expire) VALUES (?, ?, ?) ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expire = excluded.expire");
      this.destroyStatement = this.db.prepare("DELETE FROM darz_sessions WHERE sid = ?");
      this.touchStatement = this.db.prepare("UPDATE darz_sessions SET expire = ? WHERE sid = ?");
      this.pruneStatement = this.db.prepare("DELETE FROM darz_sessions WHERE expire <= ?");
    }

    get(sid, callback) {
      try {
        const row = this.getStatement.get(sid, Date.now());
        callback(null, row ? JSON.parse(row.sess) : null);
      } catch (error) { callback(error); }
    }

    set(sid, sess, callback = () => {}) {
      try {
        const expires = sess?.cookie?.expires ? new Date(sess.cookie.expires).getTime()
          : Date.now() + (Number(sess?.cookie?.maxAge) || 86400000);
        this.setStatement.run(sid, JSON.stringify(sess), expires);
        this.pruneStatement.run(Date.now());
        callback(null);
      } catch (error) { callback(error); }
    }

    destroy(sid, callback = () => {}) {
      try { this.destroyStatement.run(sid); callback(null); }
      catch (error) { callback(error); }
    }

    touch(sid, sess, callback = () => {}) {
      try {
        const expires = sess?.cookie?.expires ? new Date(sess.cookie.expires).getTime()
          : Date.now() + (Number(sess?.cookie?.maxAge) || 86400000);
        this.touchStatement.run(expires, sid);
        callback(null);
      } catch (error) { callback(error); }
    }

    length(callback) {
      try {
        const row = this.db.prepare("SELECT COUNT(*) AS count FROM darz_sessions WHERE expire > ?").get(Date.now());
        callback(null, row.count);
      } catch (error) { callback(error); }
    }

    clear(callback = () => {}) {
      try { this.db.exec("DELETE FROM darz_sessions"); callback(null); }
      catch (error) { callback(error); }
    }

    close() { this.db.close(); }
  }

  return new SqliteSessionStore();
}

module.exports = { createSqliteSessionStore };
