import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { DatabaseService } from "./database";

const directories: string[] = [];
afterEach(() => { vi.restoreAllMocks(); directories.splice(0).forEach((directory) => fs.rmSync(directory, { recursive: true, force: true })); });
function databasePath() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "holoshelf-startup-"));
  directories.push(directory);
  return path.join(directory, "holoshelf.sqlite");
}

// Count real queries without retaining the full results of every SELECT in a spy.
class StartupDatabase extends DatabaseService {
  rosterReads = 0;

  override select<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): T[] {
    if (/\bFROM\s+hololive_idols\b/i.test(sql)) this.rosterReads++;
    return super.select<T>(sql, params);
  }
}

function seedLegacyRows(db: DatabaseService, statements: string) {
  db.run("PRAGMA foreign_keys = OFF");
  db.transaction(() => {
    db.run("DELETE FROM schema_migrations WHERE version = 39");
    for (const sql of statements.split(";")) if (sql.trim()) db.run(sql);
  });
  expect(db.select("PRAGMA foreign_key_check").length).toBeGreaterThan(0);
}

describe("database startup persistence", () => {
  it("cleans up once, preserving old picks locally and leaving live references and edited tracking intact", async () => {
    const file = databasePath();
    const open = async () => {
      const db = new DatabaseService(file, undefined, { createBackups: false });
      await db.init();
      return db;
    };
    const original = await open();
    seedLegacyRows(original, `
      INSERT INTO hololive_brackets (id,name,size,seed,created_at,updated_at)
        VALUES ('live','Saved','RO16','seed','now','now');
      INSERT INTO hololive_bracket_entries
        (id,bracket_id,slot_index,youtube_video_id,title,topic_id,youtube_url,channel_name,idol_id,idol_name,canonical_performance_key)
        VALUES ('old','gone',1,'v1','First','Music_Cover','url','A','a','A','k1'),
               ('shared','gone',2,'v2','Second','Music_Cover','url','B','b','B','k2'),
               ('kept','live',1,'v3','Third','Music_Cover','url','C','c','C','k3');
      INSERT INTO hololive_bracket_matches
        (id,bracket_id,round_index,match_index,entry_a_id,entry_b_id,winner_entry_id,completed_at,updated_at)
        VALUES ('pick','gone',1,1,'old','shared','old','now','now'),
               ('saved','live',1,1,'kept','shared','shared','now','now');
      INSERT INTO tracked_entries (id,item_id,status,created_at,updated_at,notes,rating)
        VALUES ('blank','holodex:aaaaaaaaaaa','planned','t','t',NULL,NULL),
               ('note','holodex:bbbbbbbbbbb','planned','t','t','personal',NULL),
               ('rating','holodex:ccccccccccc','planned','t','t',NULL,0),
               ('edit','holodex:ddddddddddd','planned','t','later',NULL,NULL),
               ('other','manual:aaaaaaaaaaa','planned','t','t',NULL,NULL);
      INSERT INTO item_tags VALUES ('holodex:aaaaaaaaaaa','hololive'),('holodex:aaaaaaaaaaa','music'),
        ('holodex:aaaaaaaaaaa','cover'),('holodex:bbbbbbbbbbb','hololive'),('holodex:bbbbbbbbbbb','music'),
        ('holodex:bbbbbbbbbbb','cover'),('holodex:ccccccccccc','personal'),('holodex:eeeeeeeeeee','custom'),
        ('holodex:ffffffffff0','hololive'),('holodex:ffffffffff0','music'),('holodex:ffffffffff0','cover'),
        ('holodex:ffffffffff0','custom-song');
    `);
    const kept = (db: DatabaseService) => [
      db.select("SELECT * FROM hololive_bracket_matches WHERE id = 'saved'"),
      db.select("SELECT * FROM hololive_bracket_entries WHERE id != 'old' ORDER BY id"),
      db.select("SELECT * FROM tracked_entries WHERE id != 'blank' ORDER BY id"),
      db.select("SELECT * FROM item_tags WHERE item_id != 'holodex:aaaaaaaaaaa' ORDER BY item_id,tag")
    ];
    const upgraded = await open();
    expect(kept(upgraded)).toEqual(kept(original));
    expect(upgraded.select("SELECT id FROM hololive_bracket_matches")).toEqual([{ id: "saved" }]);
    expect(upgraded.select("SELECT id FROM hololive_bracket_entries WHERE id = 'old'")).toEqual([]);
    expect(upgraded.select("SELECT id FROM tracked_entries WHERE id = 'blank'")).toEqual([]);
    expect(upgraded.select("SELECT tag FROM item_tags WHERE item_id = 'holodex:aaaaaaaaaaa'")).toEqual([]);
    const backups = path.join(path.dirname(file), "backups");
    const [archive] = fs.readdirSync(backups);
    const { tables } = JSON.parse(gunzipSync(fs.readFileSync(path.join(backups, archive))).toString());
    const picks = tables.hololive_bracket_matches;
    expect(picks.values[0][picks.columns.indexOf("winner_entry_id")]).toBe("old");
    expect(tables.hololive_bracket_entries.values).toHaveLength(1);
    expect(tables.tracked_entries.values).toHaveLength(1);
    expect(tables.item_tags.values).toHaveLength(3);
    const bytes = fs.readFileSync(file);
    await open();
    expect(fs.readFileSync(file)).toEqual(bytes);
    expect(fs.readdirSync(backups)).toEqual([archive]);
  });

  it("rolls back if the recovery archive cannot be written, then retries on next startup", async () => {
    const file = databasePath();
    const original = new DatabaseService(file, undefined, { createBackups: false });
    await original.init();
    seedLegacyRows(original, `
      INSERT INTO tracked_entries (id,item_id,status,created_at,updated_at)
        VALUES ('blank','holodex:aaaaaaaaaaa','planned','t','t');`);
    const bytes = fs.readFileSync(file);
    const blocked = new DatabaseService(file, file, { createBackups: false });
    await blocked.init();
    expect(blocked.select("SELECT id FROM tracked_entries")).toEqual([{ id: "blank" }]);
    expect(blocked.select("SELECT version FROM schema_migrations WHERE version = 39")).toEqual([]);
    expect(fs.readFileSync(file)).toEqual(bytes);
    const retried = new DatabaseService(file, undefined, { createBackups: false });
    await retried.init();
    expect(retried.select("PRAGMA foreign_key_check")).toEqual([]);
    expect(retried.select("SELECT version FROM schema_migrations WHERE version = 39")).toEqual([{ version: 39 }]);
  });

  it("cascades bracket and catalog deletes after repeated saves in the same session", async () => {
    const file = databasePath();
    const db = new StartupDatabase(file, undefined, {
      initializedDatabaseBytes: fs.readFileSync("resources/seed/holoshelf-template.sqlite"),
      createBackups: false
    });
    await db.init();
    // About ten reads per startup. Allow extra maintenance passes, never one per song or channel.
    expect(db.rosterReads).toBeLessThanOrEqual(20);
    const bracket = await db.createHololiveBracket({ size: "RO16", format: "double_elimination" });
    const video = bracket.entries[0].youtubeVideoId;
    const item = db.select<{ item_id: string }>(
      "SELECT item_id FROM hololive_music_videos WHERE youtube_video_id = ?", [video]
    )[0].item_id;
    expect(db.hasHololiveMusicPersonalReferences(video)).toBe(true);
    expect(db.select("SELECT 1 FROM hololive_bracket_matches WHERE bracket_id = ?", [bracket.id]).length).toBeGreaterThan(0);
    expect(db.select("SELECT 1 FROM tracked_entries WHERE item_id=?", [item])).toHaveLength(1);
    expect(db.select("SELECT 1 FROM item_tags WHERE item_id=?", [item]).length).toBeGreaterThan(0);

    // Exporting a sql.js database resets connection settings, including foreign_keys.
    db.setSetting("test.save", "1");
    db.deleteHololiveBracket(bracket.id);
    expect(db.hasHololiveMusicPersonalReferences(video)).toBe(false);
    db.run("DELETE FROM catalog_items WHERE id=?", [item]);
    expect(db.select("PRAGMA foreign_keys")).toEqual([{ foreign_keys: 1 }]);
    // Verify the cascades before any startup repair can mask a broken connection setting.
    expect(db.select("PRAGMA foreign_key_check")).toEqual([]);
    expect(db.select("SELECT 1 FROM hololive_music_videos WHERE item_id=?", [item])).toEqual([]);
    const saved = new StartupDatabase(file, undefined, {
      createBackups: false,
      persistWrites: false
    });
    await saved.init();
    expect(saved.rosterReads).toBeLessThanOrEqual(20);
    expect(saved.select("SELECT 1 FROM hololive_music_videos WHERE item_id=?", [item])).toEqual([]);
    expect(saved.select("PRAGMA foreign_key_check")).toEqual([]);
    expect(saved.select("SELECT 1 FROM hololive_bracket_matches WHERE bracket_id=?", [bracket.id])).toEqual([]);
    expect(saved.select("SELECT 1 FROM hololive_bracket_entries WHERE bracket_id=?", [bracket.id])).toEqual([]);
    expect(saved.select("SELECT 1 FROM tracked_entries WHERE item_id=?", [item])).toEqual([]);
    expect(saved.select("SELECT 1 FROM item_tags WHERE item_id=?", [item])).toEqual([]);
  }, 30_000);

  it("persists startup maintenance once and resumes immediate writes afterwards", async () => {
    const file = databasePath();
    const database = new DatabaseService(file, undefined, { createBackups: false });
    const flush = vi.spyOn(database, "flush");
    await database.init();
    expect(flush).toHaveBeenCalledOnce();
    expect(database.listHololiveIdols().length).toBeGreaterThan(0);
    expect(database.select("PRAGMA integrity_check")[0]?.integrity_check).toBe("ok");
    database.setSetting("test.afterStartup", "persisted");
    expect(flush).toHaveBeenCalledTimes(2);
    const reopened = new DatabaseService(file, undefined, { createBackups: false });
    await reopened.init();
    expect(reopened.getSettings()["test.afterStartup"]).toBe("persisted");
    expect(reopened.select("PRAGMA foreign_key_check")).toEqual([]);
  });

  it("leaves an existing database unchanged when startup maintenance fails", async () => {
    const file = databasePath();
    const original = new DatabaseService(file, undefined, { createBackups: false });
    await original.init();
    original.run("DELETE FROM settings WHERE key = 'internal.startupMaintenanceVersion'");
    const before = fs.readFileSync(file);
    const database = new DatabaseService(file, undefined, { createBackups: false });
    const flush = vi.spyOn(database, "flush");
    vi.spyOn(database, "repairHololiveMusicDuplicateRows").mockImplementation(() => { throw new Error("maintenance failed"); });
    await expect(database.init()).rejects.toThrow("maintenance failed");
    expect(flush).not.toHaveBeenCalled();
    expect(fs.readFileSync(file)).toEqual(before);
  });
});
