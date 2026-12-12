package app

import "database/sql"

// A task binds one provider and remote collection to one local media source.
// Assets are deduplicated across tasks within the same provider and destination.
const collectSchema = `
CREATE TABLE IF NOT EXISTS collect_tasks (
 id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT NOT NULL, name TEXT NOT NULL, scope TEXT NOT NULL,
 source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE, credentials BLOB NOT NULL,
 minutes INTEGER NOT NULL, lookback INTEGER NOT NULL, enabled INTEGER NOT NULL,
 last_run INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS collect_runs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL, provider TEXT NOT NULL,
 name TEXT NOT NULL, source_id INTEGER NOT NULL, mode TEXT NOT NULL, started INTEGER NOT NULL,
 finished INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'running',
 checked INTEGER NOT NULL DEFAULT 0, found INTEGER NOT NULL DEFAULT 0, saved INTEGER NOT NULL DEFAULT 0,
 skipped INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0, message TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS collect_clips (
 source_id INTEGER NOT NULL REFERENCES sources(id) ON DELETE CASCADE,
 provider TEXT NOT NULL, post_id TEXT NOT NULL, num INTEGER NOT NULL, file_key TEXT NOT NULL,
 author TEXT NOT NULL, caption TEXT NOT NULL, bookmarked INTEGER NOT NULL, size INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(source_id,provider,post_id,num), UNIQUE(source_id,file_key));
CREATE TABLE IF NOT EXISTS collect_items (
 id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL REFERENCES collect_runs(id) ON DELETE CASCADE,
 post_id TEXT NOT NULL, num INTEGER NOT NULL, title TEXT NOT NULL, author TEXT NOT NULL,
 file_key TEXT NOT NULL, size INTEGER NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS collect_item_page ON collect_items(run_id,id);
CREATE INDEX IF NOT EXISTS collect_saved_files ON collect_items(file_key,run_id) WHERE status='saved';
CREATE INDEX IF NOT EXISTS collect_task_runs ON collect_runs(task_id,id);
CREATE TABLE IF NOT EXISTS notify_bark (
 id INTEGER PRIMARY KEY CHECK(id=1), secret BLOB NOT NULL, enabled INTEGER NOT NULL,
 auth INTEGER NOT NULL, collection INTEGER NOT NULL, sync INTEGER NOT NULL,
 last_result TEXT NOT NULL DEFAULT '', last_at INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS notify_cooldown (event TEXT PRIMARY KEY, sent INTEGER NOT NULL);
`

func initCollections(db *sql.DB) error {
	tx, e := db.Begin()
	if e != nil {
		return e
	}
	defer tx.Rollback()
	if _, e = tx.Exec(collectSchema); e != nil {
		return e
	}
	var old int
	if e = tx.QueryRow("SELECT count(*) FROM sqlite_master WHERE type='table' AND name='x_config'").Scan(&old); e != nil {
		return e
	}
	if old > 0 {
		// Import the original single-account version exactly once, including encrypted cookies.
		_, e = tx.Exec(`
  INSERT INTO collect_tasks SELECT id,'x','X 收藏','',source_id,cookies,minutes,lookback,enabled,last_run FROM x_config;
  INSERT INTO collect_runs SELECT id,1,'x','X 收藏',source_id,mode,started,finished,status,checked,found,saved,skipped,failed,message FROM x_runs;
  INSERT INTO collect_clips SELECT x.source_id,'x',x.post_id,x.num,x.file_key,x.author,x.caption,x.bookmarked,COALESCE(v.size,0)
   FROM x_clips x LEFT JOIN videos v ON v.source_id=x.source_id AND v.file_key=x.file_key;
  DROP TABLE x_runs;
  DROP TABLE x_config;
  DROP TABLE x_clips;`)
		if e != nil {
			return e
		}
	}
	if _, e = tx.Exec(`UPDATE collect_runs SET status='interrupted', finished=unixepoch(), message='服务重启，保留已下载文件' WHERE status='running';
 UPDATE collect_items SET status='interrupted',message='服务重启，下载中断' WHERE status='downloading';`); e != nil {
		return e
	}
	return tx.Commit()
}
