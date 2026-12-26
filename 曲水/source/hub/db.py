"""一个 SQLite 文件。四种会同步的行共用一个递增的 rev，客户端据此补齐变化。"""
import contextlib
import json
import sqlite3
import threading

from . import util

SCHEMA = """
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS ais  (id TEXT PRIMARY KEY, rev INTEGER NOT NULL, gone INTEGER NOT NULL, body TEXT NOT NULL, priv TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS convs(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, gone INTEGER NOT NULL, body TEXT NOT NULL, priv TEXT NOT NULL, touched INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS msgs (id TEXT PRIMARY KEY, rev INTEGER NOT NULL, gone INTEGER NOT NULL, body TEXT NOT NULL, priv TEXT NOT NULL,
  conv TEXT NOT NULL, round TEXT NOT NULL, seq INTEGER NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, gone INTEGER NOT NULL, body TEXT NOT NULL, priv TEXT NOT NULL, conv TEXT);
CREATE TABLE IF NOT EXISTS ops(id TEXT PRIMARY KEY, res TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS devices(id TEXT PRIMARY KEY, body TEXT NOT NULL) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS msgs_conv  ON msgs(conv, seq);
CREATE INDEX IF NOT EXISTS msgs_round ON msgs(round);
CREATE INDEX IF NOT EXISTS msgs_rev   ON msgs(rev);
CREATE INDEX IF NOT EXISTS files_rev  ON files(rev);
"""
KINDS = ("ais", "convs", "files", "msgs")
EXTRA = {"ais": (), "convs": ("touched",), "msgs": ("conv", "round", "seq", "text"), "files": ("conv",)}


def dump(o):
    return json.dumps(o, ensure_ascii=False, separators=(",", ":"))


class Store:
    def __init__(self, path):
        self.path = str(path)
        self.db = sqlite3.connect(self.path, isolation_level=None, check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        for p in ("journal_mode=WAL", "synchronous=FULL", "foreign_keys=OFF", "temp_store=MEMORY", "cache_size=-16000"):
            self.db.execute("PRAGMA " + p)
        self.db.executescript(SCHEMA)
        self.thread = threading.get_ident()
        self.listeners = []
        self._open, self._out = False, {}
        self.rev = max([int(self.meta("rev", 0))] + [self.db.execute(f"SELECT COALESCE(MAX(rev),0) FROM {k}").fetchone()[0] for k in KINDS])
        self._seq = max(int(self.meta("seq", 0)), self.db.execute("SELECT COALESCE(MAX(seq),0) FROM msgs").fetchone()[0])
        self.id = self.meta("id") or self.set_meta("id", util.uid("h"))

    # ---- 元信息
    def meta(self, k, default=None):
        r = self.db.execute("SELECT v FROM meta WHERE k=?", (k,)).fetchone()
        return r[0] if r else default

    def set_meta(self, k, v):
        self.db.execute("INSERT INTO meta VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, str(v)))
        return v

    def next_seq(self):
        self._seq += 1
        return self._seq

    # ---- 行的读写
    @staticmethod
    def _load(kind, r):
        row = json.loads(r["body"])
        row["id"], row["rev"] = r["id"], r["rev"]
        if r["gone"]:
            row["gone"] = 1
        for c in EXTRA[kind]:
            row[c] = r[c]
        row["_"] = json.loads(r["priv"])
        return row

    def get(self, kind, id):
        r = self.db.execute(f"SELECT * FROM {kind} WHERE id=?", (id,)).fetchone()
        return self._load(kind, r) if r else None

    def find(self, kind, where="1", args=(), tail=""):
        return [self._load(kind, r) for r in self.db.execute(f"SELECT * FROM {kind} WHERE {where} {tail}", args)]

    def put(self, kind, row):
        """只能在 tx() 里调用。"""
        assert self._open, "写入要放在事务里"
        self.rev += 1
        row["rev"] = self.rev
        extra = EXTRA[kind]
        body = {k: v for k, v in row.items() if k not in ("id", "rev", "gone", "_") and k not in extra and v is not None}
        cols = ["id", "rev", "gone", "body", "priv", *extra]
        vals = [row["id"], self.rev, 1 if row.get("gone") else 0, dump(body), dump(row.get("_") or {}), *(row.get(c) if row.get(c) is not None else (None if c == "conv" and kind == "files" else "" if c in ("conv", "round", "text") else 0) for c in extra)]
        self.db.execute(
            f"INSERT INTO {kind}({','.join(cols)}) VALUES({','.join('?' * len(cols))}) ON CONFLICT(id) DO UPDATE SET " + ",".join(f"{c}=excluded.{c}" for c in cols[1:]), vals)
        self._out[(kind, row["id"])] = row
        return row

    @contextlib.contextmanager
    def tx(self):
        assert threading.get_ident() == self.thread, "数据库只在主线程写"
        if self._open:
            yield self
            return
        rev, seq = self.rev, self._seq
        self.db.execute("BEGIN IMMEDIATE")
        self._open, self._out = True, {}
        try:
            yield self
            self.set_meta("rev", self.rev)
            self.set_meta("seq", self._seq)
            self.db.execute("COMMIT")
        except BaseException:
            self.db.execute("ROLLBACK")
            self.rev, self._seq, self._out = rev, seq, {}
            raise
        finally:
            self._open = False
        out, self._out = self._out, {}
        if out:
            pack = {}
            for (kind, _), row in out.items():
                pack.setdefault(kind, []).append(public(row))
            for fn in list(self.listeners):
                fn(pack, self.rev)

    # ---- 重复提交只算一次
    def seen(self, op_id):
        r = self.db.execute("SELECT res FROM ops WHERE id=?", (op_id,)).fetchone()
        return json.loads(r[0]) if r else None

    def remember(self, op_id, res):
        self.db.execute("INSERT OR IGNORE INTO ops VALUES(?,?,?)", (op_id, dump(res), util.now()))

    def tidy(self):
        self.db.execute("DELETE FROM ops WHERE at<?", (util.now() - 7 * 864e5,))

    # ---- 设备
    def devices(self):
        return {r["id"]: json.loads(r["body"]) for r in self.db.execute("SELECT * FROM devices")}

    def put_device(self, id, body):
        self.db.execute("INSERT INTO devices VALUES(?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body", (id, dump(body)))

    def drop_device(self, id):
        self.db.execute("DELETE FROM devices WHERE id=?", (id,))

    def close(self):
        with contextlib.suppress(sqlite3.Error):
            self.db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        self.db.close()


def public(row):
    """发给客户端的样子。删掉的只剩墓碑。"""
    if row.get("gone"):
        return {k: row[k] for k in ("id", "rev", "gone", "conv", "round", "seq", *(("name", "glyph", "hue", "from", "sort") if "glyph" in row else ())) if k in row}
    return {k: v for k, v in row.items() if k != "_" and v is not None}


def backup(src, dst):
    """在线备份，另开连接，可以放到线程里跑。"""
    a, b = sqlite3.connect(src), sqlite3.connect(dst)
    try:
        a.backup(b)
    finally:
        a.close()
        b.close()
