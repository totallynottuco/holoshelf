import { describe, expect, it } from "vitest";
import { HOLOLIVE_IDOLS } from "../../modules/hololive/idols";
import { playerTalents } from "./playerRoster";

describe("Player member order", () => {
  const roster = playerTalents([...HOLOLIVE_IDOLS].reverse());
  const ids = roster.map(t => t.id);

  it("keeps every member and presents FUWAMOCO as one act", () => {
    expect(ids).toHaveLength(HOLOLIVE_IDOLS.length - 1);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("fuwamoco");
    expect(ids).not.toContain("fuwawa-abyssgard");
    expect(ids).not.toContain("mococo-abyssgard");
  });

  it("orders contiguous branches, including future generations and custom members", () => {
    const extra = { ...HOLOLIVE_IDOLS[0], id: "future", generation: "New group", sortOrder: -1 };
    const custom = { ...extra, id: "custom", source: "custom" as const };
    const all = playerTalents([custom, extra, ...HOLOLIVE_IDOLS]);
    expect(all.filter((t, index) => t.branch !== all[index - 1]?.branch).map(t => t.branch))
      .toEqual(["JP", "ID", "EN", "DEV_IS", "Custom"]);
    expect(all.filter(t => t.branch === "JP").at(-1)?.id).toBe("future");
    expect(all.at(-1)?.id).toBe("custom");
  });

  it("uses generation order, including the primary GAMERS group and alumni", () => {
    const group = (from: string, to: string) => ids.slice(ids.indexOf(from), ids.indexOf(to));
    expect(group("tokino-sora", "aki-rosenthal")).toEqual([
      "tokino-sora", "roboco-san", "azki", "sakuramiko", "hoshimachi-suisei"
    ]);
    expect(group("minato-aqua", "usada-pekora")).toEqual([
      "minato-aqua", "murasaki-shion", "nakiri-ayame", "yuzuki-choco", "oozora-subaru",
      "shirakami-fubuki", "ookami-mio", "nekomata-okayu", "inugami-korone"
    ]);
    expect(group("amane-kanata", "yukihana-lamy")).toEqual([
      "amane-kanata", "kiryu-coco", "tsunomaki-watame", "tokoyami-towa", "himemori-luna"
    ]);
    expect(group("sakamata-chloe", "ayunda-risu")).toEqual([
      "sakamata-chloe", "kazama-iroha", "achichi-mela", "sorashina-sopia", "suzuna-tsuzuri", "hyakuto-kyoko"
    ]);
    expect(group("gawr-gura", "shiori-novella")).toEqual([
      "gawr-gura", "watson-amelia", "tsukumo-sana", "irys", "ceres-fauna", "ouro-kronii", "nanashi-mumei", "hakos-baelz"
    ]);
    expect(group("hiodoshi-ao", "isaki-riona")).toEqual([
      "hiodoshi-ao", "otonose-kanade", "ichijou-ririka", "juufuutei-raden", "todoroki-hajime"
    ]);
  });
});
