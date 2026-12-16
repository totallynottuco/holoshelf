import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import type { Database } from "sql.js";

// Pre-1.2 saves could disable ON DELETE CASCADE. Never infer ownership from
// a missing video alone. Archived brackets and keyed song markers are independent.
const missingImport = `
  item_id GLOB 'holodex:???????????'
  AND item_id NOT IN (SELECT id FROM catalog_items WHERE id IS NOT NULL)
  AND item_id NOT IN (SELECT item_id FROM hololive_music_videos)
  AND item_id NOT IN (SELECT item_id FROM list_items)
  AND item_id NOT IN (SELECT item_id FROM item_tags WHERE tag = 'custom-song')`;

const removals = {
  hololive_bracket_matches: `
    NOT EXISTS (SELECT 1 FROM hololive_brackets b WHERE b.id = hololive_bracket_matches.bracket_id)
    AND NOT EXISTS (SELECT 1 FROM hololive_brackets b WHERE b.current_match_id = hololive_bracket_matches.id)`,
  // Delete matches first. Deleting a referenced entry would otherwise SET NULL
  // in a surviving match, including a malformed cross-bracket reference.
  hololive_bracket_entries: `
    NOT EXISTS (SELECT 1 FROM hololive_brackets b WHERE b.id = hololive_bracket_entries.bracket_id)
    AND id NOT IN (
      SELECT entry_a_id FROM hololive_bracket_matches WHERE entry_a_id IS NOT NULL
      UNION ALL SELECT entry_b_id FROM hololive_bracket_matches WHERE entry_b_id IS NOT NULL
      UNION ALL SELECT winner_entry_id FROM hololive_bracket_matches WHERE winner_entry_id IS NOT NULL
    )`,
  tracked_entries: `
    ${missingImport}
    AND status = 'planned' AND rating IS NULL AND notes IS NULL
    AND started_at IS NULL AND completed_at IS NULL AND created_at = updated_at`,
  // Keep unknown tag sets and tags belonging to any retained tracking record.
  item_tags: `
    item_id IN (
      SELECT t.item_id FROM item_tags t
      WHERE ${missingImport}
        AND NOT EXISTS (SELECT 1 FROM tracked_entries e WHERE e.item_id = t.item_id)
      GROUP BY t.item_id
      HAVING MAX(tag = 'hololive') AND MAX(tag = 'music') AND MAX(tag IN ('cover', 'original-song'))
    )`
};

// Called inside the startup migration transaction. RETURNING captures the exact
// rows, including any old picks, before anything can be committed to disk.
export function cleanLegacyOrphans(db: Database, backupDirectory: string | null) {
  const tables: Record<string, ReturnType<Database["exec"]>[number]> = {};
  for (const [table, where] of Object.entries(removals)) {
    const [deleted] = db.exec(`DELETE FROM ${table} WHERE ${where} RETURNING *`);
    if (deleted) tables[table] = deleted;
  }
  if (!Object.keys(tables).length) return "done";
  if (backupDirectory) {
    const data = Buffer.from(JSON.stringify({ version: 1, tables }));
    const hash = createHash("sha256").update(data).digest("hex").slice(0, 20);
    const file = path.join(backupDirectory, `holoshelf-legacy-${hash}.json.gz`);
    const temp = `${file}.${randomUUID()}.tmp`;
    try {
      fs.mkdirSync(backupDirectory, { recursive: true });
      fs.writeFileSync(temp, gzipSync(data), { flag: "wx", flush: true });
      if (!gunzipSync(fs.readFileSync(temp)).equals(data)) return "deferred";
      fs.renameSync(temp, file);
    } catch {
      return "deferred";
    } finally {
      if (fs.existsSync(temp)) fs.rmSync(temp, { force: true });
    }
  }
  return "compact";
}
