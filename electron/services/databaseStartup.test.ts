import { afterEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseService } from "./database";

const directories: string[] = [];
afterEach(() => { vi.restoreAllMocks(); directories.splice(0).forEach((directory) => fs.rmSync(directory, { recursive: true, force: true })); });
function databasePath() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "holoshelf-startup-"));
  directories.push(directory);
  return path.join(directory, "holoshelf.sqlite");
}

describe("database startup persistence", () => {
  it("cascades bracket and catalog deletes after repeated saves in the same session", async () => {
    const file = databasePath();
    const db = new DatabaseService(file, undefined, {
      initializedDatabaseBytes: fs.readFileSync("resources/seed/holoshelf-template.sqlite"),
      createBackups: false
    });
    await db.init();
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
    const saved = new DatabaseService(file, undefined, {
      createBackups: false,
      persistWrites: false
    });
    await saved.init();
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
