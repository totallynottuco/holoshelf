import type { HololiveIdol } from "../../shared/contracts";
import { getHololiveCanonicalTalentIdentity } from "../../shared/hololiveTalentIdentity";

const branchNames: Record<string, string> = { Japan: "JP", Indonesia: "ID", English: "EN", DEV_IS: "DEV_IS" };
const branches = ["JP", "ID", "EN", "DEV_IS"];
const generations: Record<string, string[]> = {
  JP: ["Gen 0", "Gen 1", "Gen 2", "GAMERS", "Gen 3", "Gen 4", "Gen 5", "holoX", "ASOBI★MAWARI-TAI!"],
  ID: ["ID Gen 1", "ID Gen 2", "ID Gen 3"],
  EN: ["Myth", "Council", "Promise", "Advent", "Justice"],
  DEV_IS: ["ReGLOSS", "FLOW GLOW"]
};

// Holoshelf's global sortOrder appends alumni. Restore their places in the Dreams
// roster within each generation, keeping the catalog order for the rest.
const memberOrder: Record<string, string[]> = {
  "Gen 2": ["minato-aqua", "murasaki-shion"],
  "Gen 4": ["amane-kanata", "kiryu-coco"],
  holoX: ["la-darknesss", "takane-lui", "hakui-koyori", "sakamata-chloe", "kazama-iroha"],
  Myth: ["mori-calliope", "takanashi-kiara", "ninomae-inanis", "gawr-gura", "watson-amelia"],
  Promise: ["irys", "ceres-fauna", "ouro-kronii", "nanashi-mumei", "hakos-baelz"],
  ReGLOSS: ["hiodoshi-ao"]
};

function rank(order: string[] | undefined, value: string) {
  const index = Array.isArray(order) ? order.indexOf(value) : -1;
  return index < 0 ? Number.MAX_SAFE_INTEGER : index;
}

export function playerTalents(talents: HololiveIdol[]) {
  const ordered = talents.map(t => {
    const branch = t.source === "custom" ? "Custom" : branchNames[t.branch] ?? t.branch;
    // Dreams lists Fubuki primarily in GAMERS. Keep both names in the searchable generation.
    const group = t.id === "shirakami-fubuki" ? "GAMERS" : t.generation;
    return {
      t, branch, group,
      branchRank: branch === "Custom" ? branches.length + 1 : Math.min(rank(branches, branch), branches.length),
      groupRank: rank(generations[branch], group),
      memberRank: rank(memberOrder[group], t.id)
    };
  });
  ordered.sort((a, b) =>
    a.branchRank - b.branchRank || a.branch.localeCompare(b.branch) ||
    a.groupRank - b.groupRank || a.group.localeCompare(b.group, "en", { numeric: true }) ||
    a.memberRank - b.memberRank || a.t.sortOrder - b.t.sortOrder || a.t.displayName.localeCompare(b.t.displayName)
  );

  const seen = new Set<string>();
  return ordered.flatMap(({ t, branch }) => {
    const { id, name } = getHololiveCanonicalTalentIdentity(t.id, t.displayName);
    if (seen.has(id)) return [];
    seen.add(id);
    return [{ id, name, avatar: t.cachedIconUrl || t.iconUrl, generation: t.generation, branch }];
  });
}
