import { expect, test, type Locator, type Page } from "@playwright/test";
import { HOLOLIVE_IDOLS } from "../../src/modules/hololive/idols";

async function dragCenterTo(
  page: Page,
  source: Locator,
  target: Locator,
  targetPosition: { x: number; y: number }
): Promise<void> {
  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();

  expect(sourceBox).not.toBeNull();
  expect(targetBox).not.toBeNull();

  await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox!.x + targetPosition.x, targetBox!.y + targetPosition.y, { steps: 18 });
  await page.mouse.up();
}

async function createBracket(
  page: Page,
  size: string,
  name: string,
  format: "Single" | "Double" = "Single"
): Promise<void> {
  await page.getByRole("button", { name: "Create" }).click();
  const popover = page.locator(".hololive-bracket-create-popover");
  await expect(popover).toBeVisible();
  await popover.getByRole("combobox", { name: "Bracket size" }).selectOption(size);
  await popover.getByRole("radio", { name: format, exact: true }).click();
  await popover.getByRole("radio", { name: "Random Songs" }).click();
  await popover.getByLabel("Name").fill(name);
  await popover.getByRole("button", { name: "Create Bracket" }).click();
  await expect(popover).toHaveCount(0);
}

test("filters bracket releases by a year range and previews entrants without saving a bracket", async ({page}) => {
  await page.getByRole("link",{name:"Bracket",exact:true}).click();
  await page.getByRole("button",{name:"Create",exact:true}).click();
  const popover=page.getByRole("dialog",{name:"Create bracket"});
  await expect(popover.getByLabel("Year or year range")).toBeVisible();
  await expect(popover.getByLabel("Date basis",{exact:true})).toHaveCount(0);
  await popover.getByLabel("Year or year range").fill("2020-2022");
  await popover.getByRole("button", {name:"Choose exact dates"}).click();
  await expect(popover.getByLabel("Released from")).toHaveValue("2020-01-01");
  await expect(popover.getByLabel("Released to")).toHaveValue("2022-12-31");
  await popover.getByRole("button", {name:"Choose years"}).click();
  await expect(popover.getByLabel("Year or year range")).toHaveValue("2020-2022");
  await popover.getByLabel("Year or year range").fill("2022-2020");
  await expect(popover.getByRole("alert")).toContainText("ascending range");
  await expect(popover.getByRole("button",{name:"Create Bracket",exact:true})).toBeDisabled();
  await popover.getByLabel("Year or year range").fill("2022");
  const lineup = popover.getByRole("region", {name:"Live entrant lineup"});
  await expect(popover.getByText(/Estimated|Verified dates only|Include estimated dates/)).toHaveCount(0);
  await expect(lineup.locator("td:last-child a[title]")).toHaveCount(0);
  await expect(lineup).toHaveAttribute("aria-busy", "false");
  await expect(lineup.locator("tbody tr")).toHaveCount(64);
  const firstEntry = lineup.locator("tbody tr").first();
  await expect(firstEntry.locator("td:nth-child(2) a")).toHaveAttribute("href", `https://www.youtube.com/watch?v=${await firstEntry.getAttribute("data-video-id")}`);
  await expect(lineup.locator("td:last-child a")).toHaveCount(0);
  await expect(page.locator(".hololive-bracket-empty")).toContainText("No saved brackets yet");
  expect(await lineup.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await popover.getByRole("button", {name:"Choose exact dates"}).click();
  await popover.getByLabel("Released from").fill("2021-04-03");
  await expect(popover.getByLabel("Released to")).toHaveValue("2022-12-31");
  await popover.getByLabel("Min views", {exact:true}).fill("not a number");
  await expect(popover.getByRole("alert")).toContainText("Enter view counts");
  await expect(popover.getByRole("button",{name:"Create Bracket",exact:true})).toBeDisabled();
  await popover.getByLabel("Min views", {exact:true}).fill("");
  await expect(lineup).toHaveAttribute("aria-busy", "false");
  await expect(popover.getByText("Include estimated dates",{exact:false})).toHaveCount(0);
  await popover.getByRole("button",{name:"Cancel",exact:true}).click();
});

test("keeps the lineup aligned while switching selection mode and redrawing", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 640 });
  await page.evaluate(async () => {
    const path = "/src/renderer/apiMock.ts", { api } = await import(path);
    const original = api.invoke.bind(api);
    const gate = new Promise<void>(resolve => { (window as any).releaseRandomPreview = resolve; });
    api.invoke = async (channel: string, payload: any) => {
      if (channel === "hololive:brackets:preview" && payload.generationStyle === "random_songs") await gate;
      return original(channel, payload);
    };
  });
  await page.getByRole("link", { name: "Bracket", exact: true }).click();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const lobby = page.getByRole("dialog", { name: "Create bracket" });
  const lineup = lobby.getByRole("region", { name: "Live entrant lineup" });
  const reserve = lineup.getByRole("button", { name: "Reserve songs" });
  const redraw = lineup.getByRole("button", { name: "Redraw lineup" });
  await expect(lineup).toHaveAttribute("aria-busy", "false");
  const geometry = () => lineup.evaluate(element => {
    const header = element.querySelector("header")!.getBoundingClientRect();
    const table = element.querySelector("table")!.getBoundingClientRect();
    const reserve = element.querySelector(".lobby-reserve-button")!.getBoundingClientRect();
    const columns = [...element.querySelectorAll("th")].map(column => column.getBoundingClientRect().width);
    return { header: header.height, tableX: table.x, tableY: table.y, columns, reserveInset: header.right - reserve.right, reserveX: reserve.x };
  });
  const original = await geometry();
  expect(original.reserveInset).toBeGreaterThanOrEqual(10);
  expect(original.reserveInset).toBeLessThanOrEqual(20);
  await expect(redraw).toHaveCount(0);
  await lobby.getByRole("radio", { name: "Random Songs", exact: true }).click();
  await expect(lineup).toHaveAttribute("aria-busy", "true");
  await expect(lineup.locator("table")).toBeVisible();
  await expect(lobby.getByRole("button", { name: "Create Bracket" })).toBeDisabled();
  expect(await geometry()).toEqual(original);
  await page.evaluate(() => (window as any).releaseRandomPreview());
  await expect(lineup).toHaveAttribute("aria-busy", "false");
  const random = await geometry();
  const redrawBox = (await redraw.boundingBox())!;
  const reserveBox = (await reserve.boundingBox())!;
  expect(reserveBox.x - (redrawBox.x + redrawBox.width)).toBeGreaterThanOrEqual(0);
  expect(reserveBox.x - (redrawBox.x + redrawBox.width)).toBeLessThanOrEqual(8);
  await redraw.click();
  await expect(lineup).toHaveAttribute("aria-busy", "false");
  expect(random).toEqual(original);
  expect(await geometry()).toEqual(original);
  await lobby.getByRole("radio", { name: "Top Songs", exact: true }).click();
  await expect(lineup).toHaveAttribute("aria-busy", "false");
  expect(await geometry()).toEqual(original);
});

test("saves and loads complete custom filters without saving or changing brackets", async ({page}) => {
  await page.evaluate(async () => {
    const path = "/src/renderer/apiMock.ts", {api} = await import(path), original = api.invoke.bind(api);
    api.invoke = (channel:string,payload:any) => {
      if(channel === "hololive:brackets:preview") (window as any).lobbyLatestPreview = JSON.parse(JSON.stringify(payload));
      return original(channel,payload);
    };
  });
  await page.getByRole("link", {name:"Bracket",exact:true}).click();
  await page.getByRole("button", {name:"Create",exact:true}).click();
  let lobby = page.getByRole("dialog", {name:"Create bracket"});
  await lobby.getByRole("combobox", {name:"Bracket size"}).selectOption("RO16");
  await lobby.getByRole("radio", {name:"Double",exact:true}).click();
  await lobby.getByRole("radio", {name:"Random Songs",exact:true}).click();
  await lobby.getByRole("radio", {name:"Covers",exact:true}).click();
  await lobby.getByRole("radio", {name:"Solo",exact:true}).click();
  await lobby.getByLabel("Year or year range").fill("2020-2022");
  await lobby.getByRole("button", {name:/Extra options/}).click();
  await lobby.getByLabel("Max songs per talent").fill("3");
  await lobby.getByRole("combobox", {name:"History rule",exact:true}).selectOption("only");
  await lobby.getByRole("combobox", {name:"History placement",exact:true}).selectOption("top8");
  await lobby.getByRole("combobox", {name:"Exclude previous placement",exact:true}).selectOption("winner");
  await expect(lobby.getByRole("checkbox", {name:"Balance originals / covers",exact:true})).toBeDisabled();
  await lobby.getByRole("group", {name:"Ratings",exact:true}).getByRole("button", {name:"Disliked",exact:true}).click();
  await lobby.getByLabel("Min views", {exact:true}).fill("500");
  await lobby.getByLabel("Max views", {exact:true}).fill("2,000,000");
  await lobby.getByRole("button", {name:"Save preset",exact:true}).click();
  await lobby.getByLabel("Preset name",{exact:true}).fill("Solo covers");
  await lobby.getByLabel("Preset name",{exact:true}).press("Enter");
  await expect(lobby.getByRole("button", {name:"Solo covers",exact:true})).toHaveAttribute("aria-pressed","true");
  const stored = await page.evaluate(async () => {
    const path="/src/renderer/apiMock.ts", {api}=await import(path);
    return JSON.parse((await api.invoke("settings:get",null))["hololive.bracketPresets"]).presets[0];
  });
  expect(stored.filters).toMatchObject({historyParticipation:"top8",maxEntriesPerTalent:3,excludePreviousChampions:true,preferTopicSplitPerTalent:false,excludeBelowViews:500,excludeAboveViews:2000000,dateBasis:"song_release"});
  expect(stored.filters.ratingBuckets).not.toContain("dislike");
  await lobby.getByRole("button", {name:"Reset filters",exact:true}).click();
  await lobby.getByRole("combobox", {name:"Bracket size"}).selectOption("RO64");
  await lobby.getByRole("radio", {name:"Single",exact:true}).click();
  await lobby.getByRole("radio", {name:"Top Songs",exact:true}).click();
  await expect(lobby.getByRole("button", {name:"Solo covers",exact:true})).toHaveAttribute("aria-pressed","false");
  await lobby.getByRole("button", {name:"Solo covers",exact:true}).click();
  await expect(lobby.getByRole("region", {name:"Live entrant lineup"})).toHaveAttribute("aria-busy","false");
  const request = await page.evaluate(() => (window as any).lobbyLatestPreview);
  expect({size:request.size,format:request.format,generationStyle:request.generationStyle,filters:request.filters}).toEqual({size:stored.size,format:stored.format,generationStyle:stored.generationStyle,filters:stored.filters});
  await expect(lobby.getByRole("button", {name:"Solo covers",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect(lobby.getByLabel("Year or year range")).toHaveValue("2020-2022");
  await expect(lobby.locator("[title]")).toHaveCount(0);
  await lobby.getByRole("button", {name:"Cancel",exact:true}).click();
  await expect(page.locator(".hololive-bracket-empty")).toContainText("No saved brackets yet");
  await page.getByRole("link", {name:"Player",exact:true}).click();
  await page.getByRole("link", {name:"Bracket",exact:true}).click();
  await page.getByRole("button", {name:"Create",exact:true}).click();
  lobby = page.getByRole("dialog", {name:"Create bracket"});
  await lobby.getByRole("button", {name:"Solo covers",exact:true}).click();
  const lineup = lobby.getByRole("region", {name:"Live entrant lineup"});
  await expect(lineup).toHaveAttribute("aria-busy","false");
  const ids = await lineup.locator("tbody tr").evaluateAll(rows => rows.map(row => row.getAttribute("data-video-id")));
  await lobby.getByRole("button", {name:"Redraw lineup"}).click();
  await expect(lineup).toHaveAttribute("aria-busy","false");
  const redrawn = await lineup.locator("tbody tr").evaluateAll(rows => rows.map(row => row.getAttribute("data-video-id")));
  expect(redrawn).not.toEqual(ids);
  await lobby.getByLabel("Name",{exact:true}).fill("Lobby draw");
  expect(await lineup.locator("tbody tr").evaluateAll(rows => rows.map(row => row.getAttribute("data-video-id")))).toEqual(redrawn);
  await lobby.getByRole("button", {name:"Create Bracket",exact:true}).click();
  await expect(lobby).toHaveCount(0);
  const saved = await page.evaluate(async () => {
    const path = "/src/renderer/apiMock.ts", {api} = await import(path);
    const summaries = await api.invoke("hololive:brackets:list", null);
    return Promise.all(summaries.map((summary:{id:string}) => api.invoke("hololive:brackets:get",{bracketId:summary.id})));
  });
  expect(saved).toHaveLength(1);
  expect(new Set(saved[0].entries.map((entry:{youtubeVideoId:string}) => entry.youtubeVideoId))).toEqual(new Set(redrawn));
});

test("loads an older bracket preset using the current filters without rewriting it", async ({ page }) => {
  const key = "hololive.bracketPresets";
  const olderPreset = JSON.stringify({ schema: 1, presets: [{
    id: "older-preset", name: "Older preset", size: "RO16", format: "double_elimination", generationStyle: "top_songs",
    filters: {
      dateBasis: "video_upload", talentStatuses: ["active"], excludeTopViewedPerTalent: true,
      excludeBeforeDate: "2020-01-01", excludeAfterDate: "2022-12-31",
      historyParticipation: "top8", excludePreviousFinalists: true, excludePreviousChampions: true
    }
  }] });
  await page.evaluate(async ({ key, olderPreset }) => {
    const path = "/src/renderer/apiMock.ts", { api } = await import(path);
    await api.invoke("settings:set", { key, value: olderPreset });
    const original = api.invoke.bind(api);
    api.invoke = (channel: string, payload: any) => {
      if (channel === "hololive:brackets:preview") (window as any).lobbyLatestPreview = payload;
      return original(channel, payload);
    };
  }, { key, olderPreset });
  await page.getByRole("link", { name: "Bracket", exact: true }).click();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const lobby = page.getByRole("dialog", { name: "Create bracket" });
  const preset = lobby.getByRole("button", { name: "Older preset", exact: true });
  await preset.click();
  await expect(preset).toHaveAttribute("aria-pressed", "true");
  await expect(lobby.getByRole("region", { name: "Live entrant lineup" })).toHaveAttribute("aria-busy", "false");
  const filters = await page.evaluate(() => (window as any).lobbyLatestPreview.filters);
  expect(filters).toMatchObject({ dateBasis: "song_release", historyParticipation: "top8", excludePreviousFinalists: true, excludePreviousChampions: false });
  expect(filters).not.toHaveProperty("talentStatuses");
  expect(filters).not.toHaveProperty("excludeTopViewedPerTalent");
  const stored = await page.evaluate(async key => {
    const path = "/src/renderer/apiMock.ts", { api } = await import(path);
    return (await api.invoke("settings:get", null))[key];
  }, key);
  expect(stored).toBe(olderPreset);
});

test("aligns the popularity label with the dropdown and saves an adjustable cutoff", async ({ page }) => {
  await page.getByRole("link", { name: "Bracket", exact: true }).click();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const lobby = page.getByRole("dialog", { name: "Create bracket" });
  await lobby.getByLabel("Year or year range").fill("2020-2022");
  await lobby.getByRole("button", { name: /Extra options/ }).click();
  const popularity = lobby.getByRole("combobox", { name: "Popularity", exact: true });
  const slider = lobby.getByRole("slider", { name: "Popularity cutoff" });
  const amount = lobby.getByRole("spinbutton", { name: "Popularity amount" });
  await popularity.selectOption("least");
  await expect(slider).toHaveValue("25");
  const dropdownBox = (await popularity.boundingBox())!;
  const labelBox = (await lobby.getByText("Popularity", { exact: true }).boundingBox())!;
  expect(Math.abs(labelBox.y + labelBox.height / 2 - dropdownBox.y - dropdownBox.height / 2)).toBeLessThan(2);
  expect((await slider.boundingBox())!.y).toBeGreaterThan(dropdownBox.y + dropdownBox.height);
  await lobby.getByRole("button", { name: "Songs", exact: true }).click();
  await expect(amount).toHaveValue("60");
  await amount.fill("33");
  await amount.press("Tab");
  await expect(slider).toHaveValue("33");
  await lobby.getByRole("button", { name: "Percentage", exact: true }).click();
  await expect(amount).toHaveValue("13.75");
  await slider.press("ArrowRight");
  await expect(amount).toHaveValue("13.76");

  await lobby.getByRole("button", { name: "Save preset", exact: true }).click();
  const input = lobby.getByLabel("Preset name", { exact: true });
  await input.fill("Deep cuts");
  await input.press("Enter");
  const preset = lobby.getByRole("button", { name: "Deep cuts", exact: true });
  await expect(preset).toHaveAttribute("aria-pressed", "true");
  await lobby.getByRole("button", { name: "Reset filters" }).click();
  await expect(popularity).toHaveValue("");
  await expect(slider).toHaveCount(0);
  await preset.click();
  await expect(popularity).toHaveValue("least");
  await expect(slider).toHaveValue("13.76");
  await expect(lobby.getByLabel("Year or year range")).toHaveValue("2020-2022");
});

test("keeps individually picked lineup songs across filters, redraws, and creation", async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 760 });
  await page.getByRole("link", { name: "Bracket", exact: true }).click();
  await page.getByRole("button", { name: "Create", exact: true }).click();
  const lobby = page.getByRole("dialog", { name: "Create bracket" });
  const lineup = lobby.getByRole("region", { name: "Live entrant lineup" });
  const rows = lineup.locator("tbody tr");
  const readIds = () => rows.evaluateAll(items => items.map(row => row.getAttribute("data-video-id")));
  const reserve = lineup.locator("header").getByRole("button", { name: "Reserve songs", exact: true });
  const done = lineup.getByRole("button", { name: "Done selecting songs" });
  await lobby.getByRole("combobox", { name: "Bracket size" }).selectOption("RO16");
  await lobby.getByRole("radio", { name: "Random Songs", exact: true }).click();
  await lobby.getByLabel("Year or year range").fill("2020");
  await expect(reserve).toBeEnabled();
  const original = await readIds();
  const initialRowBox = (await rows.first().boundingBox())!;
  const reserveBox = (await reserve.boundingBox())!;
  await expect(rows.first().getByRole("link")).toBeVisible();
  await reserve.click();
  await expect(lineup.getByRole("checkbox")).toHaveCount(16);
  await expect(lineup.getByRole("spinbutton")).toHaveCount(0);
  await expect(rows.first().getByRole("link")).toHaveCount(0);
  expect(await done.boundingBox()).toEqual(reserveBox);
  expect(await rows.first().boundingBox()).toEqual(initialRowBox);
  const firstChoice = rows.first().getByRole("checkbox");
  const choiceBox = (await firstChoice.boundingBox())!;
  const choiceCell = (await rows.first().getByRole("cell").first().boundingBox())!;
  const choiceHeading = (await lineup.getByRole("columnheader", { name: "Keep song" }).locator("svg").boundingBox())!;
  expect(choiceBox.width).toBe(15);
  expect(Math.abs(choiceCell.x + choiceCell.width / 2 - choiceBox.x - choiceBox.width / 2)).toBeLessThan(1);
  expect(Math.abs(choiceCell.y + choiceCell.height / 2 - choiceBox.y - choiceBox.height / 2)).toBeLessThan(1);
  expect(Math.abs(choiceHeading.x + choiceHeading.width / 2 - choiceBox.x - choiceBox.width / 2)).toBeLessThan(1);

  const picked = [original[1], original[4], original[7]];
  await rows.nth(1).getByRole("cell").nth(1).click();
  await rows.nth(4).getByRole("checkbox").press("Space");
  await rows.nth(7).getByRole("checkbox").click();
  await expect(lineup.getByRole("checkbox", { checked: true })).toHaveCount(3);
  await expect(lineup).toHaveAttribute("aria-busy", "false");
  expect(await readIds()).toEqual(original);
  await done.click();
  await expect(lineup.getByRole("img", { name: "Kept", exact: true })).toHaveCount(3);
  await expect(rows.first().getByRole("link")).toBeVisible();

  await lobby.getByLabel("Year or year range").fill("2022");
  await lineup.getByRole("button", { name: "Redraw lineup" }).click();
  await expect(lineup).toHaveAttribute("aria-busy", "false");
  const redrawn = await readIds();
  expect(redrawn.slice(0, 3)).toEqual(picked);
  expect(redrawn.slice(3)).not.toEqual(original.slice(3));
  await expect(rows.first()).toContainText("2020-01-01");
  await expect(rows.nth(3)).toContainText("2022-01-01");

  await reserve.click();
  await rows.nth(1).getByRole("checkbox").uncheck();
  await rows.nth(4).getByRole("checkbox").check();
  await rows.nth(4).getByRole("checkbox").press("Escape");
  await expect(reserve).toBeFocused();
  await expect(lineup.getByRole("img", { name: "Kept", exact: true })).toHaveCount(3);
  await expect(lineup).toHaveAttribute("aria-busy", "false");
  const finalIds = await readIds();
  expect(finalIds.slice(0, 3)).toEqual([picked[0], picked[2], redrawn[4]]);
  expect(finalIds).not.toContain(picked[1]);
  await lobby.getByRole("button", { name: "Create Bracket", exact: true }).click();
  await expect(lobby).toHaveCount(0);
  const savedIds = await page.evaluate(async () => {
    const path = "/src/renderer/apiMock.ts", { api } = await import(path);
    const [summary] = await api.invoke("hololive:brackets:list", null);
    const bracket = await api.invoke("hololive:brackets:get", { bracketId: summary.id });
    return bracket.entries.map((entry: { youtubeVideoId: string }) => entry.youtubeVideoId);
  });
  expect(new Set(savedIds)).toEqual(new Set(finalIds));
});

test("preset carousel scrolls while Save stays fixed and supports updating, copying and deleting", async ({page}) => {
  await page.getByRole("link", {name:"Bracket",exact:true}).click();
  await page.getByRole("button", {name:"Create",exact:true}).click();
  let lobby = page.getByRole("dialog", {name:"Create bracket"});
  await lobby.getByRole("button", {name:"Save preset",exact:true}).click();
  await lobby.getByLabel("Preset name",{exact:true}).fill("Preset 1");
  await lobby.getByLabel("Preset name",{exact:true}).press("Enter");
  await expect(lobby.getByRole("button", {name:"Preset 1",exact:true})).toBeVisible();
  await page.evaluate(async () => {
    const path="/src/renderer/apiMock.ts", {api}=await import(path);
    const preset=JSON.parse((await api.invoke("settings:get",null))["hololive.bracketPresets"]).presets[0];
    await api.invoke("settings:set",{key:"hololive.bracketPresets",value:JSON.stringify({schema:1,presets:Array.from({length:9},(_,i)=>({...preset,id:`preset-${i+1}`,name:`Preset ${i+1}`}))})});
  });
  await lobby.getByRole("button", {name:"Cancel",exact:true}).click();
  await page.getByRole("link", {name:"Player",exact:true}).click();
  // Let the lazy Player route mount so reopening Bracket reads the seeded presets.
  await expect(page.getByRole("button", { name: "Library", exact: true })).toBeVisible();
  await page.getByRole("link", {name:"Bracket",exact:true}).click();
  await page.getByRole("button", {name:"Create",exact:true}).click();
  lobby = page.getByRole("dialog", {name:"Create bracket"});
  const save = lobby.getByRole("button", {name:"Save preset",exact:true}), track=lobby.locator(".preset-carousel-track");
  await expect(lobby.getByRole("button", {name:"Next presets"})).toBeEnabled();
  const initialSaveBox=await save.boundingBox();
  expect((await lobby.locator(".bracket-preset-strip").boundingBox())!.height).toBeLessThanOrEqual(56);
  const firstCard = await lobby.getByRole("button", {name:"Preset 1",exact:true}).boundingBox();
  await page.mouse.move(firstCard!.x+firstCard!.width-10,firstCard!.y+firstCard!.height/2);
  await page.mouse.down();
  await page.mouse.move(firstCard!.x-90,firstCard!.y+firstCard!.height/2,{steps:10});
  await page.mouse.up();
  await expect.poll(() => track.evaluate(element => element.scrollLeft)).toBeGreaterThan(10);
  await expect(lobby.getByRole("button", {name:"Preset 1",exact:true})).toHaveAttribute("aria-pressed","false");
  await lobby.getByRole("button", {name:"Next presets"}).click();
  await expect.poll(() => track.evaluate(element => element.scrollLeft)).toBeGreaterThan(100);
  expect((await save.boundingBox())!.x).toBe(initialSaveBox!.x);
  await lobby.getByRole("button", {name:"Preset 9",exact:true}).click();
  await lobby.getByRole("combobox", {name:"Bracket size"}).selectOption("RO16");
  await save.click();
  await expect(lobby.getByLabel("Preset name",{exact:true})).toHaveValue("Preset 9");
  await save.click();
  await expect(lobby.getByRole("button", {name:"Preset 9",exact:true})).toHaveAttribute("aria-pressed","true");
  await save.click();
  await lobby.getByLabel("Preset name",{exact:true}).press("Escape");
  await expect(lobby).toBeVisible();
  await expect(save).toBeFocused();
  await save.click();
  await lobby.getByLabel("Preset name",{exact:true}).fill("New copy");
  await save.click();
  await expect(lobby.getByRole("button", {name:"New copy",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect(lobby.getByRole("button", {name:"Preset 9",exact:true})).toHaveCount(1);
  await lobby.getByRole("button", {name:"Delete preset New copy",exact:true}).click();
  await expect(lobby.getByRole("button", {name:"New copy",exact:true})).toHaveCount(0);
  await expect(lobby.locator("[title]")).toHaveCount(0);
  await expect(lobby.getByText(/Cover clash|Surprise me|Top of the year/)).toHaveCount(0);
});

test("a failed preset save preserves existing stored presets and can be retried", async ({page}) => {
  await page.evaluate(async () => {
    const path="/src/renderer/apiMock.ts", {api}=await import(path),original=api.invoke.bind(api);
    let fail=true;
    api.invoke=(channel:string,payload:any)=>{
      if(channel==="settings:set"&&payload.key==="hololive.bracketPresets"&&fail){fail=false;return Promise.reject(new Error("Save failed."));}
      return original(channel,payload);
    };
  });
  await page.getByRole("link", {name:"Bracket",exact:true}).click();
  await page.getByRole("button", {name:"Create",exact:true}).click();
  const lobby=page.getByRole("dialog", {name:"Create bracket"});
  await lobby.getByRole("button", {name:"Save preset",exact:true}).click();
  await lobby.getByLabel("Preset name",{exact:true}).fill("My filters");
  await lobby.getByLabel("Preset name",{exact:true}).press("Enter");
  await expect(lobby.getByRole("alert")).toContainText("Save failed.");
  await expect(lobby.getByRole("button", {name:"My filters",exact:true})).toHaveCount(0);
  const stored=await page.evaluate(async()=>{const path="/src/renderer/apiMock.ts",{api}=await import(path);return(await api.invoke("settings:get",null))["hololive.bracketPresets"];});
  expect(stored).toBeUndefined();
  await lobby.getByRole("button", {name:"Save preset",exact:true}).click();
  await expect(lobby.getByRole("button", {name:"My filters",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect(lobby.getByRole("alert")).toHaveCount(0);
});

test("live lineup discards slow responses for previous filters", async ({page}) => {
  await page.evaluate(async () => {
    const path = "/src/renderer/apiMock.ts";
    const {api} = await import(path), original = api.invoke.bind(api);
    const state = window as unknown as {lobbySlowStarted:boolean;lobbySlowFinished:boolean};
    api.invoke = async (channel:string,payload:any) => {
      if(channel === "hololive:brackets:preview" && payload.filters?.excludeBeforeDate === "2020-01-01") {
        state.lobbySlowStarted = true;
        await new Promise(resolve => setTimeout(resolve,900));
        const result = await original(channel,payload);state.lobbySlowFinished = true;return result;
      }
      return original(channel,payload);
    };
  });
  await page.getByRole("link", {name:"Bracket",exact:true}).click();
  await page.getByRole("button", {name:"Create",exact:true}).click();
  const lobby = page.getByRole("dialog", {name:"Create bracket"}), lineup = lobby.getByRole("region", {name:"Live entrant lineup"});
  await lobby.getByLabel("Year or year range").fill("2020");
  await page.waitForFunction(() => (window as unknown as {lobbySlowStarted:boolean}).lobbySlowStarted);
  await lobby.getByLabel("Year or year range").fill("2022");
  await expect(lineup).toHaveAttribute("aria-busy","false");
  await expect(lineup.locator("tbody tr").first()).toContainText("2022-01-01");
  await page.waitForFunction(() => (window as unknown as {lobbySlowFinished:boolean}).lobbySlowFinished);
  await expect(lineup.locator("tbody tr").first()).toContainText("2022-01-01");
  await lobby.getByRole("button", {name:"Cancel",exact:true}).click();
  await expect(page.locator(".hololive-bracket-empty")).toContainText("No saved brackets yet");
});

test("lobby keeps its controls and footer inside compact desktop windows", async ({page}) => {
  await page.getByRole("link", {name:"Bracket",exact:true}).click();
  await page.getByRole("button", {name:"Create",exact:true}).click();
  const lobby = page.getByRole("dialog", {name:"Create bracket"});
  for (const viewport of [{width:1440,height:900},{width:1280,height:720},{width:960,height:600}]) {
    await page.setViewportSize(viewport);
    const box = await lobby.boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(10);expect(box!.y).toBeGreaterThanOrEqual(28);
    expect(box!.x+box!.width).toBeLessThanOrEqual(viewport.width-10);
    expect(box!.y+box!.height).toBeLessThanOrEqual(viewport.height-8);
    expect(await lobby.evaluate(element => element.scrollWidth<=element.clientWidth)).toBe(true);
    await expect(lobby.getByRole("button", {name:"Create Bracket",exact:true})).toBeInViewport();
  }
  await lobby.getByRole("button", {name:/Extra options/}).click();
  await expect(lobby.getByRole("combobox", {name:"History rule"})).toBeVisible();
  await lobby.getByRole("checkbox", {name:"Balance originals / covers",exact:true}).check();
  await expect(lobby.getByRole("button", {name:/Extra options/})).toContainText("1");
  await expect(lobby.getByRole("button", {name:"Create Bracket",exact:true})).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(lobby).toHaveCount(0);
  await expect(page.getByRole("button", {name:"Create",exact:true})).toBeFocused();
});

async function bracketVerticalFitGap(viewport: Locator): Promise<number> {
  return viewport.evaluate((element) => {
    const viewportRect = element.getBoundingClientRect();
    const paddingBottom = Number.parseFloat(window.getComputedStyle(element).paddingBottom || "0");
    const matchBottom = Math.max(
      ...Array.from(element.querySelectorAll<HTMLElement>(".hololive-bracket-match-body")).map(
        (match) => match.getBoundingClientRect().bottom
      )
    );
    return viewportRect.bottom - paddingBottom - matchBottom;
  });
}

async function bracketHorizontalFitGap(viewport: Locator): Promise<number> {
  return viewport.evaluate((element) => {
    const viewportRect = element.getBoundingClientRect();
    const paddingRight = Number.parseFloat(window.getComputedStyle(element).paddingRight || "0");
    const contentRight = Math.max(
      ...Array.from(
        element.querySelectorAll<HTMLElement>(
          ".hololive-bracket-round > header, .hololive-bracket-match-body, .hololive-bracket-champion-strip"
        )
      ).map((content) => content.getBoundingClientRect().right)
    );
    return viewportRect.right - paddingRight - contentRight;
  });
}

async function bracketPanPoint(viewport: Locator): Promise<{ x: number; y: number }> {
  return viewport.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    for (let y = rect.top + 30; y < rect.bottom - 30; y += 24) {
      for (let x = rect.left + 30; x < rect.right - 30; x += 24) {
        const target = document.elementFromPoint(x, y);
        if (
          target &&
          element.contains(target) &&
          !target.closest("button, input, select, a, [data-bracket-selectable-text]")
        ) {
          return { x, y };
        }
      }
    }
    throw new Error("Could not find a bracket pan surface.");
  });
}

test.beforeEach(async ({ page }) => {
  await page.route(/https:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/.*/, async (route) => {
    await route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Mock YouTube</title>" });
  });
  await page.addInitScript(() => {
    const targetWindow = window as typeof window & {
      __holoshelfYoutubePlayCount?: number;
      __holoshelfYoutubeLastVideoId?: string | null;
      __holoshelfYoutubeEmitEnded?: () => void;
      __holoshelfYoutubeEmitError?: (code: number) => void;
      YT?: {
        Player: new (
          element: HTMLElement,
          options: {
            videoId?: string;
            events?: {
              onReady?: () => void;
              onStateChange?: (event: { data: number }) => void;
              onError?: (event: { data: number }) => void;
            };
          }
        ) => {
          loadVideoById(videoId: string): void;
          playVideo(): void;
          pauseVideo(): void;
          destroy(): void;
        };
        PlayerState: {
          ENDED: number;
          PLAYING: number;
          PAUSED: number;
        };
      };
    };

    targetWindow.__holoshelfYoutubePlayCount = 0;
    targetWindow.__holoshelfYoutubeLastVideoId = null;
    targetWindow.__holoshelfYoutubeEmitEnded = undefined;

    type MockYouTubeEvents = {
      onReady?: () => void;
      onStateChange?: (event: { data: number }) => void;
      onError?: (event: { data: number }) => void;
    };

    function getVideoIdFromElement(element: HTMLElement): string | null {
      if (!(element instanceof HTMLIFrameElement)) {
        return null;
      }

      const match = element.src.match(/\/embed\/([^?]+)/);
      return match?.[1] ? decodeURIComponent(match[1]) : null;
    }

    class MockYouTubePlayer {
      private videoId: string | null;
      private playerState = -1;
      private position = 12;
      private volume = 65;
      private muted = false;
      getDuration() { return 180; }
      getCurrentTime() { return this.position; }
      getVolume() { return this.volume; }
      isMuted() { return this.muted; }
      mute() { this.muted = true; }
      unMute() { this.muted = false; }
      seekTo(value: number) { this.position = value; this.element.dataset.seek = String(value); }
      setVolume(value: number) { this.volume = value; this.element.dataset.volume = String(value); }
      private readonly events?: MockYouTubeEvents;
      private readonly element: HTMLElement;

      constructor(element: HTMLElement, options: { videoId?: string; events?: MockYouTubeEvents }) {
        this.element = element;
        this.videoId = options.videoId ?? getVideoIdFromElement(element);
        this.events = options.events;
        if (!(element instanceof HTMLIFrameElement)) {
          const iframe = document.createElement("iframe");
          iframe.src = `https://www.youtube.com/embed/${encodeURIComponent(this.videoId ?? "")}?enablejsapi=1&origin=${encodeURIComponent(window.location.origin)}`;
          iframe.title = "Hololive YouTube player";
          element.appendChild(iframe);
        }
        targetWindow.__holoshelfYoutubeLastVideoId = this.videoId;
        targetWindow.__holoshelfYoutubeEmitError = code => this.events?.onError?.({data: code});
        targetWindow.__holoshelfYoutubeEmitEnded = () => {
          this.playerState = 0;
          this.events?.onStateChange?.({ data: 0 });
        };
        window.setTimeout(() => this.events?.onReady?.(), 0);
      }

      loadVideoById(videoId: string) {
        this.videoId = videoId;
        this.playerState = -1;
        targetWindow.__holoshelfYoutubeLastVideoId = videoId;
      }

      playVideo() {
        this.playerState = 1;
        targetWindow.__holoshelfYoutubePlayCount = (targetWindow.__holoshelfYoutubePlayCount ?? 0) + 1;
        targetWindow.__holoshelfYoutubeLastVideoId = this.videoId;
        this.events?.onStateChange?.({ data: 1 });
      }

      pauseVideo() {
        this.playerState = 2;
        this.events?.onStateChange?.({ data: 2 });
      }

      destroy() {
        this.element.parentElement?.removeChild(this.element);
      }
    }

    targetWindow.YT = {
      Player: MockYouTubePlayer,
      PlayerState: {
        ENDED: 0,
        PLAYING: 1,
        PAUSED: 2
      }
    };
  });
  await page.goto("/#/module/hololive");
});

test("@smoke retains the silent catalog update preference while navigating", async ({ page }) => {
  await page.getByRole("link", {name: "Settings", exact: true}).click();
  const preference = page.getByRole("checkbox", {name: "Automatically keep songs and stats up to date"});
  await expect(preference).toBeChecked();
  await preference.uncheck();
  await expect(preference).not.toBeChecked();
  await page.getByRole("link", {name: "Player", exact: true}).click();
  await page.getByRole("link", {name: "Settings", exact: true}).click();
  await expect(preference).not.toBeChecked();
  await preference.check();
  await expect(preference).toBeChecked();
});

test("@smoke renders the Hololive tier list route", async ({ page }) => {
  await expect(page.locator(".topbar")).toHaveCount(0);
  await expect(page.locator(".search-box")).toHaveCount(0);
  await expect(page.locator(".path-chip")).toHaveCount(0);
  await expect(page.locator(".hololive-heading")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Hololive" })).toHaveCount(0);
  await expect(page.locator(".page")).toHaveCount(0);
  await expect(page.locator(".hololive-page.hololive-tier-layout")).toHaveCount(1);
  await expect(page.locator(".hololive-page > .hololive-tier-layout")).toHaveCount(0);
  await expect(page.locator(".hololive-tier-layout .hololive-board-tabs")).toHaveCount(1);
  await expect(page.locator(".hololive-toolbar")).toHaveCount(0);
  await expect(page.locator(".hololive-board-tab.active")).toContainText("tier list 1");
  await expect(page.locator(".hololive-tier-row")).toHaveCount(6);
  await expect(page.locator(".hololive-idol-tile")).toHaveCount(HOLOLIVE_IDOLS.length);
  await expect(page.locator(".hololive-pool")).toContainText("Unranked");
  await expect(page.locator('.hololive-tier-label input[type="text"]').first()).toHaveValue("S");
  await expect(page.locator(".hololive-color-notch .hololive-color-input").first()).toHaveValue("#2f8fd7");
  await expect(page.getByRole("button", { name: /Clear/ })).toBeVisible();
  await expect(page.locator(".hololive-tier-tools")).toHaveCount(0);
  await expect(page.locator(".hololive-collapsed-row")).toHaveCount(0);
  await expect(page.locator(".hololive-color-notch .hololive-color-input")).toHaveCount(6);
  await expect(page.locator(".hololive-tier-label-resizer")).toHaveCount(6);
  await expect(page.locator(".hololive-tier-delete-button")).toHaveCount(6);
  await expect(page.locator(".hololive-tier-add-button")).toHaveCount(12);
  await expect(page.locator('section[aria-label="Tier board controls"]')).toHaveCount(0);
  await expect(page.locator(".hololive-pool")).toHaveCSS("border-top-width", "1px");
  await expect(page.locator(".hololive-pool-dropzone")).toHaveCSS("border-top-width", "0px");
  await expect(page.locator(".hololive-size-control")).toHaveCount(0);
  await expect(page.locator(".hololive-pool-actions")).toContainText("Sort");
  await expect(page.locator(".hololive-pool-actions")).toContainText("Clear");
  await expect(page.locator(".hololive-pool-actions")).toContainText("Icons");

  const boardBox = await page.locator(".hololive-tier-board").boundingBox();
  const poolBox = await page.locator(".hololive-pool").boundingBox();
  const rowBox = await page.locator(".hololive-tier-row").first().boundingBox();
  const firstTabBox = await page.locator(".hololive-board-tab.active").boundingBox();
  const firstResizerBox = await page.locator(".hololive-tier-label-resizer").first().boundingBox();

  expect(boardBox?.width).toBeGreaterThan(800);
  expect(Math.abs((rowBox?.height ?? 0) - 76)).toBeLessThanOrEqual(1);
  expect(firstTabBox?.x ?? 999).toBeLessThan(32);
  expect((firstResizerBox?.x ?? 0) - (firstTabBox?.x ?? 0)).toBeGreaterThan(40);
  expect(poolBox?.height).toBeGreaterThan(100);
});

test("@smoke shows installed update notes and acknowledges them", async ({ page }) => {
  await page.goto("/?updatePreview=1#/module/hololive");

  const dialog = page.getByRole("dialog", { name: "What's new in Holoshelf 1.1.7" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Official song removals now carry into installed libraries");
  await expect(dialog).toContainText("Playlists, ratings, brackets, and custom imports remain protected");

  await dialog.getByRole("button", { name: "Got it" }).click();
  await expect(dialog).toHaveCount(0);
});

test("renders bracket result exports with bounded layouts for every bracket size", async ({ page }) => {
  const thumbnailPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64"
  );
  await page.route("https://i.ytimg.com/**", (route) =>
    route.fulfill({
      body: thumbnailPng,
      contentType: "image/png",
      headers: {
        "access-control-allow-origin": "*"
      }
    })
  );

  const results = await page.evaluate(async () => {
    const { calculateHololiveBracketExportLayout, renderHololiveBracketExportPng } = await import(
      "/src/renderer/lib/hololiveBracketExport.ts"
    );

    function roundLabel(size: number, roundIndex: number) {
      const roundSize = size / 2 ** roundIndex;
      if (roundSize === 2) {
        return "Final";
      }
      if (roundSize === 4) {
        return "Semi Final";
      }
      if (roundSize === 8) {
        return "Quarter Final";
      }
      return `Round of ${roundSize}`;
    }

    function makeEntry(index: number, size: number) {
      return {
        id: `entry-${index}`,
        bracketId: `export-${size}`,
        slotIndex: index,
        youtubeVideoId: "exportthumb",
        title: `Export Song ${index + 1}`,
        songName: null,
        topicId: "Original_Song" as const,
        youtubeUrl: "https://www.youtube.com/watch?v=exportthumb",
        channelName: "Export Channel",
        idolId: `idol-${index % 8}`,
        idolName: `Talent ${index % 8}`,
        canonicalPerformanceKey: `export-song-${index}`,
        viewCount: 1_000_000 + index,
        publishedAt: "2026-01-01T00:00:00.000Z",
        durationSeconds: 210
      };
    }

    function makeBracket(size: number) {
      const entries = Array.from({ length: size }, (_, index) => makeEntry(index, size));
      const byId = new Map(entries.map((entry) => [entry.id, entry]));
      let activeEntryIds = entries.map((entry) => entry.id);
      const rounds = [];
      let roundIndex = 0;

      while (activeEntryIds.length > 1) {
        const winners = [];
        const matches = [];
        for (let index = 0; index < activeEntryIds.length; index += 2) {
          const entryA = byId.get(activeEntryIds[index]);
          const entryB = byId.get(activeEntryIds[index + 1]);
          if (!entryA || !entryB) {
            continue;
          }
          winners.push(entryA.id);
          matches.push({
            id: `r${roundIndex}-m${index / 2}`,
            bracketId: `export-${size}`,
            roundIndex,
            matchIndex: index / 2,
            entryA,
            entryB,
            winnerEntryId: entryA.id,
            winner: entryA,
            completedAt: "2026-01-02T00:00:00.000Z",
            updatedAt: "2026-01-02T00:00:00.000Z"
          });
        }
        rounds.push({
          roundIndex,
          label: roundLabel(size, roundIndex),
          matches
        });
        activeEntryIds = winners;
        roundIndex += 1;
      }

      return {
        id: `export-${size}`,
        name: `Export RO${size}`,
        size: `RO${size}`,
        generationStyle: "random",
        generationFilters: {},
        seed: "export-test",
        status: "completed",
        currentMatchId: null,
        currentMatch: null,
        champion: entries[0],
        entries,
        rounds,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z"
      };
    }

    function makeDoubleBracket(size: number) {
      const entries = Array.from({ length: size }, (_, index) => makeEntry(index, size));
      let globalRoundIndex = 0;
      let playOrder = 0;
      const makeStageRound = (
        stage: "winners" | "losers" | "grand_final",
        stageRoundIndex: number,
        matchCount: number
      ) => {
        const matches = Array.from({ length: matchCount }, (_, matchIndex) => {
          const entryA = entries[0];
          const entryB = entries[(matchIndex + stageRoundIndex + 1) % entries.length];
          return {
            id: `${stage}-${stageRoundIndex}-${matchIndex}`,
            bracketId: `export-double-${size}`,
            roundIndex: globalRoundIndex,
            matchIndex,
            stage,
            stageRoundIndex,
            playOrder: playOrder++,
            lateRoundWeight: stage === "grand_final" ? 1.5 : 0,
            engineMatchId: playOrder,
            entryA,
            entryB,
            winnerEntryId: entryA.id,
            winner: entryA,
            completedAt: "2026-01-02T00:00:00.000Z",
            updatedAt: "2026-01-02T00:00:00.000Z"
          };
        });
        const label =
          stage === "winners"
            ? roundLabel(size, stageRoundIndex)
            : stage === "losers"
              ? `Losers Round ${stageRoundIndex + 1}`
              : "Grand Final";
        const round = { roundIndex: globalRoundIndex, stage, stageRoundIndex, label, matches };
        globalRoundIndex += 1;
        return round;
      };
      const rounds = [];
      const winnerRoundCount = Math.log2(size);
      for (let index = 0; index < winnerRoundCount; index += 1) {
        rounds.push(makeStageRound("winners", index, size / 2 ** (index + 1)));
      }
      const loserCounts = [];
      for (let count = size / 4; count >= 1; count /= 2) {
        loserCounts.push(count, count);
      }
      loserCounts.forEach((count, index) => rounds.push(makeStageRound("losers", index, count)));
      rounds.push(makeStageRound("grand_final", 0, 1));
      return {
        id: `export-double-${size}`,
        name: `Export Double RO${size}`,
        size: `RO${size}`,
        format: "double_elimination",
        generationStyle: "random_songs",
        generationFilters: {},
        seed: "export-double-test",
        status: "complete",
        currentMatchId: null,
        currentMatch: null,
        champion: entries[0],
        entries,
        rounds,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-02T00:00:00.000Z"
      };
    }

    function measureDataUrl(dataUrl: string) {
      return new Promise<{ width: number; height: number }>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
        image.onerror = () => reject(new Error("Could not load exported bracket image."));
        image.src = dataUrl;
      });
    }

    const sizes = [16, 32, 64, 128, 256];
    const rendered = [];
    for (const size of sizes) {
      const bracket = makeBracket(size);
      const baseMatches = Math.max(1, bracket.rounds[0].matches.length / 2);
      const layout = calculateHololiveBracketExportLayout(bracket.rounds.length - 1, baseMatches);
      const dataUrl = await renderHololiveBracketExportPng(bracket as never);
      rendered.push({
        size,
        layoutWidth: layout.width,
        layoutHeight: layout.height,
        image: await measureDataUrl(dataUrl)
      });
    }
    const doubleRendered = [];
    for (const size of sizes) {
      const dataUrl = await renderHololiveBracketExportPng(makeDoubleBracket(size) as never);
      doubleRendered.push({ size, image: await measureDataUrl(dataUrl) });
    }
    return { single: rendered, double: doubleRendered };
  });

  for (const result of results.single) {
    expect(result.image.width).toBe(Math.ceil(result.layoutWidth * 1.25));
    expect(result.image.height).toBe(Math.ceil(result.layoutHeight * 1.25));
    expect(result.image.width).toBeLessThanOrEqual(8192);
    expect(result.image.height).toBeLessThanOrEqual(8192);
  }
  expect(results.single[0].image.width).toBeLessThan(results.single[1].image.width);
  expect(results.single.at(-1)?.image.width).toBeLessThan(3000);
  for (const result of results.double) {
    expect(result.image.width).toBeGreaterThan(0);
    expect(result.image.height).toBeGreaterThan(0);
    expect(result.image.width).toBeLessThanOrEqual(8192);
    expect(result.image.height).toBeLessThanOrEqual(8192);
  }
});

test("adds a custom talent from a channel handle", async ({ page }) => {
  await page.getByRole("link", { name: "Custom Import" }).click();
  await expect(page).toHaveURL(/\/module\/hololive\/custom-import/);
  await expect(page.locator(".hololive-custom-import-layout")).toBeVisible();
  await expect(page.locator(".hololive-custom-import-page.hololive-custom-import-layout")).toHaveCount(1);
  await expect(page.locator(".hololive-custom-import-page > .hololive-custom-import-layout")).toHaveCount(0);
  await expect(page.locator(".hololive-custom-talent-row")).toHaveCount(0);

  await page.getByLabel("Channel").fill("@SoradukiTyra");
  await page.getByLabel("Overview image").fill(
    "https://static.wikia.nocookie.net/virtualyoutuber/images/c/cc/ReawakeR_Tyra.jpg/revision/latest?cb=20260516193557"
  );
  await page.getByRole("button", { name: "Resolve" }).click();
  await expect(page.locator(".hololive-talent-preview")).toContainText("Soraduki Tyra");
  await expect(page.locator(".hololive-talent-preview")).toContainText("UCdQYcUyffHZoz0KOwuiG0lQ");

  await page.getByRole("button", { name: "Save" }).click();
  const customRow = page.locator(".hololive-custom-talent-row").filter({ hasText: "Soraduki Tyra" });
  await expect(customRow).toBeVisible();
  await expect(customRow).toContainText("Independents");
  await expect(customRow).toContainText("42,100");

  await page.getByRole("button", { name: "Refresh All" }).click();
  await expect(page.locator(".hololive-action-toast")).toContainText("Custom refresh complete");
  await expect(page.locator(".hololive-action-toast")).toContainText("view counts");

  await page.getByRole("link", { name: "Tier List" }).click();
  await expect(page.locator(".hololive-pool .hololive-idol-tile")).toHaveCount(HOLOLIVE_IDOLS.length + 1);
  await expect(page.locator('.hololive-pool .hololive-idol-tile[data-idol-id="custom-soraduki-tyra"]')).toBeVisible();
});

test("@smoke requires complete custom song metadata before import save", async ({ page }) => {
  await page.getByRole("link", { name: "Custom Import" }).click();
  await page.getByRole("button", { name: "Import Song" }).click();
  const sheet = page.locator(".hololive-custom-song-sheet");
  const saveButton = sheet.getByRole("button", { name: "Save" });

  await expect(sheet).toBeVisible();
  await expect(saveButton).toBeDisabled();

  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await page.getByRole("button", { name: "Import Song" }).click();
  await expect(sheet).toBeVisible();
  await page.locator(".hololive-custom-song-panel").click({ position: { x: 4, y: 4 } });
  await expect(sheet).toBeHidden();
  await page.getByRole("button", { name: "Import Song" }).click();
  await expect(sheet).toBeVisible();

  await sheet.getByLabel("YouTube link").fill("https://youtu.be/manual12345");
  await sheet.getByLabel("Title").fill("Manual Import Song");
  await sheet.getByRole("button", { name: "Choose owners" }).click();
  await page.getByRole("button", { name: "Tokino Sora" }).click();
  await sheet.getByLabel("Channel").fill("Manual Channel");
  await expect(saveButton).toBeDisabled();

  await sheet.getByLabel("Published").fill("not a date");
  await expect(saveButton).toBeDisabled();
  await sheet.getByLabel("Published").fill("2026-07-01");
  await expect(saveButton).toBeEnabled();

  // Manually completed fields cannot bypass a known missing availability-verification key.
  await sheet.getByRole("button", { name: "Load", exact: true }).click();
  await expect(sheet.getByText("Key required", { exact: true })).toBeVisible();
  await expect(sheet.getByRole("status")).toContainText("Add it in Settings");
  await expect(saveButton).toBeDisabled();
  await expect(saveButton).toHaveAttribute("title", /YouTube API key/);
  await expect(page.locator(".hololive-action-toast")).not.toContainText("Manual import ready");

  await sheet.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Import Song" }).click();
  const apiSheet = page.locator(".hololive-custom-song-sheet");
  const apiSaveButton = apiSheet.getByRole("button", { name: "Save" });
  await apiSheet.getByLabel("YouTube link").fill("https://youtu.be/apiSong1234");
  await apiSheet.getByRole("button", { name: "Load" }).click();
  await expect(apiSheet.getByLabel("Title")).toHaveValue("Mock Imported Song");
  await expect(apiSheet.getByLabel("Channel")).toHaveValue("Mock Import Channel");
  await apiSheet.getByRole("button", { name: "Choose owners" }).click();
  await page.getByRole("button", { name: "Tokino Sora" }).click();
  await expect(apiSaveButton).toBeEnabled();
  await apiSaveButton.click();
  await expect(apiSheet).toBeHidden();

  const customSongRow = page.locator(".hololive-custom-song-row").filter({ hasText: "Mock Imported Song" });
  await expect(customSongRow).toBeVisible();
  await customSongRow.getByRole("button", { name: /Edit/ }).click();
  await expect(page.locator(".hololive-custom-song-sheet")).toContainText("Edit Song");
});

test("@smoke creates and plays through a Hololive bracket matchup", async ({ page }) => {
  await page.route("https://i.ytimg.com/vi/**/maxresdefault.jpg", async (route) => {
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="90"><rect width="120" height="90" fill="#777"/></svg>'
    });
  });
  await page.route("https://i.ytimg.com/vi/**/maxres1.jpg", async (route) => {
    await route.fulfill({
      contentType: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#7b62c6"/></svg>'
    });
  });
  await page.getByRole("link", { name: "Player" }).click();
  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  await page.getByTitle("Create playlist").click();
  await page.getByLabel("New playlist name").fill("Arena Picks");
  await page.getByTitle("Create new playlist").click();
  await expect(page.locator(".hololive-playlist-stack")).toContainText("Arena Picks");
  await page.locator(".hololive-action-toast").filter({ hasText: "Playlist created" }).click();
  await expect(page.locator(".hololive-action-toast")).toHaveCount(0);

  await page.getByRole("link", { name: "Bracket" }).click();
  await expect(page).toHaveURL(/\/module\/hololive\/bracket/);
  await expect(page.locator(".hololive-bracket-layout")).toBeVisible();
  await expect(page.locator(".hololive-bracket-page.hololive-bracket-layout")).toHaveCount(1);
  await expect(page.locator(".hololive-bracket-page > .hololive-bracket-layout")).toHaveCount(0);
  await expect(page.locator(".hololive-bracket-empty")).toContainText("No saved brackets yet");
  await expect(page.locator(".hololive-bracket-toolbar .compact-select")).toHaveCount(1);
  await expect(page.locator(".hololive-bracket-create-popover")).toHaveCount(0);

  await page.getByRole("button", { name: "Create" }).click();
  await expect(page.locator(".hololive-bracket-create-popover")).toBeVisible();
  await page.getByRole("combobox", { name: "Bracket size" }).selectOption("RO16");
  await expect(page.getByRole("combobox", { name: "Bracket size" })).toHaveValue("RO16");
  await page.getByRole("radio", { name: "Random Songs" }).click();
  await expect(page.getByRole("radio", { name: "Random Songs" })).toBeChecked();
  const createPopover = page.locator(".hololive-bracket-create-popover");
  const collapsedPopoverBox = await createPopover.boundingBox();
  const collapsedDateBox = await createPopover.getByLabel("Year or year range").boundingBox();
  const collapsedPoolBox = await createPopover.locator(".hololive-bracket-filter-row").boundingBox();
  expect(collapsedPopoverBox?.width).toBeLessThanOrEqual(841);
  await createPopover.getByRole("button", { name: /Extra options/ }).click();
  const expandedDateBox = await createPopover.getByLabel("Year or year range").boundingBox();
  const expandedPoolBox = await createPopover.locator(".hololive-bracket-filter-row").boundingBox();
  expect(Math.abs((expandedDateBox?.y ?? 0) - (collapsedDateBox?.y ?? 0))).toBeLessThanOrEqual(1);
  expect(Math.abs((expandedPoolBox?.y ?? 0) - (collapsedPoolBox?.y ?? 0))).toBeLessThanOrEqual(1);
  await expect(createPopover.getByRole("checkbox", { name: /^(Active|Alumni|Custom)$/ })).toHaveCount(0);
  await createPopover.getByRole("combobox", { name: "History rule", exact: true }).selectOption("exclude");
  await expect(createPopover.getByRole("combobox", { name: "History placement", exact: true })).toHaveValue("appeared");
  const singers = createPopover.getByRole("radiogroup", {name:"Singers",exact:true});
  await expect(singers.getByRole("radio", {name:"All",exact:true})).toBeChecked();
  await singers.getByRole("radio", {name:"Solo",exact:true}).click();
  await expect(createPopover.getByLabel("Max songs per talent")).toBeEnabled();
  await expect(createPopover.getByLabel("Max songs per talent")).toHaveValue("");
  await createPopover.getByLabel("Max songs per talent").fill("1");
  await expect(createPopover.getByRole("button", { name: /Extra options/ })).toContainText("2");
  await expect(createPopover.getByRole("checkbox", { name: "Balance originals / covers", exact:true })).not.toBeChecked();
  await page.locator(".hololive-bracket-create-popover").getByLabel("Name").fill("Singer Showdown");
  await page.getByRole("button", { name: "Create Bracket" }).click();
  const relaxedCapToast = page.locator(".hololive-action-toast").filter({ hasText: "Max per talent was relaxed" });
  await expect(relaxedCapToast).toHaveCount(0);

  const savedBracketSelect = page.getByRole("combobox", { name: "Saved bracket" });
  await expect(savedBracketSelect).toContainText("Random");
  await savedBracketSelect.click();
  await expect(page.getByRole("listbox", { name: "Saved bracket" })).toBeVisible();
  await expect(page.getByRole("option", { name: /Singer Showdown/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".hololive-bracket-arena-embed iframe")).toHaveCount(2);
  await expect(page.locator(".hololive-bracket-arena-top strong")).toContainText("Singer Showdown");
  await expect(page.locator(".hololive-bracket-arena-top span")).toContainText("Round of 16");
  await expect(page.locator(".hololive-bracket-vs-badge")).toBeVisible();
  await expect(page.getByRole("button", { name: "Fullscreen matchup" })).toBeVisible();
  await expect(page.locator(".hololive-bracket-arena-actions .hololive-song-marker-button")).toHaveCount(2);
  await expect(page.locator(".hololive-bracket-arena-actions > .hololive-bracket-action-menu > button")).toHaveCount(4);
  await page.locator(".hololive-bracket-arena-actions > .hololive-bracket-action-menu > button").nth(1).click();
  const bracketPlaylistMenu = page.getByRole("menu", { name: /Choose playlist/ });
  await expect(bracketPlaylistMenu).toBeVisible();
  await expect(bracketPlaylistMenu).toHaveCSS("display", "grid");
  await expect(bracketPlaylistMenu).toHaveCSS("border-top-style", "solid");
  await expect
    .poll(() => bracketPlaylistMenu.evaluate((element) => getComputedStyle(element).backgroundImage))
    .toContain("linear-gradient");
  await expect(page.getByRole("menuitemcheckbox", { name: /Arena Picks/ })).toBeVisible();
  await page.keyboard.press("Escape");
  const firstBracketMarker = page.locator(".hololive-bracket-arena-actions .hololive-song-marker-button").first();
  await firstBracketMarker.click();
  await page.getByRole("menuitemradio", { name: "Favorite" }).click();
  await expect(firstBracketMarker).toHaveClass(/favorite/);
  await page.getByRole("button", { name: "Bracket" }).click();
  await expect(page.locator(".hololive-bracket-status-row")).toHaveCount(0);
  await expect(page.locator(".hololive-bracket-tree")).toBeVisible();
  await expect(page.locator(".hololive-bracket-side.left .hololive-bracket-round")).toHaveCount(3);
  await expect(page.locator(".hololive-bracket-final-round")).toHaveCount(1);
  await expect(page.locator(".hololive-bracket-side.right .hololive-bracket-round")).toHaveCount(3);
  await expect(page.locator(".hololive-bracket-entry img").first()).toBeVisible();
  await expect(page.locator(".hololive-bracket-match-label").first()).toContainText("R1-1");
  await expect(page.locator(".hololive-bracket-match.current")).toHaveCount(1);
  await expect(page.locator(".hololive-bracket-round.current").first()).toBeVisible();
  await expect(page.locator(".hololive-bracket-round-state")).toHaveCount(0);
  await expect(page.locator(".hololive-bracket-tree")).toHaveCSS("padding-top", "0px");
  const bracketRoundHeader = page.locator(".hololive-bracket-round > header").first();
  await expect(bracketRoundHeader).toHaveCSS("position", "sticky");
  await expect(bracketRoundHeader).toHaveCSS("top", "0px");

  await page.getByRole("button", { name: "Play" }).click();
  await page.locator(".hololive-bracket-pick-button").first().click();
  await page.getByRole("button", { name: "Bracket" }).click();
  await expect(page.locator(".hololive-bracket-match.current .hololive-bracket-match-label")).toContainText("R1-2");
  await page.locator(".hololive-bracket-toolbar").getByRole("button", { name: /More/ }).click();
  await page.getByRole("menuitem", { name: "Undo pick" }).click();
  await expect(page.locator(".hololive-bracket-match.current .hololive-bracket-match-label")).toContainText("R1-1");

  await page.getByRole("button", { name: "Play" }).click();
  for (let index = 0; index < 8; index += 1) {
    await page.locator(".hololive-bracket-pick-button").first().click();
  }
  await expect(page.locator(".hololive-bracket-arena-meta .song-record")).toHaveCount(2);
  await expect(page.locator(".hololive-bracket-arena-meta .song-record").first()).toContainText("1-0 W-L");
  for (let index = 0; index < 7; index += 1) {
    await page.locator(".hololive-bracket-pick-button").first().click();
  }
  await expect(page.locator(".hololive-bracket-champion")).toContainText("Champion");
  await page.getByRole("button", { name: "Export" }).click();
  const exportToast = page.locator(".hololive-export-toast");
  await expect(exportToast).toContainText("Bracket image saved");
  await expect(exportToast).toContainText("mock-bracket-export.png");
  await expect(exportToast).toHaveCSS("position", "fixed");
  await expect(exportToast).toHaveCSS("top", "42px");
  await expect(exportToast.locator(".hololive-toast-progress")).toBeVisible();
  await exportToast.click();
  await expect(exportToast).toHaveCount(0);

  await page.getByRole("button", { name: "Stats" }).click();
  await expect(page.locator(".hololive-bracket-stats-view")).toBeVisible();
  await expect(page.locator(".hololive-bracket-stats-totals")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Talent View" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Song View" })).toBeEnabled();
  const overviewAwards = page.locator(".hololive-bracket-award-grid");
  await expect(overviewAwards.locator(".hololive-bracket-award-card")).toHaveCount(12);
  await expect(overviewAwards).toContainText("Top Talent");
  await expect(overviewAwards).toContainText("Most Titles");
  await expect(overviewAwards).toContainText("Most Deep Runs");
  await expect(overviewAwards).toContainText("Strength of Wins");
  await expect(overviewAwards).toContainText("Most Clutch");
  await expect(overviewAwards).toContainText("Overperformer");
  await expect(overviewAwards).toContainText("Most Wins");
  await expect(overviewAwards).toContainText("Most 2nd Places");
  await expect(overviewAwards).toContainText("Most Early Exits");
  await expect(overviewAwards).toContainText("Strength of Losses");
  await expect(overviewAwards).toContainText("Under Pressure");
  await expect(overviewAwards).toContainText("Most Reliable");
  await expect
    .poll(async () =>
      overviewAwards.locator("img").evaluateAll(
        (images) =>
          images.length > 0 &&
          images.every(
            (image) =>
              image instanceof HTMLImageElement &&
              image.complete &&
              image.naturalWidth > 0 &&
              image.naturalHeight > 0
          )
      )
    )
    .toBe(true);
  await expect
    .poll(() => overviewAwards.evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length))
    .toBe(6);

  await page.getByRole("button", { name: "Song View" }).click();
  await expect(page.getByRole("button", { name: "Song View" })).toHaveAttribute("aria-pressed", "true");
  await expect(overviewAwards.locator(".hololive-bracket-award-card.song")).toHaveCount(12);
  await expect(overviewAwards).toContainText("Top Song");
  await expect(overviewAwards).not.toContainText("Top Talent");
  await expect(overviewAwards.locator("img").first()).toHaveAttribute("src", /i\.ytimg\.com\/vi\/.*\/maxres1\.jpg/);
  await overviewAwards.locator(".hololive-bracket-award-card.song .hololive-bracket-award-body").first().hover();
  await expect(overviewAwards.locator(".hololive-bracket-award-reveal").first()).toBeVisible();
  await expect
    .poll(() => overviewAwards.evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length))
    .toBe(4);
  await page.setViewportSize({ width: 1100, height: 860 });
  await expect
    .poll(() => overviewAwards.evaluate((grid) => getComputedStyle(grid).gridTemplateColumns.split(" ").length))
    .toBe(4);
  const compactSongCardRatio = await overviewAwards
    .locator(".hololive-bracket-award-card.song .hololive-bracket-award-body")
    .first()
    .evaluate((card) => card.getBoundingClientRect().width / card.getBoundingClientRect().height);
  expect(compactSongCardRatio).toBeGreaterThan(1.7);
  expect(compactSongCardRatio).toBeLessThan(1.85);
  expect(
    await page.locator(".hololive-bracket-stats-overview.song").evaluate((overview) => overview.scrollHeight <= overview.clientHeight + 1)
  ).toBe(true);
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.getByRole("button", { name: "Talent View" }).click();
  await expect(page.getByRole("button", { name: "Talent View" })).toHaveAttribute("aria-pressed", "true");
  await expect(overviewAwards).toContainText("Top Talent");

  const statsTabs = page.locator(".hololive-bracket-stats-tabs");
  const overviewTabsBounds = await statsTabs.evaluate((tabs) => {
    const bounds = tabs.getBoundingClientRect();
    return { top: bounds.top, height: bounds.height, gap: getComputedStyle(tabs).gap };
  });
  expect(overviewTabsBounds.gap).toBe("0px");
  await page.getByRole("tab", { name: "Detailed Stats" }).click();
  await expect(page.getByRole("tab", { name: "Detailed Stats" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("group", { name: "Stats subject" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Talent View" })).toHaveAttribute("aria-pressed", "true");
  const detailedTabsBounds = await statsTabs.evaluate((tabs) => {
    const bounds = tabs.getBoundingClientRect();
    return { top: bounds.top, height: bounds.height };
  });
  expect(Math.abs(detailedTabsBounds.top - overviewTabsBounds.top)).toBeLessThan(0.5);
  expect(Math.abs(detailedTabsBounds.height - overviewTabsBounds.height)).toBeLessThan(0.5);
  const detailedTable = page.locator(".hololive-bracket-detailed-table");
  await expect(detailedTable).toBeVisible();
  await expect(detailedTable.locator("tbody tr")).not.toHaveCount(0);
  for (const heading of [
    "Talent",
    "Elo Rating",
    "Wins",
    "Titles",
    "2nd Places",
    "Deep Runs",
    "Early Exits",
    "Strength of Wins",
    "Strength of Losses",
    "Most Clutch",
    "Under Pressure",
    "Overperformer",
    "Most Reliable"
  ]) {
    await expect(page.getByRole("columnheader", { name: heading, exact: true })).toBeVisible();
  }
  const detailedScroll = page.locator(".hololive-bracket-detailed-table-scroll");
  const detailedSizing = await detailedScroll.evaluate((scroll) => {
    const table = scroll.querySelector<HTMLElement>(".hololive-bracket-detailed-table");
    const header = table?.querySelector<HTMLTableCellElement>("thead th");
    const row = table?.querySelector<HTMLTableRowElement>("tbody tr");
    const cell = row?.querySelector<HTMLTableCellElement>("td");
    return {
      fontSize: table ? getComputedStyle(table).fontSize : "",
      headerHeight: header?.getBoundingClientRect().height ?? 0,
      rowHeight: row?.getBoundingClientRect().height ?? 0,
      cellPaddingLeft: cell ? getComputedStyle(cell).paddingLeft : "",
      hasHorizontalOverflow: scroll.scrollWidth > scroll.clientWidth + 1
    };
  });
  expect(detailedSizing.fontSize).toBe("12.5px");
  expect(detailedSizing.headerHeight).toBeGreaterThanOrEqual(31);
  expect(detailedSizing.headerHeight).toBeLessThanOrEqual(33);
  expect(detailedSizing.rowHeight).toBeGreaterThanOrEqual(29);
  expect(detailedSizing.rowHeight).toBeLessThanOrEqual(31);
  expect(detailedSizing.cellPaddingLeft).toBe("10px");
  expect(detailedSizing.hasHorizontalOverflow).toBe(true);

  const stickyPositions = await detailedScroll.evaluate((scroll) => {
    scroll.scrollLeft = 360;
    const row = scroll.querySelector<HTMLTableRowElement>("tbody tr");
    const rank = row?.querySelector<HTMLTableCellElement>("td.rank");
    const talent = row?.querySelector<HTMLTableCellElement>("td.talent");
    const scrollRect = scroll.getBoundingClientRect();
    return {
      rankOffset: (rank?.getBoundingClientRect().left ?? 0) - scrollRect.left,
      talentOffset: (talent?.getBoundingClientRect().left ?? 0) - scrollRect.left
    };
  });
  expect(Math.abs(stickyPositions.rankOffset)).toBeLessThanOrEqual(2);
  expect(Math.abs(stickyPositions.talentOffset - 46)).toBeLessThanOrEqual(2);
  await detailedScroll.evaluate((scroll) => {
    scroll.scrollLeft = 0;
  });

  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect
    .poll(() => detailedScroll.evaluate((scroll) => scroll.scrollWidth <= scroll.clientWidth + 1))
    .toBe(true);
  await page.setViewportSize({ width: 1440, height: 960 });
  const ratingHeader = page.getByRole("columnheader", { name: "Elo Rating", exact: true });
  await expect(ratingHeader).toHaveAttribute("aria-sort", "descending");
  const readFirstTwoSortValues = async (cellIndex: number) =>
    detailedTable.locator("tbody tr").evaluateAll((rows, index) =>
      rows.slice(0, 2).map((row) => Number(row.querySelectorAll("td")[index]?.getAttribute("data-sort-value"))), cellIndex
    );
  const initialRatings = await readFirstTwoSortValues(2);
  expect(initialRatings[0]).toBeGreaterThanOrEqual(initialRatings[1]);
  const winsHeader = page.getByRole("columnheader", { name: "Wins", exact: true });
  await winsHeader.getByRole("button").click();
  await expect(winsHeader).toHaveAttribute("aria-sort", "descending");
  const descendingWins = await readFirstTwoSortValues(3);
  expect(descendingWins[0]).toBeGreaterThanOrEqual(descendingWins[1]);
  await winsHeader.getByRole("button").click();
  await expect(winsHeader).toHaveAttribute("aria-sort", "ascending");
  const ascendingWins = await readFirstTwoSortValues(3);
  expect(ascendingWins[0]).toBeLessThanOrEqual(ascendingWins[1]);

  const historyShelf = page.locator(".hololive-bracket-history-shelf");
  await expect(historyShelf).toHaveCount(0);
  await detailedTable.locator("tbody td.column-wins").last().click();
  await expect(historyShelf).toBeVisible();
  await expect(historyShelf.getByText("Stat History", { exact: true })).toBeVisible();
  const compactWinRow = historyShelf.locator(".hololive-bracket-history-row-layout").first();
  await expect(compactWinRow.locator(".hololive-bracket-history-contribution")).toHaveCount(0);
  await expect(compactWinRow.locator("strong")).toContainText(/^WIN vs /);
  await expect(compactWinRow.locator("small")).toHaveCount(1);
  await expect(historyShelf.locator(".hololive-bracket-history-result-toggle")).toHaveCount(0);
  await expect(historyShelf.getByText(/Raw log sample|Adjusted sample|Volatility|Performance edge/)).toHaveCount(0);
  const historyGrouping = historyShelf.getByRole("combobox", { name: "Group stat history" });
  await expect(historyGrouping).toContainText("Bracket");
  expect((await historyGrouping.boundingBox())?.width ?? 0).toBeLessThanOrEqual(96);
  await historyGrouping.click();
  const bracketGroupingOption = historyShelf.getByRole("option", { name: "Bracket", exact: true });
  await expect(bracketGroupingOption).toBeVisible();
  const groupingTypography = await Promise.all([
    historyGrouping.evaluate((element) => {
      const style = getComputedStyle(element);
      return { fontSize: style.fontSize, fontWeight: style.fontWeight };
    }),
    bracketGroupingOption.evaluate((element) => {
      const style = getComputedStyle(element);
      return { fontSize: style.fontSize, fontWeight: style.fontWeight };
    })
  ]);
  expect(groupingTypography[0]).toEqual(groupingTypography[1]);
  await bracketGroupingOption.click();
  const historyGroups = historyShelf.locator(".hololive-bracket-history-group-toggle");
  await expect(historyGroups.first()).toBeVisible();
  await expect(historyGroups.first()).toHaveAttribute("aria-expanded", "true");
  const historyDates = await historyGroups.evaluateAll((toggles) =>
    toggles.map((toggle) => Date.parse(toggle.getAttribute("data-latest-at") ?? ""))
  );
  expect(historyDates).toEqual([...historyDates].sort((left, right) => right - left));
  await historyGroups.first().click();
  await expect(historyGroups.first()).toHaveAttribute("aria-expanded", "false");
  await historyGroups.first().click();
  await expect(historyGroups.first()).toHaveAttribute("aria-expanded", "true");
  await historyGrouping.click();
  await historyShelf.getByRole("option", { name: "Date", exact: true }).click();
  await expect(historyGroups.first()).toHaveAttribute("aria-expanded", "true");
  await historyGrouping.click();
  await historyShelf.getByRole("option", { name: "No grouping", exact: true }).click();
  await expect(historyShelf.locator(".hololive-bracket-history-group-toggle")).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 360 });
  const historyList = historyShelf.locator(".hololive-bracket-history-list");
  await expect
    .poll(() => historyList.evaluate((list) => list.scrollHeight > list.clientHeight))
    .toBe(true);
  await historyList.evaluate((list) => {
    list.scrollTop = list.scrollHeight;
  });
  await expect.poll(() => historyList.evaluate((list) => list.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press("Escape");
  await expect(historyShelf).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height: 960 });

  await detailedTable.locator("tbody td.column-rating").last().click();
  await expect(historyShelf).toBeVisible();
  const ratingSummary = historyShelf.locator(".hololive-bracket-history-row-layout").first();
  await expect(ratingSummary.locator("strong")).toContainText(/^(WIN|LOSS) vs .+/);
  await expect(ratingSummary.locator("small")).toContainText(/\d+% expected win \| [\d,]+ -> [\d,]+$/);
  const ratingDeltaBadge = ratingSummary.locator(".hololive-bracket-history-contribution");
  await expect(ratingDeltaBadge).toBeVisible();
  const ratingAlignment = await ratingSummary.evaluate((summary) => {
    const badge = summary.querySelector<HTMLElement>(".hololive-bracket-history-contribution");
    const result = summary.querySelector<HTMLElement>("strong");
    const detail = summary.querySelector<HTMLElement>("small");
    const summaryRect = summary.getBoundingClientRect();
    const badgeRect = badge?.getBoundingClientRect();
    const resultRect = result?.getBoundingClientRect();
    return {
      badgeRight: badgeRect?.right ?? 0,
      resultLeft: resultRect?.left ?? 0,
      badgeCenterY: badgeRect ? badgeRect.top + badgeRect.height / 2 : 0,
      resultCenterY: resultRect ? resultRect.top + resultRect.height / 2 : 0,
      detailLeftOffset: (detail?.getBoundingClientRect().left ?? 0) - summaryRect.left
    };
  });
  expect(ratingAlignment.badgeRight).toBeLessThan(ratingAlignment.resultLeft);
  expect(Math.abs(ratingAlignment.badgeCenterY - ratingAlignment.resultCenterY)).toBeLessThanOrEqual(1);
  expect(Math.abs(ratingAlignment.detailLeftOffset)).toBeLessThanOrEqual(1);
  await expect(historyShelf.locator(".hololive-bracket-history-result-toggle")).toHaveCount(0);
  await expect(historyShelf.getByText(/^RD /)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(historyShelf).toHaveCount(0);

  const derivedHistoryChecks = [
    { column: "strengthWins", context: /opponent views$/, badgeTitle: "Effect on final Strength score" },
    { column: "strengthLosses", context: /opponent views$/, badgeTitle: "Effect on final Strength score" },
    { column: "clutch", context: /\d+\.\d{2}x impact$/ },
    { column: "pressure", context: /\d+% expected win \| .+$/ },
    { column: "overperformer", context: /\d+\.\d{2}x underdog \| \d+% expected win$/ },
    { column: "reliable", context: /\d+\.\d{2}x favorite \| \d+% expected win$/ }
  ];
  for (const check of derivedHistoryChecks) {
    const cells = detailedTable.locator(`tbody td.column-${check.column}`);
    const sortValues = await cells.evaluateAll((items) =>
      items.map((item) => Number(item.getAttribute("data-sort-value") ?? 0))
    );
    const evidenceIndex = sortValues.findIndex((value) => Math.abs(value) > 0.0001);
    expect(evidenceIndex).toBeGreaterThanOrEqual(0);
    await cells.nth(evidenceIndex).click();
    await expect(historyShelf).toBeVisible();
    const evidenceRow = historyShelf.locator(".hololive-bracket-history-row-layout").first();
    const contributionBadge = evidenceRow.locator(".hololive-bracket-history-contribution");
    await expect(contributionBadge).toBeVisible();
    if ("badgeTitle" in check && check.badgeTitle) {
      await expect(contributionBadge).toHaveAttribute("title", check.badgeTitle);
    }
    await expect(evidenceRow.locator("strong")).toContainText(/^(WIN|LOSS) vs /);
    await expect(evidenceRow.locator("small")).toContainText(check.context);
    await expect(historyShelf.getByText(/Raw log|Adjusted log|Volatility|RD |Actual \d+%|confidence/i)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(historyShelf).toHaveCount(0);
  }

  const titleCell = detailedTable.locator("tbody td.column-titles").filter({ hasText: /^[1-9]/ }).first();
  await titleCell.click();
  await expect(historyShelf).toBeVisible();
  const placementGroup = historyShelf.locator(".hololive-bracket-history-group-toggle").first();
  await expect(placementGroup).toHaveAttribute("aria-expanded", "true");
  const placementEntry = historyShelf.locator(".hololive-bracket-history-entry").first();
  await expect(placementEntry).toBeVisible();
  await expect(placementEntry.locator(".hololive-bracket-history-contribution")).toHaveCount(0);
  await expect(historyShelf.locator(".hololive-bracket-history-result-toggle")).toHaveCount(0);
  await expect(historyShelf.locator(".hololive-bracket-history-run, .hololive-bracket-history-inline-run, .hololive-bracket-history-run-entries")).toHaveCount(0);
  const placementBadges = await historyShelf.locator(".hololive-bracket-history-contribution").allTextContents();
  expect(placementBadges.every((badge) => !["W", "L"].includes(badge.trim()))).toBe(true);
  const placementGrouping = historyShelf.getByRole("combobox", { name: "Group stat history" });
  await placementGrouping.click();
  await historyShelf.getByRole("option", { name: "Date", exact: true }).click();
  await expect(historyShelf.locator(".hololive-bracket-history-entry").first()).toBeVisible();
  await expect(historyShelf.locator(".hololive-bracket-history-result-toggle")).toHaveCount(0);
  await placementGrouping.click();
  await historyShelf.getByRole("option", { name: "No grouping", exact: true }).click();
  await expect(historyShelf.locator(".hololive-bracket-history-entry").first()).toBeVisible();
  await expect(historyShelf.locator(".hololive-bracket-history-result-toggle")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(historyShelf).toHaveCount(0);

  await detailedTable.locator("tbody tr").first().click({ position: { x: 2, y: 15 } });
  await expect(historyShelf).toBeVisible();
  await historyShelf.getByRole("button", { name: "Close stat history" }).click();
  await expect(historyShelf).toHaveCount(0);

  await page.getByRole("button", { name: "Song View" }).click();
  await expect(page.getByRole("button", { name: "Song View" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".hololive-bracket-detailed-stats")).toHaveAttribute("aria-label", "Detailed song stats");
  await expect(detailedTable).toHaveClass(/song-view/);
  await expect(detailedTable.locator("tbody tr")).not.toHaveCount(0);
  const songHeadings = [
    "Song",
    "Talent",
    "Elo Rating",
    "Wins",
    "Titles",
    "2nd Places",
    "Deep Runs",
    "Early Exits",
    "Strength of Wins",
    "Strength of Losses",
    "Most Clutch",
    "Under Pressure",
    "Overperformer",
    "Most Reliable"
  ];
  for (const heading of songHeadings) {
    const header = page.getByRole("columnheader", { name: heading, exact: true });
    await expect(header).toBeVisible();
    await expect(header.getByRole("button")).toBeEnabled();
  }
  await expect(detailedTable.locator("thead th button")).toHaveCount(songHeadings.length);
  const songRatingHeader = page.getByRole("columnheader", { name: "Elo Rating", exact: true });
  await expect(songRatingHeader).toHaveAttribute("aria-sort", "descending");
  await songRatingHeader.getByRole("button").click();
  await expect(songRatingHeader).toHaveAttribute("aria-sort", "ascending");
  await songRatingHeader.getByRole("button").click();
  await expect(songRatingHeader).toHaveAttribute("aria-sort", "descending");
  const songRatings = await readFirstTwoSortValues(3);
  expect(songRatings[0]).toBeGreaterThanOrEqual(songRatings[1]);
  const firstSongCell = detailedTable.locator("tbody td.song").first();
  await expect(firstSongCell).not.toHaveAttribute("title", "");
  const songStickyPosition = await detailedScroll.evaluate((scroll) => {
    scroll.scrollLeft = 360;
    const row = scroll.querySelector<HTMLTableRowElement>("tbody tr");
    const song = row?.querySelector<HTMLTableCellElement>("td.song");
    const scrollRect = scroll.getBoundingClientRect();
    return (song?.getBoundingClientRect().left ?? 0) - scrollRect.left;
  });
  expect(Math.abs(songStickyPosition - 46)).toBeLessThanOrEqual(2);
  const songWinsHeader = page.getByRole("columnheader", { name: "Wins", exact: true });
  await songWinsHeader.getByRole("button").click();
  await expect(songWinsHeader).toHaveAttribute("aria-sort", "descending");
  const ownerCell = detailedTable.locator("tbody td.column-owner").first();
  const ownerName = (await ownerCell.textContent())?.trim() ?? "";
  await ownerCell.click();
  await expect(historyShelf).toBeVisible();
  await expect(historyShelf.locator(":scope > header strong")).toHaveText(ownerName);
  const statsTopbar = page.locator(".hololive-bracket-stats-topbar");
  const topbarBox = await statsTopbar.boundingBox();
  if (topbarBox) {
    await page.mouse.click(topbarBox.x + topbarBox.width / 2, topbarBox.y + topbarBox.height / 2);
  }
  await expect(historyShelf).toHaveCount(0);

  await page.getByRole("button", { name: "Talent View" }).click();
  await expect(page.getByRole("columnheader", { name: "Wins", exact: true })).toHaveAttribute("aria-sort", "ascending");
  await page.getByRole("button", { name: "Song View" }).click();
  await expect(page.getByRole("columnheader", { name: "Wins", exact: true })).toHaveAttribute("aria-sort", "descending");
  await page.getByRole("tab", { name: "Overview" }).click();
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "Song View" })).toHaveAttribute("aria-pressed", "true");
  await expect(overviewAwards).toContainText("Top Song");

  await expect(page.getByRole("tab", { name: "Songs" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Talents" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Records" })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "Matchups" })).toHaveCount(0);

  await page.locator(".hololive-bracket-toolbar").getByRole("button", { name: /More/ }).click();
  await expect(page.getByRole("menuitem", { name: "Duplicate bracket" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Duplicate bracket" }).click();
  await expect(page.getByText("Bracket duplicated")).toBeVisible();
  await page.locator(".hololive-bracket-toolbar").getByRole("button", { name: /More/ }).click();
  await expect(page.getByRole("menuitem", { name: "Reset bracket" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Delete bracket" }).click();
  await page.locator(".hololive-action-toast").filter({ hasText: "Delete Copy of Singer Showdown?" }).getByRole("button", { name: "Delete" }).click();
  await page.getByRole("button", { name: "Stats" }).click();
  await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".hololive-bracket-stats-totals")).toHaveCount(0);
});

test("creates, navigates, and completes a double-elimination bracket", async ({ page }) => {
  await page.getByRole("link", { name: "Bracket" }).click();
  await page.getByRole("button", { name: "Create" }).click();
  const popover = page.locator(".hololive-bracket-create-popover");
  await popover.getByRole("combobox", { name: "Bracket size" }).selectOption("RO16");
  await popover.getByRole("radio", { name: "Double", exact: true }).click();
  await expect(popover.locator(".hololive-bracket-match-count")).toHaveCount(0);
  await popover.getByRole("radio", { name: "Random Songs" }).click();
  await popover.getByLabel("Name").fill("Double Elimination Probe");
  await popover.getByRole("button", { name: "Create Bracket" }).click();

  await expect(page.locator(".hololive-bracket-arena-top span")).toContainText("Winners");
  await expect(page.locator(".hololive-bracket-arena-meta .song-record")).toHaveCount(2);
  await expect(page.locator(".hololive-bracket-arena-meta .song-record")).toHaveText(["0-0 W-L", "0-0 W-L"]);

  await page.getByRole("button", { name: "Bracket" }).click();
  await expect(page.getByRole("tab", { name: "Winners Bracket" })).toHaveAttribute("aria-selected", "true");
  const grandFinalTab = page.getByRole("tab", { name: "Grand Finals" });
  await expect(grandFinalTab).toBeVisible();
  await grandFinalTab.click();
  await expect(grandFinalTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".hololive-bracket-grand-final-view")).toContainText("Pending");
  await page.getByRole("tab", { name: "Winners Bracket" }).click();
  const doubleRoundView = page.getByRole("combobox", { name: "View bracket from round" });
  await expect(doubleRoundView).toContainText("Full bracket");
  await doubleRoundView.click();
  await page.getByRole("option", { name: "Semi Final" }).click();
  await expect(doubleRoundView).toContainText("Semi Final");
  await expect(page.getByRole("button", { name: "Reset zoom" })).toHaveText("100%");
  await expect(page.locator(".hololive-bracket-side.left .hololive-bracket-round")).toHaveCount(1);
  await expect(page.locator(".hololive-bracket-side.right .hololive-bracket-round")).toHaveCount(1);
  await page.getByRole("tab", { name: "Losers Bracket" }).click();
  await expect(doubleRoundView).toContainText("Full bracket");
  await doubleRoundView.click();
  await page.getByRole("option", { name: "Losers Round 3" }).click();
  await expect(doubleRoundView).toContainText("Losers Round 3");
  await page.getByRole("tab", { name: "Winners Bracket" }).click();
  await expect(doubleRoundView).toContainText("Semi Final");
  await doubleRoundView.click();
  await page.getByRole("option", { name: "Full bracket" }).click();
  await expect(page.locator(".hololive-bracket-side.left .hololive-bracket-round")).toHaveCount(3);
  await expect(page.locator(".hololive-bracket-side.right .hololive-bracket-round")).toHaveCount(3);
  await expect(page.locator(".hololive-bracket-final-round")).toHaveCount(1);
  const resetZoom = page.getByRole("button", { name: "Reset zoom" });
  await expect(resetZoom).toHaveText("100%");
  await expect(page.locator(".hololive-bracket-tree")).not.toHaveAttribute("data-bracket-fit-width", "true");
  await expect(page.locator(".hololive-bracket-tree")).not.toHaveAttribute("data-bracket-fit-height", "true");
  const baselineScale = await page.locator(".hololive-bracket-zoom-content").evaluate((canvas) =>
    Number.parseFloat((canvas as HTMLElement).style.getPropertyValue("--bracket-zoom"))
  );
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(resetZoom).toHaveText("110%");
  await expect.poll(() => page.locator(".hololive-bracket-zoom-content").evaluate((canvas) =>
    Number.parseFloat((canvas as HTMLElement).style.getPropertyValue("--bracket-zoom"))
  )).toBeGreaterThan(baselineScale);
  await resetZoom.click();
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(resetZoom).toHaveText("90%");
  await resetZoom.click();
  await expect(resetZoom).toHaveText("100%");
  const bracketViewport = page.locator(".hololive-bracket-tree");
  await bracketViewport.hover();
  const scrollBeforeWheel = await bracketViewport.evaluate((viewport) => ({
    left: viewport.scrollLeft,
    top: viewport.scrollTop
  }));
  await page.mouse.wheel(0, 100);
  await expect(resetZoom).toHaveText("100%");
  await expect.poll(() => bracketViewport.evaluate(
    (viewport, before) => Math.abs(viewport.scrollLeft - before.left) + Math.abs(viewport.scrollTop - before.top),
    scrollBeforeWheel
  )).toBeGreaterThan(0);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 100);
  await page.keyboard.up("Control");
  await expect(resetZoom).toHaveText("90%");
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await page.keyboard.up("Control");
  await expect(resetZoom).toHaveText("100%");
  await page.getByRole("button", { name: "Fit width" }).click();
  await expect.poll(async () => Number.parseInt((await resetZoom.innerText()).replace("%", ""), 10)).toBeLessThan(100);
  await expect
    .poll(() => bracketViewport.evaluate((viewport) => viewport.scrollWidth - viewport.clientWidth))
    .toBeLessThanOrEqual(2);
  const fittedZoom = await page.locator(".hololive-bracket-zoom-content").evaluate((canvas) =>
    Number.parseFloat((canvas as HTMLElement).style.getPropertyValue("--bracket-zoom"))
  );
  expect(Math.abs(fittedZoom * 20 - Math.round(fittedZoom * 20))).toBeGreaterThan(0.01);
  const losersTab = page.getByRole("tab", { name: "Losers Bracket" });
  await losersTab.hover();
  await expect(losersTab).toHaveCSS("color", "rgb(255, 255, 255)");
  await losersTab.click();
  await expect(page.getByRole("tab", { name: "Losers Bracket" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".hololive-double-bracket-canvas.stage-losers")).toBeVisible();
  await expect(resetZoom).toHaveText("100%");
  await expect(page.locator(".hololive-double-bracket-canvas.stage-losers")).not.toHaveAttribute("data-bracket-fit-width", "true");
  await expect(page.locator(".hololive-double-bracket-canvas.stage-losers")).not.toHaveAttribute("data-bracket-fit-height", "true");
  await resetZoom.click();
  const losersCanvas = page.locator(".hololive-double-bracket-content");
  const readLosersGeometry = () =>
    losersCanvas.evaluate((canvas) => {
      const zoom = Number.parseFloat((canvas as HTMLElement).style.getPropertyValue("--bracket-zoom")) || 1;
      const canvasRect = canvas.getBoundingClientRect();
      return {
        rounds: Array.from(canvas.querySelectorAll<HTMLElement>(".hololive-double-bracket-round")).map((round) => {
          const rect = round.getBoundingClientRect();
          return {
            x: Math.round(((rect.left - canvasRect.left) / zoom) * 10) / 10,
            y: Math.round(((rect.top - canvasRect.top) / zoom) * 10) / 10,
            width: Math.round((rect.width / zoom) * 10) / 10,
            height: Math.round((rect.height / zoom) * 10) / 10
          };
        }),
        paths: Array.from(canvas.querySelectorAll<SVGPathElement>(".hololive-bracket-lines path")).map((path) =>
          path.getAttribute("d")?.replace(/-?\d+(?:\.\d+)?/g, (value) => String(Math.round(Number(value))))
        )
      };
    });
  const baseLosersGeometry = await readLosersGeometry();
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(resetZoom).toHaveText("90%");
  await expect.poll(async () => {
    const zoomedRounds = (await readLosersGeometry()).rounds;
    return zoomedRounds.every((round, index) => {
      const baseline = baseLosersGeometry.rounds[index];
      return baseline && ["x", "y", "width", "height"].every(
        (key) => Math.abs(round[key as keyof typeof round] - baseline[key as keyof typeof baseline]) <= 0.2
      );
    });
  }).toBe(true);
  await expect.poll(async () => JSON.stringify((await readLosersGeometry()).paths)).toBe(JSON.stringify(baseLosersGeometry.paths));

  await page.getByRole("button", { name: "Play" }).click();
  await page.getByRole("button", { name: "Bracket" }).click();
  await expect(resetZoom).toHaveText("90%");

  await page.getByRole("button", { name: "Play" }).click();
  await page.locator(".hololive-bracket-pick-button").first().click();
  await page.locator(".hololive-bracket-toolbar").getByRole("button", { name: /More/ }).click();
  await page.getByRole("menuitem", { name: "Undo pick" }).click();
  await expect(page.locator(".hololive-bracket-arena-top span")).toContainText("1/8");

  await page.locator(".hololive-bracket-pick-button").first().click();
  await page.locator(".hololive-bracket-pick-button").first().click();
  await page.locator(".hololive-bracket-toolbar").getByRole("button", { name: /More/ }).click();
  await page.getByRole("menuitem", { name: "Reset bracket" }).click();
  await expect(page.locator(".hololive-bracket-arena-top span")).toContainText("1/8");

  for (let index = 0; index < 8; index += 1) {
    await page.locator(".hololive-bracket-pick-button").first().click();
  }
  await expect(page.locator(".hololive-bracket-arena-top span")).toContainText("Losers");
  await expect(page.locator(".hololive-bracket-arena-meta .song-record")).toHaveText(["0-1 W-L", "0-1 W-L"]);

  for (let index = 8; index < 29; index += 1) {
    await page.locator(".hololive-bracket-pick-button").first().click();
  }
  await expect(page.locator(".hololive-bracket-arena-top span")).toContainText("Grand Final");

  await page.getByRole("button", { name: "Bracket" }).click();
  await expect(grandFinalTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".hololive-bracket-grand-final-view .hololive-bracket-entry:not(.empty)")).toHaveCount(2);

  await page.getByRole("button", { name: "Play" }).click();
  await page.locator(".hololive-bracket-toolbar").getByRole("button", { name: /More/ }).click();
  await page.getByRole("menuitem", { name: "Undo pick" }).click();
  await page.getByRole("button", { name: "Bracket" }).click();
  await expect(page.getByRole("tab", { name: "Losers Bracket" })).toHaveAttribute("aria-selected", "true");
  await grandFinalTab.click();
  await expect(page.locator(".hololive-bracket-grand-final-view")).toContainText("Pending");
  await page.getByRole("tab", { name: "Losers Bracket" }).click();

  await page.getByRole("button", { name: "Play" }).click();
  await page.locator(".hololive-bracket-pick-button").first().click();
  await page.getByRole("button", { name: "Bracket" }).click();
  await expect(grandFinalTab).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".hololive-bracket-grand-final-view .hololive-bracket-entry:not(.empty)")).toHaveCount(2);

  await page.getByRole("button", { name: "Play" }).click();
  await page.locator(".hololive-bracket-pick-button").first().click();
  await expect(page.locator(".hololive-bracket-champion")).toContainText("Champion");

  await page.getByRole("button", { name: "Stats" }).click();
  const formatSelect = page.getByRole("combobox", { name: "Bracket format history" });
  await formatSelect.click();
  await page.getByRole("option", { name: "Double", exact: true }).click();
  await expect(formatSelect).toContainText("Double");
  await expect(page.locator(".hololive-bracket-award-grid .hololive-bracket-award-card")).toHaveCount(12);
});

test("defaults every bracket stage and round view to 100 percent without automatic fitting", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.getByRole("link", { name: "Bracket" }).click();
  await page.getByRole("button", { name: "Create" }).click();
  const popover = page.locator(".hololive-bracket-create-popover");
  await popover.getByRole("combobox", { name: "Bracket size" }).selectOption("RO32");
  await popover.getByRole("radio", { name: "Double", exact: true }).click();
  await popover.getByRole("radio", { name: "Random Songs" }).click();
  await popover.getByLabel("Name").fill("Fixed Zoom Policy Probe");
  await popover.getByRole("button", { name: "Create Bracket" }).click();
  await page.getByRole("button", { name: "Bracket" }).click();

  const winnersViewport = page.locator(".hololive-bracket-tree");
  const resetZoom = page.getByRole("button", { name: "Reset zoom" });
  await expect(resetZoom).toHaveText("100%");
  await expect(winnersViewport).not.toHaveAttribute("data-bracket-fit-height", "true");
  await expect(winnersViewport).not.toHaveAttribute("data-bracket-fit-width", "true");

  await page.getByRole("tab", { name: "Losers Bracket" }).click();
  const losersViewport = page.locator(".hololive-double-bracket-canvas.stage-losers");
  await expect(resetZoom).toHaveText("100%");
  await expect(losersViewport).not.toHaveAttribute("data-bracket-fit-height", "true");
  await expect(losersViewport).not.toHaveAttribute("data-bracket-fit-width", "true");

  await page.getByRole("tab", { name: "Grand Finals" }).click();
  const grandFinalViewport = page.locator(".hololive-bracket-grand-final-view");
  await expect(resetZoom).toHaveText("100%");
  await expect(grandFinalViewport).not.toHaveAttribute("data-bracket-fit-height", "true");
  await expect(grandFinalViewport).not.toHaveAttribute("data-bracket-fit-width", "true");

  await page.getByRole("tab", { name: "Winners Bracket" }).click();
  await page.getByRole("button", { name: "Fit height" }).click();
  await expect.poll(async () => Math.abs(await bracketVerticalFitGap(winnersViewport))).toBeLessThanOrEqual(3);
  const rememberedFullViewZoom = (await resetZoom.innerText()).trim();
  const roundView = page.getByRole("combobox", { name: "View bracket from round" });
  await roundView.click();
  await page.getByRole("option", { name: "Quarter Final" }).click();
  await expect(resetZoom).toHaveText("100%");
  await expect(winnersViewport).not.toHaveAttribute("data-bracket-fit-height", "true");
  await expect(winnersViewport).not.toHaveAttribute("data-bracket-fit-width", "true");

  await roundView.click();
  await page.getByRole("option", { name: "Full bracket" }).click();
  await expect(resetZoom).toHaveText(rememberedFullViewZoom);
  await expect(winnersViewport).toHaveAttribute("data-bracket-fit-height", "true");
});

test("keeps wheel scrolling and Ctrl-wheel zoom consistent on large bracket formats", async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.getByRole("link", { name: "Bracket" }).click();

  const verifyWheelPolicy = async (viewport: Locator) => {
    const zoomButton = page.getByRole("button", { name: "Reset zoom" });
    await expect(viewport).toBeVisible();

    for (let index = 0; index < 6; index += 1) {
      await page.getByRole("button", { name: "Zoom in" }).click();
    }
    await expect.poll(() => viewport.evaluate((element) =>
      element.scrollWidth > element.clientWidth + 1 || element.scrollHeight > element.clientHeight + 1
    )).toBe(true);

    const zoomBeforeScroll = (await zoomButton.innerText()).trim();
    await viewport.evaluate((element) => {
      element.scrollLeft = 0;
      element.scrollTop = 0;
    });
    await viewport.hover();
    await page.mouse.wheel(0, 160);
    await expect(zoomButton).toHaveText(zoomBeforeScroll);
    await expect.poll(() => viewport.evaluate((element) => element.scrollLeft + element.scrollTop)).toBeGreaterThan(0);

    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 160);
    await page.keyboard.up("Control");
    await expect(zoomButton).not.toHaveText(zoomBeforeScroll);
  };

  for (const format of ["Single", "Double"] as const) {
    await createBracket(page, "RO128", `RO128 ${format} Wheel Probe`, format);
    await page.getByRole("button", { name: "Bracket" }).click();
    await verifyWheelPolicy(page.locator(".hololive-bracket-tree"));
    if (format === "Double") {
      await page.getByRole("tab", { name: "Losers Bracket" }).click();
      await verifyWheelPolicy(page.locator(".hololive-double-bracket-canvas.stage-losers"));
    }
  }
});

test("filters bracket rounds, preserves text selection, and finds rendered text", async ({ page }) => {
  await page.getByRole("link", { name: "Bracket" }).click();
  await createBracket(page, "RO64", "Round View Search Probe");
  await page.getByRole("button", { name: "Bracket" }).click();

  const viewport = page.locator(".hololive-bracket-tree");
  const resetZoom = page.getByRole("button", { name: "Reset zoom" });
  await expect(resetZoom).toHaveText("100%");
  await expect(viewport).not.toHaveAttribute("data-bracket-fit-height", "true");
  await expect(viewport).not.toHaveAttribute("data-bracket-fit-width", "true");
  const initialZoomLabel = (await resetZoom.innerText()).trim();
  const roundView = page.getByRole("combobox", { name: "View bracket from round" });
  await expect(roundView).toContainText("Full bracket");
  await expect(page.locator(".hololive-bracket-side.left .hololive-bracket-round")).toHaveCount(5);
  await expect(page.locator(".hololive-bracket-side.right .hololive-bracket-round")).toHaveCount(5);
  const firstSongTitle = page.locator(".hololive-bracket-entry strong").first();
  const searchableSongTitle = (await firstSongTitle.innerText()).trim();
  expect(searchableSongTitle).not.toBe("");

  await page.keyboard.press("Control+f");
  const findInput = page.getByRole("textbox", { name: "Find text" });
  await expect(findInput).toBeVisible();
  await findInput.fill(searchableSongTitle);
  await expect(page.locator(".app-find-count")).toHaveText("1/1");
  await expect.poll(() => page.evaluate(() => {
    const highlights = (CSS as unknown as { highlights?: { has(name: string): boolean } }).highlights;
    return Boolean(highlights?.has("holoshelf-find-match") && highlights.has("holoshelf-find-active"));
  })).toBe(true);

  await roundView.click();
  await page.getByRole("option", { name: "Quarter Final" }).click();
  await expect(roundView).toContainText("Quarter Final");
  await expect(page.locator(".hololive-bracket-side.left .hololive-bracket-round")).toHaveCount(2);
  await expect(page.locator(".hololive-bracket-side.right .hololive-bracket-round")).toHaveCount(2);
  await expect(page.locator(".hololive-bracket-final-round")).toHaveCount(1);
  await expect(page.locator(".app-find-count")).toHaveText("0/0");
  await expect(resetZoom).toHaveText("100%");
  await expect(viewport).not.toHaveAttribute("data-bracket-fit-height", "true");
  await expect(viewport).not.toHaveAttribute("data-bracket-fit-width", "true");
  await resetZoom.click();
  await page.getByRole("button", { name: "Zoom out" }).click();
  await page.getByRole("button", { name: "Zoom out" }).click();
  await page.getByRole("button", { name: "Fit height" }).click();
  await expect(viewport).toHaveCSS("overflow-y", "hidden");
  await expect.poll(async () => Number.parseInt((await resetZoom.innerText()).replace("%", ""), 10)).toBeGreaterThan(100);
  await expect.poll(async () => Math.abs(await bracketVerticalFitGap(viewport))).toBeLessThanOrEqual(3);
  const fitHeightPanPoint = await bracketPanPoint(viewport);
  await page.mouse.move(fitHeightPanPoint.x, fitHeightPanPoint.y);
  await page.mouse.down();
  await page.mouse.move(fitHeightPanPoint.x, fitHeightPanPoint.y - 80, { steps: 5 });
  await page.mouse.up();
  await expect(viewport).toHaveJSProperty("scrollTop", 0);
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.getByRole("button", { name: "Fit width" }).click();
  await expect
    .poll(() => viewport.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBeLessThanOrEqual(2);
  await expect.poll(async () => Math.abs(await bracketHorizontalFitGap(viewport))).toBeLessThanOrEqual(3);
  await expect(viewport).toHaveAttribute("data-bracket-fit-width", "true");
  await expect(viewport).toHaveCSS("overflow-x", "hidden");
  const fitWidthPanPoint = await bracketPanPoint(viewport);
  await page.mouse.move(fitWidthPanPoint.x, fitWidthPanPoint.y);
  await page.mouse.down();
  await page.mouse.move(fitWidthPanPoint.x - 80, fitWidthPanPoint.y, { steps: 5 });
  await page.mouse.up();
  await expect(viewport).toHaveJSProperty("scrollLeft", 0);
  await page.getByRole("button", { name: "Zoom out" }).click();
  await expect(viewport).not.toHaveAttribute("data-bracket-fit-width", "true");
  const rememberedQuarterZoomLabel = (await resetZoom.innerText()).trim();

  await roundView.click();
  await page.getByRole("option", { name: "Full bracket" }).click();
  await expect(page.locator(".app-find-count")).toHaveText("1/1");
  await expect(resetZoom).toHaveText(initialZoomLabel);
  await roundView.click();
  await page.getByRole("option", { name: "Quarter Final" }).click();
  await expect(resetZoom).toHaveText(rememberedQuarterZoomLabel);
  await roundView.click();
  await page.getByRole("option", { name: "Full bracket" }).click();
  await expect(resetZoom).toHaveText(initialZoomLabel);
  await findInput.fill("Original");
  await expect.poll(async () => Number((await page.locator(".app-find-count").innerText()).split("/")[1])).toBeGreaterThan(1);
  const totalOriginalMatches = Number((await page.locator(".app-find-count").innerText()).split("/")[1]);
  await page.getByRole("button", { name: "Next match" }).click();
  await expect(page.locator(".app-find-count")).toHaveText(`2/${totalOriginalMatches}`);
  await page.getByRole("button", { name: "Previous match" }).click();
  await expect(page.locator(".app-find-count")).toHaveText(`1/${totalOriginalMatches}`);
  await findInput.press("Shift+Enter");
  await expect(page.locator(".app-find-count")).toHaveText(`${totalOriginalMatches}/${totalOriginalMatches}`);
  await page.keyboard.press("Escape");
  await expect(page.locator(".app-find-bar")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => {
    const highlights = (CSS as unknown as { highlights?: { has(name: string): boolean } }).highlights;
    return Boolean(highlights?.has("holoshelf-find-match") || highlights?.has("holoshelf-find-active"));
  })).toBe(false);

  await resetZoom.click();
  const scrollBeforeWheelZoom = await viewport.evaluate((element) => {
    element.scrollLeft = Math.min(80, Math.max(0, element.scrollWidth - element.clientWidth));
    element.scrollTop = Math.min(80, Math.max(0, element.scrollHeight - element.clientHeight));
    return { left: element.scrollLeft, top: element.scrollTop };
  });
  await viewport.hover();
  await page.mouse.wheel(0, 100);
  await expect(resetZoom).toHaveText("100%");
  await expect.poll(() => viewport.evaluate((element) => ({ left: element.scrollLeft, top: element.scrollTop })))
    .not.toEqual(scrollBeforeWheelZoom);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 100);
  await page.keyboard.up("Control");
  await expect(resetZoom).toHaveText("90%");
  await resetZoom.click();
  const songTitle = page.getByText(searchableSongTitle, { exact: true });
  await songTitle.scrollIntoViewIfNeeded();
  const titleBox = await songTitle.boundingBox();
  expect(titleBox).not.toBeNull();
  const scrollBeforeSelection = await viewport.evaluate((element) => ({ left: element.scrollLeft, top: element.scrollTop }));
  await page.mouse.move((titleBox?.x ?? 0) + 2, (titleBox?.y ?? 0) + (titleBox?.height ?? 0) / 2);
  await page.mouse.down();
  await expect(viewport).toHaveAttribute("data-bracket-selecting-text", "true");
  await page.mouse.move((titleBox?.x ?? 0) + (titleBox?.width ?? 0) + 90, (titleBox?.y ?? 0) + (titleBox?.height ?? 0) + 40, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString().trim() ?? "")).toBe(searchableSongTitle);
  await expect(viewport).toHaveJSProperty("scrollLeft", scrollBeforeSelection.left);
  await expect(viewport).toHaveJSProperty("scrollTop", scrollBeforeSelection.top);

  const entry = songTitle.locator("xpath=ancestor::div[contains(@class, 'hololive-bracket-entry')][1]");
  const entryBox = await entry.boundingBox();
  expect(entryBox).not.toBeNull();
  const cellPanPoint = {
    x: (entryBox?.x ?? 0) + (entryBox?.width ?? 0) - 4,
    y: (entryBox?.y ?? 0) + (entryBox?.height ?? 0) / 2
  };
  await expect.poll(() => page.evaluate(({ x, y }) => {
    const target = document.elementFromPoint(x, y);
    return Boolean(target?.closest("[data-bracket-selectable-text]"));
  }, cellPanPoint)).toBe(false);
  await page.mouse.click(cellPanPoint.x, cellPanPoint.y);
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? "")).toBe("");
  const scrollBeforeCellPan = await viewport.evaluate((element) => element.scrollLeft);
  await page.mouse.move(cellPanPoint.x, cellPanPoint.y);
  await page.mouse.down();
  await page.mouse.move(cellPanPoint.x - 120, cellPanPoint.y, { steps: 5 });
  await page.mouse.up();
  await expect.poll(() => viewport.evaluate((element) => element.scrollLeft)).toBeGreaterThan(scrollBeforeCellPan);
});

test("sizes bracket connector overlay to the active bracket", async ({ page }) => {
  await page.getByRole("link", { name: "Bracket" }).click();

  await createBracket(page, "RO64", "Large Scroll Probe");
  await page.getByRole("button", { name: "Bracket" }).click();
  await expect(page.locator(".hololive-bracket-tree")).toBeVisible();
  await expect(page.locator(".hololive-bracket-lines")).toBeVisible();

  await createBracket(page, "RO16", "Small Scroll Probe");
  await page.getByRole("button", { name: "Bracket" }).click();
  await expect(page.locator(".hololive-bracket-tree")).toBeVisible();

  const readMetrics = () =>
    page.evaluate(() => {
      const tree = document.querySelector<HTMLElement>(".hololive-bracket-tree");
      const canvas = document.querySelector<HTMLElement>(".hololive-bracket-canvas");
      const svg = document.querySelector<SVGSVGElement>(".hololive-bracket-lines");
      if (!tree || !canvas || !svg) {
        return null;
      }
      const style = window.getComputedStyle(tree);
      const horizontalPadding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      return {
        canvasWidth: Math.ceil(canvas.getBoundingClientRect().width),
        svgWidth: Math.ceil(svg.getBoundingClientRect().width),
        treeScrollWidth: tree.scrollWidth,
        treeExpectedWidth: Math.ceil(canvas.getBoundingClientRect().width + horizontalPadding)
      };
    });

  await expect
    .poll(readMetrics)
    .toMatchObject({
      svgWidth: expect.any(Number),
      canvasWidth: expect.any(Number),
      treeScrollWidth: expect.any(Number),
      treeExpectedWidth: expect.any(Number)
    });

  const metrics = await readMetrics();
  expect(metrics).not.toBeNull();
  expect(metrics!.svgWidth).toBeLessThanOrEqual(metrics!.canvasWidth + 2);
  expect(metrics!.treeScrollWidth).toBeLessThanOrEqual(metrics!.treeExpectedWidth + 2);
});

test("@smoke opens profiles for all ASOBI MAWARI-TAI members", async ({ page }) => {
  for (const idol of HOLOLIVE_IDOLS.filter((candidate) => candidate.generation === "ASOBI★MAWARI-TAI!")) {
    const tile = page.locator(`.hololive-pool .hololive-idol-tile[data-idol-id="${idol.id}"]`);
    await expect(tile).toBeVisible();
    await tile.click();
    const shelf = page.locator(".hololive-profile-shelf");
    await expect(shelf).toContainText(idol.displayName);
    await expect(shelf).toContainText("ASOBI★MAWARI-TAI!");
    await expect(shelf).toContainText(idol.birthday!);
    await expect(shelf).toContainText(idol.debutDate!);
    await expect(shelf.locator(".hololive-profile-quote")).toContainText(idol.profileQuote!);
    await page.getByRole("button", { name: "Close profile", exact: true }).click();
  }
});

test("opens a Hololive idol profile shelf from clicking an idol tile", async ({ page }) => {
  const tokinoTile = page.locator('.hololive-pool .hololive-idol-tile[data-idol-id="tokino-sora"]').first();

  await tokinoTile.scrollIntoViewIfNeeded();
  await expect(tokinoTile).toHaveCSS("cursor", "pointer");
  await expect(page.locator(".hololive-idol-info-button")).toHaveCount(0);
  await tokinoTile.click();

  const shelf = page.locator(".hololive-profile-shelf");
  await expect(shelf).toBeVisible();
  await expect(shelf).toContainText("Tokino Sora");
  await expect(shelf).toContainText("Japan");
  await expect(shelf).toContainText("Gen 0");
  await expect(shelf.locator(".hololive-profile-quote")).toContainText("Hey, Sora-tomo!");
  await expect(shelf.locator(".hololive-profile-description")).toHaveCount(0);
  await expect(shelf).toContainText("May 15");
  await expect(shelf.getByRole("link", { name: "Open Tokino Sora official profile" })).toHaveAttribute(
    "href",
    /hololive\.hololivepro\.com/
  );
  await expect(shelf.getByRole("link", { name: /Official Profile/ })).toHaveCount(0);
  await expect(shelf.getByRole("link", { name: /YouTube/ })).toHaveCount(0);
  await expect(shelf.locator(".hololive-profile-links").getByRole("link", { name: /Tokino Sora Channel/ })).toHaveAttribute("href", /youtube\.com/);
  await expect(shelf.locator(".hololive-profile-links").getByRole("link", { name: /@tokino_sora/ })).toHaveAttribute("href", /twitter\.com/);
  await expect(shelf.locator(".hololive-profile-channel")).toHaveCount(0);
  await expect(shelf.locator(".hololive-profile-music-summary")).toHaveCount(0);
  await expect(shelf.locator(".hololive-profile-stats")).toContainText("Subscribers");
  await expect(shelf.locator(".hololive-profile-stats")).toContainText("Videos");
  await expect(shelf.locator(".hololive-profile-stats")).toContainText("Clips");
  await expect(shelf.locator(".hololive-profile-stats")).toContainText("1.23M");
  await expect(shelf.locator(".hololive-profile-stats")).toContainText("2,100");

  const originals = shelf.locator(".hololive-profile-accordion").filter({ hasText: "Original Songs" });
  await expect(originals).not.toHaveAttribute("open", "");
  await expect(originals.locator("summary strong")).toHaveText("3");
  await originals.locator("summary").click();
  await expect(originals).toHaveAttribute("open", "");
  await expect(originals).toContainText("Tokino Sora Original Song");
  await expect(originals.locator(".hololive-song-list")).toHaveCount(1);
  await expect(originals.locator(".hololive-song-row")).toHaveCount(3);
  await expect(originals.locator(".hololive-song-title").first()).toContainText("Tokino Sora Original Song");
  await expect(originals.locator(".hololive-song-meta").first()).toContainText(/[A-Z][a-z]{2} \d{1,2}, \d{4} \/ 3:30/);
  await expect(originals.locator(".hololive-song-row > a")).toHaveCount(0);
  await expect(originals.locator(".hololive-song-title-link").first()).toHaveAttribute("href", /youtube\.com/);
  await expect(originals.locator("summary")).toHaveCSS("border-bottom-width", "1px");
  const songTitleBox = await originals.locator(".hololive-song-title").first().boundingBox();
  const songMetaBox = await originals.locator(".hololive-song-meta").first().boundingBox();
  const summaryTextBox = await originals.locator("summary span").boundingBox();
  expect(songTitleBox?.height).toBeLessThanOrEqual(18);
  expect(summaryTextBox?.height).toBeGreaterThanOrEqual(17);
  expect(songMetaBox?.y).toBeGreaterThan((songTitleBox?.y ?? 0) + (songTitleBox?.height ?? 0) - 1);
  await expect(originals.getByRole("button", { name: /^Unmarked marker for Tokino Sora Original Song$/ })).toBeVisible();
  await originals.getByRole("button", { name: /^Unmarked marker for Tokino Sora Original Song$/ }).click();
  await expect(originals.getByRole("menu", { name: /Set marker/ })).toBeVisible();
  await originals.getByRole("menuitemradio", { name: "Favorite" }).click();
  await expect(originals.getByRole("button", { name: /^Favorite marker for Tokino Sora Original Song$/ })).toBeVisible();

  const covers = shelf.locator(".hololive-profile-accordion").filter({ hasText: "Covers" });
  await expect(covers.locator("summary strong")).toHaveText("1");
  await covers.locator("summary").click();
  await expect(covers).toContainText("Tokino Sora Cover Song");

  const featured = shelf.locator(".hololive-profile-accordion").filter({ hasText: "Featured In" });
  await expect(featured.locator("summary strong")).toHaveText("1");
  await featured.locator("summary").click();
  await expect(featured).toContainText("Tokino Sora Featured Song");

  await page.keyboard.press("Escape");
  await expect(page.locator(".hololive-profile-shelf")).toHaveCount(0);

  await tokinoTile.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".hololive-profile-shelf")).toBeVisible();
  const reopenedOriginals = page.locator(".hololive-profile-shelf .hololive-profile-accordion").filter({ hasText: "Original Songs" });
  await reopenedOriginals.locator("summary").click();
  await expect(reopenedOriginals.getByRole("button", { name: /^Favorite marker for Tokino Sora Original Song$/ })).toBeVisible();
  await reopenedOriginals.getByRole("button", { name: /^Favorite marker for Tokino Sora Original Song$/ }).click();
  await reopenedOriginals.getByRole("menuitemradio", { name: "Favorite" }).click();
  await expect(reopenedOriginals.getByRole("button", { name: /^Unmarked marker for Tokino Sora Original Song$/ })).toBeVisible();
  await reopenedOriginals.getByRole("button", { name: /^Unmarked marker for Tokino Sora Original Song$/ }).click();
  await reopenedOriginals.getByRole("menuitem", { name: "Exclude" }).click();
  await expect(reopenedOriginals.getByRole("group", { name: /Confirm exclusion/ })).toBeVisible();
  await reopenedOriginals.getByRole("menuitem", { name: "Confirm" }).click();
  await expect(reopenedOriginals.locator("summary strong")).toHaveText("2");
  await expect(reopenedOriginals.locator(".hololive-song-row")).toHaveCount(2);
  await page.locator(".hololive-profile-layer").click({ position: { x: 8, y: 8 } });
  await expect(page.locator(".hololive-profile-shelf")).toHaveCount(0);
});

test("the open playlist follows playback without taking over manual scrolling or other playlists", async ({ page }) => {
  await page.evaluate(async () => {
    const path = "/src/renderer/apiMock.ts", { api } = await import(path);
    const youtubeVideoIds = [];
    for (let i = 0; i < 40; i++) {
      const youtubeVideoId = "follow" + String(i).padStart(5, "0");
      await api.invoke("hololive:custom-songs:upsert", {
        youtubeUrl: youtubeVideoId, title: "Track " + i, publishedAt: "2026-01-01",
        ownerIdolIds: ["tokino-sora"], topicId: "Original_Song"
      });
      youtubeVideoIds.push(youtubeVideoId);
    }
    for (const name of ["Listening", "Browsing"]) {
      const data = await api.invoke("hololive:player:playlist:create", { name });
      await api.invoke("hololive:player:playlist-items:add", { playlistId: data.playlists.at(-1).id, youtubeVideoIds });
    }
    Math.random = () => 0.5;
  });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await page.getByRole("link", { name: "Player" }).click();
  await button("Playlists").click();
  const toggle = (name: string) => page.locator(".hololive-playlist-toggle").filter({ hasText: name });
  await toggle("Listening").click();
  const list = page.locator(".hololive-playlist-entry.expanded .hololive-player-song-list");
  const scrollTop = () => list.evaluate(el => el.scrollTop);
  const centered = async (index: number) => {
    await expect(list.locator("li.active strong")).toHaveText("Track " + index);
    await expect.poll(() => list.evaluate(el => {
      const bounds = el.getBoundingClientRect();
      const row = el.querySelector("li.active")!.getBoundingClientRect();
      return Math.abs((row.top + row.bottom - bounds.top - bounds.bottom) / 2);
    })).toBeLessThan(2);
  };
  await button("Shuffle play Listening").click();
  await centered(20);
  await list.evaluate(el => el.scrollTo(0, 0));
  await page.locator(".hs-play[title=Pause]").click();
  await page.locator(".hs-play[title=Play]").click();
  await expect(page.locator(".hs-play")).toHaveAttribute("title", "Pause");
  expect(await scrollTop()).toBe(0);
  await page.getByTitle("Next", { exact: true }).click();
  await centered(19);
  await page.getByTitle("Previous", { exact: true }).click();
  await centered(20);
  await page.getByTitle("Shuffle", { exact: true }).click();
  await button("Dock player").click();
  await list.evaluate(el => el.scrollTo(0, el.scrollHeight));
  await page.evaluate(() => (window as typeof window & { __holoshelfYoutubeEmitEnded: () => void }).__holoshelfYoutubeEmitEnded());
  await centered(21);
  await toggle("Listening").click();
  await toggle("Browsing").click();
  await page.getByTitle("Next", { exact: true }).click();
  await expect(list.locator("li.active strong")).toHaveText("Track 22");
  expect(await scrollTop()).toBe(0);
  await toggle("Browsing").click();
  await toggle("Listening").click();
  await centered(22);
  await button("Expand video").click();
  await page.getByTitle("Next", { exact: true }).click();
  await button("Restore split view").click();
  await centered(23);
});

async function openShuffleMix(page: Page) {
  await page.getByRole("link", { name: "Player" }).click();
  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  await expect(page.getByRole("button", { name: "Shuffle play Favorites" })).toBeVisible();
  await page.getByTitle("Create playlist").click();
  await page.getByLabel("New playlist name").fill("Mix");
  await page.getByTitle("Create new playlist").click();
  const shuffle = page.getByRole("button", { name: "Shuffle play Mix" });
  await expect(shuffle).toBeDisabled();
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByTitle("Add visible songs to playlist").click();
  await page.getByRole("menuitemcheckbox", { name: /Mix/ }).click();
  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  const songs = page.locator(".hololive-playlist-entry.expanded .hololive-player-song-list li");
  await expect(songs).toHaveCount(5);
  return { songs, shuffle };
}

test("playlist shuffle plays each song once across the Player and mini player and stops with repeat off", async ({ page }) => {
  const { songs, shuffle } = await openShuffleMix(page);
  const order = await songs.allTextContents();
  const lastTitle = await songs.first().locator(".hs-song-label strong").innerText();
  await page.getByTitle("Autoplay: on").click();
  await page.getByTitle("Repeat: off").click();
  await page.getByTitle("Repeat: all").click();
  await page.evaluate(() => { Math.random = () => 0.99; });
  await shuffle.click();
  await expect(songs.last()).toHaveClass(/active/);
  await expect(page.getByTitle("Shuffle", { exact: true })).toHaveClass(/active/);
  await expect(page.getByTitle("Autoplay: on")).toBeVisible();
  await expect(page.getByTitle("Repeat: off")).toBeVisible();
  await expect(page.locator(".hololive-persistent-player iframe")).toBeVisible();
  await page.evaluate(() => (window as typeof window & { __holoshelfYoutubeEmitEnded: () => void }).__holoshelfYoutubeEmitEnded());
  await expect(songs.nth(3)).toHaveClass(/active/);
  const upcoming = await page.locator(".hs-peek strong").innerText();
  await page.getByTitle("Next", { exact: true }).click();
  await expect(songs.nth(2)).toHaveClass(/active/);
  await expect(page.locator(".hs-meta strong")).toHaveText(upcoming);
  expect(await songs.allTextContents()).toEqual(order);
  await page.getByRole("link", { name: "Tier List" }).click();
  const mini = page.locator(".hololive-persistent-player.mini");
  await expect(mini.getByTitle("Next playlist song")).toBeEnabled();
  const previous = await mini.locator("iframe").getAttribute("src");
  await page.evaluate(() => (window as typeof window & { __holoshelfYoutubeEmitEnded: () => void }).__holoshelfYoutubeEmitEnded());
  await expect(mini.locator("iframe")).not.toHaveAttribute("src", previous!);
  await expect(mini.getByTitle("Next playlist song")).toBeEnabled();
  await mini.getByTitle("Next playlist song").click();
  await expect(mini.getByTitle("Next playlist song")).toBeDisabled();
  await page.getByRole("link", { name: "Player" }).click();
  await expect(page.getByTitle("Next", { exact: true })).toBeDisabled();
  await expect(page.locator(".hs-meta strong")).toHaveText(lastTitle);
});

test("playlist shuffle handles new passes, manual restarts, normal play and leaving the playlist", async ({ page }) => {
  const { songs, shuffle } = await openShuffleMix(page);
  const toggle = page.getByTitle("Shuffle", { exact: true });
  const next = page.getByTitle("Next", { exact: true });
  await page.evaluate(() => { Math.random = () => 0; });
  await page.getByTitle("Repeat: off").click();
  await shuffle.click();
  for (const i of [0, 1, 2, 3, 4, 0, 1]) {
    await expect(songs.nth(i)).toHaveClass(/active/);
    await next.click();
  }
  await expect(songs.nth(2)).toHaveClass(/active/);
  await page.getByTitle("Previous", { exact: true }).click();
  await expect(songs.nth(1)).toHaveClass(/active/);
  await next.click();
  await expect(songs.nth(3)).toHaveClass(/active/);
  await shuffle.click();
  await expect(songs.nth(0)).toHaveClass(/active/);
  await next.click();
  await expect(songs.nth(1)).toHaveClass(/active/);
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await next.click();
  await expect(songs.nth(2)).toHaveClass(/active/);
  await toggle.click();
  await next.click();
  await expect(songs.nth(0)).toHaveClass(/active/);
  await page.getByRole("button", { name: "Play Mix", exact: true }).click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await next.click();
  await expect(songs.nth(1)).toHaveClass(/active/);
  await shuffle.click();
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.locator(".hololive-library-row").last().getByTitle("Play now").click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  await shuffle.click();
  await expect(songs.nth(0)).toHaveClass(/active/);
  await next.click();
  await expect(songs.nth(1)).toHaveClass(/active/);
});

test("playlist shuffle starts fresh across overlapping playlists and skips playback errors", async ({ page }) => {
  const { songs, shuffle } = await openShuffleMix(page);
  const titles = await songs.locator(".hs-song-label strong").allInnerTexts();
  const current = page.locator(".hs-meta strong");
  const next = page.getByTitle("Next", { exact: true });
  await page.locator(".hololive-playlist-entry.expanded .hololive-playlist-toggle").click();
  await page.getByTitle("Create playlist").click();
  await page.getByLabel("New playlist name").fill("Second");
  await page.getByTitle("Create new playlist").click();
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByTitle("Add visible songs to playlist").click();
  await page.getByRole("menuitemcheckbox", { name: /Second/ }).click();
  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  await page.locator(".hololive-playlist-entry.expanded .hololive-playlist-toggle").click();
  await page.evaluate(() => { Math.random = () => 0; });
  await shuffle.click();
  await expect(current).toHaveText(titles[0]);
  await next.click();
  await expect(current).toHaveText(titles[1]);
  await page.getByRole("button", { name: "Shuffle play Second" }).click();
  await expect(current).toHaveText(titles[0]);
  await expect(page.getByTitle("Previous", { exact: true })).toBeDisabled();
  await expect(page.getByTitle("Pause", { exact: true })).toBeVisible();
  await page.evaluate(() => (window as typeof window & { __holoshelfYoutubeEmitError: (code: number) => void }).__holoshelfYoutubeEmitError(150));
  await expect(current).toHaveText(titles[1]);
  await next.click();
  await expect(current).toHaveText(titles[2]);
  await shuffle.click();
  await expect(current).toHaveText(titles[0]);
  await next.click();
  await expect(current).toHaveText(titles[1]);
});

test("@smoke uses the Hololive player route with playlists and queue actions", async ({ page }) => {
  const switchBoxBefore = await page.locator(".hololive-view-switch").boundingBox();
  await page.getByRole("link", { name: "Player" }).click();

  await expect(page).toHaveURL(/\/module\/hololive\/player/);
  await expect(page.locator(".hololive-player-layout")).toBeVisible();
  await expect(page.locator(".hololive-player-page.hololive-player-layout")).toHaveCount(1);
  await expect(page.locator(".hololive-player-page > .hololive-player-layout")).toHaveCount(0);
  const switchBoxAfter = await page.locator(".hololive-view-switch").boundingBox();
  expect(switchBoxBefore).not.toBeNull();
  expect(switchBoxAfter).not.toBeNull();
  expect(switchBoxAfter!.x).toBeLessThan(45);
  expect(Math.abs(switchBoxAfter!.y - switchBoxBefore!.y)).toBeLessThanOrEqual(1);
  await expect(page.locator(".hololive-view-switch")).toHaveCSS("position", "sticky");
  await expect(page.locator(".hololive-youtube-empty")).toContainText("Select a song");
  await expect(page.locator(".hololive-library-row")).toHaveCount(5);
  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  await expect(page.locator(".hololive-playlist-stack")).toContainText("Favorites");
  await expect(page.locator(".hololive-playlist-panel .hololive-player-song-list li")).toHaveCount(0);

  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByRole("button", {name: "Filter and sort"}).click();
  const filters = page.getByRole("dialog",{name:"Library filters"});
  const choice = (label:string, name:string)=>filters.getByRole("group",{name:label,exact:true})
    .getByRole("button",{name,exact:true});
  for (const [group, option, reset] of [["Type","Originals","All"],["Sort","Most views","Newest"],
    ["Vocals","Solo","All"],["Rating","Favorite","All"]]) {
    await choice(group,option).click();
    await expect(choice(group,option)).toHaveAttribute("aria-pressed","true");
    await choice(group,reset).click();
  }
  const talentFilter = filters.getByRole("searchbox",{name:"Search members"});
  await talentFilter.fill("sora");
  await choice("Members","Tokino Sora").click();
  await expect(choice("Members","Tokino Sora")).toHaveAttribute("aria-pressed","true");
  await filters.getByRole("button",{name:"Clear members"}).click();
  await expect(choice("Members","Tokino Sora")).toHaveAttribute("aria-pressed","false");

  await page.getByRole("button", {name: "Filter and sort"}).click();
  await page.getByRole("combobox", { name: "Songs per page" }).click();
  await page.getByRole("listbox", { name: "Songs per page" }).getByRole("option", { name: "25" }).click();
  await expect(page.locator(".hololive-library-footer")).toContainText("1-5");
  await expect(page.locator(".hololive-library-footer")).toContainText("5 songs");
  await expect(page.locator(".hololive-library-page-pill")).toContainText("Page");

  const libraryBox = await page.locator(".hololive-library-panel").boundingBox();
  const playerBox = await page.locator(".hololive-player-main").boundingBox();
  expect(playerBox!.x + playerBox!.width).toBeLessThanOrEqual(libraryBox!.x);
  for (const name of ["Playlists", "Queue", "Library"]) {
    await page.getByRole("button", { name, exact: true }).click();
    expect(await page.locator(".hololive-player-main").boundingBox()).toEqual(playerBox);
  }
  await expect
    .poll(() =>
      page.evaluate(() => {
        const playerPage = document.querySelector(".hololive-player-page");
        return playerPage ? playerPage.scrollHeight - playerPage.clientHeight : 0;
      })
    )
    .toBeLessThanOrEqual(1);

  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  await page.getByTitle("Create playlist").click();
  await page.getByLabel("New playlist name").fill("Roadtrip");
  await page.getByTitle("Create new playlist").click();
  await expect(page.locator(".hololive-playlist-stack")).toContainText("Roadtrip");

  await page.getByRole("button", { name: "Library", exact: true }).click();
  await page.getByTitle("Add visible songs to queue").click();
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect(page.locator(".hololive-queue-panel .hololive-player-song-list li")).toHaveCount(5);
  await page.locator(".hololive-queue-panel").getByTitle("Clear queue").click();
  await expect(page.locator(".hololive-queue-panel .hololive-player-song-list li")).toHaveCount(0);

  await page.getByRole("button", { name: "Library", exact: true }).click();
  const firstSong = page.locator(".hololive-library-row").filter({ hasText: "Tokino Sora Original Song" }).first();
  const secondSong = page.locator(".hololive-library-row").filter({ hasText: "Tokino Sora Cover Song" });
  await expect(firstSong.getByTitle("Add to queue")).toBeEnabled();
  await firstSong.getByTitle("Add to queue").click();
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect(page.locator(".hololive-queue-panel .hololive-player-song-list li")).toHaveCount(1);
  await expect(page.locator(".hololive-youtube-empty")).toContainText("Select a song");
  await page.locator(".hololive-queue-panel").getByTitle("Clear queue").click();
  await expect(page.locator(".hololive-queue-panel .hololive-player-song-list li")).toHaveCount(0);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await firstSong.getByRole("button", { name: /Unmarked marker for Tokino Sora Original Song/ }).click();
  await firstSong.getByRole("menuitemradio", { name: "Favorite" }).click();
  await expect(firstSong.getByRole("button", { name: /Favorite marker for Tokino Sora Original Song/ })).toBeVisible();
  await firstSong.getByRole("button", { name: /Add Tokino Sora Original Song to playlist/ }).click();
  await firstSong.getByRole("menuitemcheckbox", { name: /Roadtrip/ }).click();
  const roadtripPlaylist = page.locator(".hololive-playlist-entry").filter({ hasText: "Roadtrip" });
  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  await expect(roadtripPlaylist.locator(".hololive-player-song-list li")).toHaveCount(1);
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await firstSong.getByRole("button", { name: /Add Tokino Sora Original Song to playlist/ }).click();
  const roadtripChoice = firstSong.getByRole("menuitemcheckbox", { name: /Roadtrip/ });
  await expect(roadtripChoice).toHaveAttribute("aria-checked", "true");
  await expect(roadtripChoice.locator(".hololive-playlist-membership.active")).toBeVisible();
  await roadtripChoice.click();
  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  await expect(roadtripPlaylist.locator(".hololive-player-song-list li")).toHaveCount(0);
  await expect(page.locator(".hololive-action-toast")).toContainText("Removed from Roadtrip");
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await firstSong.getByRole("button", { name: /Add Tokino Sora Original Song to playlist/ }).click();
  await firstSong.getByRole("menuitemcheckbox", { name: /Roadtrip/ }).click();
  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  await expect(roadtripPlaylist.locator(".hololive-player-song-list li")).toHaveCount(1);
  await roadtripPlaylist.locator(".hololive-playlist-toggle").click();
  await expect(roadtripPlaylist.locator(".hololive-player-song-list li")).toHaveCount(0);
  await roadtripPlaylist.locator(".hololive-playlist-toggle").click();
  await expect(roadtripPlaylist.locator(".hololive-player-song-list li")).toHaveCount(1);
  await roadtripPlaylist.locator(".hololive-player-song-main").click();
  await expect(page.locator(".hololive-action-toast")).toContainText("Loaded in player");
  await expect(roadtripPlaylist.locator(".hololive-player-song-list li").first()).toHaveClass(/active/);
  await expect(firstSong).toHaveClass(/playing/);

  await roadtripPlaylist.getByTitle("Play playlist").click();
  await expect(page.locator(".hololive-now-playing")).toContainText("Tokino Sora Original Song");
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect(page.locator(".hololive-queue-panel .hololive-player-song-list li")).toHaveCount(0);
  const playerMain = page.locator(".hololive-player-main");
  await expect(playerMain.getByRole("button", { name: /Add Tokino Sora Original Song to playlist/ })).toBeVisible();
  await expect(playerMain.getByRole("button", { name: /Favorite marker for Tokino Sora Original Song/ })).toBeVisible();
  await playerMain.getByRole("button", { name: /Favorite marker for Tokino Sora Original Song/ }).click();
  await playerMain.getByRole("menuitemradio", { name: "Like", exact: true }).click();
  await expect(playerMain.getByRole("button", { name: /Like marker for Tokino Sora Original Song/ })).toBeVisible();

  await page.getByRole("button", { name: "Library", exact: true }).click();
  await firstSong.getByTitle("Add to queue").click();
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect(page.locator(".hololive-queue-panel .hololive-player-song-list li")).toHaveCount(1);
  const firstQueueRow = page.locator(".hololive-queue-panel .hololive-player-song-list li").first();
  await expect(firstQueueRow.getByRole("button", { name: /Like marker for Tokino Sora Original Song/ })).toBeVisible();
  await expect(firstQueueRow.getByRole("button", { name: /Add Tokino Sora Original Song to playlist/ })).toBeVisible();
  await expect(page.locator(".hololive-now-playing")).toContainText("Tokino Sora Original Song");
  await expect(page.getByTitle("Save queue")).toBeEnabled();
  await expect(page.locator(".hololive-queue-panel").getByTitle("Clear queue")).toBeEnabled();

  const autoplayToggle = page.locator(".hololive-autoplay-toggle");
  await expect(autoplayToggle).toHaveClass(/active/);
  await autoplayToggle.click();
  await expect(autoplayToggle).not.toHaveClass(/active/);
  await expect(autoplayToggle).toHaveAttribute("title", "Autoplay: off");
  await autoplayToggle.click();
  await expect(autoplayToggle).toHaveAttribute("title", "Autoplay: on");

  await page.getByRole("button", { name: "Library", exact: true }).click();
  await secondSong.getByTitle("Add to queue").click();
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect(page.locator(".hololive-queue-panel .hololive-player-song-list li")).toHaveCount(2);
  const queueRows = page.locator(".hololive-queue-panel .hololive-player-song-list li");
  await expect(queueRows.nth(0)).toContainText("Tokino Sora Original Song");
  await expect(queueRows.nth(1)).toContainText("Tokino Sora Cover Song");
  await expect(queueRows.nth(0).getByTitle("Drag to reorder")).toBeVisible();
  await expect(queueRows.nth(0).getByTitle("Play now")).toBeVisible();
  await dragCenterTo(page, queueRows.nth(1).getByTitle("Drag to reorder"), queueRows.nth(0), { x: 12, y: 8 });
  await expect(queueRows.nth(0)).toContainText("Tokino Sora Cover Song");
  await page.waitForTimeout(180);
  await queueRows.nth(0).locator(".hololive-player-song-main").click();
  await expect(page.locator(".hololive-now-playing")).toContainText("Tokino Sora Cover Song");
  await expect(page.locator(".hololive-action-toast")).toContainText("Loaded in player");

  await page.getByRole("button", { name: "Library", exact: true }).click();
  await secondSong.getByTitle("Play now").click();
  await expect(page.locator(".hs-play")).toHaveAttribute("title", "Pause");
  await expect(page.locator(".hololive-now-playing")).toContainText("Tokino Sora Cover Song");
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect(page.locator(".hololive-queue-panel .hololive-player-song-list li")).toHaveCount(2);
  await expect(secondSong).toHaveClass(/playing/);

  for (let index = 0; index < 3; index += 1) {
    await page.getByRole("link", { name: "Tier List" }).click();
    await expect(page.locator(".hololive-tier-board")).toBeVisible();
    await page.getByRole("link", { name: "Player" }).click();
    await expect(page.locator(".hololive-player-layout")).toBeVisible();
    await expect(page.locator(".boot-screen-error")).toHaveCount(0);
  }

  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await page.locator(".hololive-queue-panel").getByTitle("Clear queue").click();
  await expect(page.locator(".hololive-queue-panel .hololive-player-song-list li")).toHaveCount(0);
  await expect(page.locator(".hololive-now-playing")).toContainText("Tokino Sora Cover Song");
});

test("Player tab highlights stay inside their labels and preserve the selected underline", async ({ page }) => {
  await page.getByRole("link", { name: "Player" }).click();
  const tab = (name: string) => page.locator(".hs-tabs").getByRole("button", { name, exact: true });
  const underline = (button: Locator) => button.evaluate(el => getComputedStyle(el, "::after").backgroundColor);
  const library = tab("Library");
  const playlists = tab("Playlists");
  await expect(library).toHaveAttribute("aria-pressed", "true");
  const initial = await library.boundingBox();
  await library.hover();
  await expect(library).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await expect.poll(() => underline(library)).toBe("rgb(118, 221, 255)");
  await playlists.hover();
  await expect.poll(() => underline(playlists)).toBe("rgba(118, 221, 255, 0.38)");
  await expect(playlists).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await playlists.click();
  await page.keyboard.press("Shift+Tab");
  await expect(library).toBeFocused();
  await expect.poll(() => underline(playlists)).toBe("rgb(118, 221, 255)");
  expect(await library.boundingBox()).toEqual(initial);
});

test("Player divider resizes songs and video without restarting playback", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("link", { name: "Player" }).click();
  const divider = page.getByRole("separator", { name: "Player width" });
  const grid = page.locator(".hololive-player-grid");
  const deck = page.locator(".hololive-player-main");
  const browser = page.locator(".hs-browser");
  const row = page.locator(".hololive-library-row").first();
  const frame = page.locator(".hololive-persistent-player iframe");
  const width = (element: Locator) => element.evaluate(el => Math.round(el.getBoundingClientRect().width));
  await page.getByRole("button",{name:/^Play all \(/}).click();
  await expect(page.locator(".hs-peek strong")).toBeVisible();
  await expect(frame).toBeVisible();
  await frame.evaluate(el => el.setAttribute("data-initial", "true"));
  const initial = await width(deck);
  const video = await width(frame);
  const song = await width(row);
  const handle = await divider.boundingBox();
  await page.mouse.move(handle!.x + handle!.width / 2, handle!.y + 100);
  await page.mouse.down();
  await expect(frame).toHaveCSS("pointer-events", "none");
  await page.mouse.move(420, handle!.y + 100);
  await page.mouse.up();
  await expect(frame).toHaveCSS("pointer-events", "auto");
  await expect.poll(() => width(deck)).toBeCloseTo(420, -1);
  await expect.poll(() => width(frame)).toBeLessThan(video - 200);
  expect(await width(row)).toBeGreaterThan(song + 200);
  await page.getByRole("button", { name: "Expand browser" }).click();
  await expect(divider).toHaveCount(0);
  await page.getByRole("button", { name: "Restore split view" }).click();
  await expect.poll(() => width(deck)).toBeCloseTo(420, -1);
  await dragCenterTo(page, divider, grid, { x: 1400, y: 100 });
  await expect.poll(() => width(browser)).toBe(392);
  expect(await width(row)).toBeLessThan(song - 100);
  await expect.poll(() => width(frame)).toBeGreaterThan(video + 100);
  expect(await deck.evaluate(el => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1);
  await expect(frame).toHaveAttribute("data-initial", "true");
  await expect(page.getByTitle("Pause", { exact: true })).toBeVisible();
  await divider.dblclick();
  await expect.poll(() => width(deck)).toBe(initial);
  await divider.press("Shift+ArrowLeft");
  const custom = await width(deck);
  expect(custom).toBe(initial - 72);
  await page.reload();
  await expect.poll(() => width(deck)).toBe(custom);
  await page.setViewportSize({ width: 1120, height: 760 });
  await expect.poll(() => width(deck)).toBeCloseTo(custom * 1120 / 1440, -1);
  for (const key of ["Home", "End"]) {
    await divider.press(key);
    await expect.poll(() => width(key === "Home" ? deck : browser)).toBe(key === "Home" ? 400 : 392);
    const overflow = await page.locator(".hololive-player-main, .hs-center, .hs-volume, .hs-modes, .hs-tabs, .hs-actions, .hololive-library-footer, .hololive-library-row")
      .evaluateAll(nodes => nodes.filter(n => n.clientWidth && (n.scrollWidth > n.clientWidth + 1 ||
        n.scrollHeight > n.clientHeight + 1)).map(n => n.className));
    expect(overflow).toEqual([]);
  }
  await divider.press("Enter");
  await expect(divider).toHaveAttribute("aria-valuenow", "57");
  await divider.hover();
  await page.mouse.down();
  await page.mouse.move(480, 260);
  await expect(divider).toHaveAttribute("aria-valuenow", "43");
  await page.keyboard.press("Escape");
  await expect(divider).toHaveAttribute("aria-valuenow", "57");
  await page.mouse.up();
});

test("Docked Player resizes vertically and remembers its own split", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("link", { name: "Player" }).click();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const deck = page.locator(".hololive-player-main");
  const browser = page.locator(".hs-browser");
  const frame = page.locator(".hololive-persistent-player iframe");
  const side = page.getByRole("separator", { name: "Player width" });
  const dock = page.getByRole("separator", { name: "Player height" });
  const height = (node: Locator) => node.evaluate(el => el.clientHeight);
  await page.locator(".hololive-library-row").first().getByTitle("Play now").click();
  await expect(frame).toBeVisible();
  await frame.evaluate(el => el.setAttribute("data-initial", "true"));
  await side.press("Shift+ArrowLeft");
  const width = await deck.evaluate(el => el.clientWidth);
  await button("Dock player").click();
  await expect(dock).toHaveAttribute("aria-orientation", "horizontal");
  await expect(dock).toHaveCSS("cursor", "row-resize");
  const initial = await height(deck);
  expect(initial).toBe(92);
  await expect(frame).toBeHidden();
  const list = await height(browser);
  await dock.press("ArrowUp");
  expect(await height(deck)).toBeGreaterThan(initial);
  await dock.press("ArrowDown");
  expect(await height(deck)).toBe(initial);
  const move = async (delta: number) => {
    const b = (await dock.boundingBox())!;
    await page.mouse.move(b.x + 120, b.y + b.height / 2);
    await page.mouse.down();
    await expect(frame).toHaveCSS("pointer-events", "none");
    await page.mouse.move(b.x + 120, b.y + b.height / 2 + delta);
  };
  await move(-200);
  await page.mouse.up();
  await expect.poll(() => height(deck)).toBe(initial + 200);
  expect(await height(browser)).toBe(list - 200);
  await expect(frame).toBeVisible();
  await expect.poll(() => height(frame)).toBe(initial + 200 - 24);
  await move(250);
  await expect.poll(() => height(deck)).toBe(initial);
  await expect(frame).toBeHidden();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(() => height(deck)).toBe(initial + 200);
  await expect(frame).toBeVisible();
  await expect(frame).toHaveCSS("pointer-events", "auto");
  await button("Restore split view").click();
  expect(await deck.evaluate(el => el.clientWidth)).toBe(width);
  await button("Expand video").click();
  await expect(page.getByRole("separator")).toHaveCount(0);
  await button("Restore split view").click();
  await expect(frame).toHaveAttribute("data-initial", "true");
  await expect(button("Pause")).toBeVisible();
  await page.reload();
  await button("Expand browser").click();
  await expect.poll(() => height(deck)).toBe(initial + 200);
  await dock.dblclick();
  await expect.poll(() => height(deck)).toBe(initial);
  for (const [width, height] of [[1120, 760], [1366, 768], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    for (const key of ["End", "Home"]) {
      await dock.press(key);
      await expect.poll(() => deck.evaluate((el, compact) => {
        const video = el.querySelector(".hololive-youtube-frame")!.getBoundingClientRect();
        const details = el.querySelector(".hs-details")!.getBoundingClientRect();
        const fits = compact ? el.clientHeight === 92 && !video.height :
          video.height >= 200 && Math.abs(video.width - video.height * 16 / 9) < 1 && video.right < details.left;
        return fits && details.bottom <= el.getBoundingClientRect().bottom &&
          [...el.querySelectorAll(".hs-center, .hs-volume, .hs-modes")].every(c => c.scrollWidth <= c.clientWidth + 1);
      }, key === "Home")).toBe(true);
      expect(await browser.evaluate(el => el.clientHeight)).toBeGreaterThanOrEqual(320);
    }
  }
});

test("Compact Player starts and controls songs with the video collapsed", async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 760 });
  await page.getByRole("link", { name: "Player" }).click();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const dock = page.getByRole("separator", { name: "Player height" });
  const frame = page.locator(".hololive-persistent-player iframe");
  const deck = page.locator(".hololive-player-main");
  const centered = async () => {
    const delta = await page.locator(".hs-play").evaluate(el => {
      const b = el.getBoundingClientRect();
      return Math.abs(b.left + b.width / 2 - window.innerWidth / 2);
    });
    expect(delta).toBeLessThan(0.6);
  };
  await button("Expand browser").click();
  await expect(deck).toHaveCSS("height", "92px");
  await centered();
  await page.getByRole("button",{name:/^Play all \(/}).click();
  await expect(frame).toBeAttached();
  await expect(frame).toBeHidden();
  await expect(button("Pause")).toBeVisible();
  await button("Pause").click();
  await button("Play").click();
  await button("Mute").click();
  await button("Unmute").click();
  await page.getByRole("slider", { name: "Seek" }).press("ArrowRight");
  await expect(page.locator(".hololive-youtube-api-host")).toHaveAttribute("data-seek", "13");
  await button("Download").click();
  await expect(button("Download thumbnail")).toBeVisible();
  await page.keyboard.press("Escape");
  const song = page.locator(".hs-meta strong");
  const first = await song.innerText();
  await page.getByTitle("Next", { exact: true }).click();
  await expect(song).not.toHaveText(first);
  await expect(frame).toBeHidden();
  await expect(button("Pause")).toBeVisible();

  for (const pixels of [48, 92, 120, 150, 223, 224, 240, 275, 290, 340]) {
    const handle = (await dock.boundingBox())!;
    await page.mouse.move(handle.x + 90, handle.y + 6);
    await page.mouse.down();
    await page.mouse.move(handle.x + 90, 760 - pixels);
    await page.mouse.up();
    await expect.poll(() => deck.evaluate(el => el.clientHeight)).toBe(Math.max(92, pixels));
    await centered();
    if (pixels < 224) await expect(frame).toBeHidden();
    else await expect(frame).toBeVisible();
    const fits = await deck.evaluate(el => {
      const box = el.getBoundingClientRect();
      const controls = [...el.querySelectorAll(".hs-details :is(button, input, .hs-meta), .hololive-youtube-frame")]
        .map(c => c.getBoundingClientRect()).filter(c => c.width);
      return controls.every((a, i) => a.width && a.height && a.top >= box.top + 5 && a.bottom <= box.bottom &&
        a.left >= box.left && a.right <= box.right && controls.slice(i + 1).every(b =>
          a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
    });
    expect(fits).toBe(true);
  }
  await dock.press("Home");
  await page.reload();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await button("Dock player").click();
  await expect(dock).toHaveAttribute("aria-valuetext", "92 pixels");
  await expect(deck).toHaveCSS("height", "92px");
  await centered();
});

test("Widescreen dock clamps older sizes and keeps the seek bar below centered controls", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("hololive.player.dockHeight", "64"));
  await page.reload();
  await page.getByRole("link", { name: "Player" }).click();
  await page.getByRole("button", { name: "Dock player" }).click();
  const dock = page.getByRole("separator", { name: "Player height" });
  const deck = page.locator(".hololive-player-main");
  await expect(deck).toHaveCSS("height", "92px");
  await page.locator(".hololive-library-row").first().getByTitle("Play now").click();
  await expect(page.locator(".hs-play")).toHaveAttribute("title", "Pause");
  for (const width of [1120, 1365, 1440, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    for (const key of ["Home", "Shift+ArrowUp", "End"]) {
      await dock.press(key);
      await expect.poll(() => deck.evaluate(el => {
        const box = (selector: string) => el.querySelector(selector)!.getBoundingClientRect();
        const play = box(".hs-play"), seek = box(".hs-progress"), video = box(".hololive-youtube-frame");
        const center = box(".hs-center"), first = box(".hs-center button:first-child");
        const last = box(".hs-center button:last-child");
        return Math.abs(play.left + play.right - innerWidth) <= 1 &&
          Math.abs(first.left + last.right - innerWidth) <= 1 &&
          (video.width ? video.right < center.left || video.bottom < center.top :
            seek.top > center.bottom && Math.abs(seek.left + seek.right - innerWidth) <= 1);
      })).toBe(true);
    }
  }
  await dock.dblclick();
  await expect(deck).toHaveCSS("height", "92px");
});

test("Player layout changes keep the live iframe, transport, search and downloads", async ({ page }) => {
  await page.getByRole("link", {name: "Player"}).click();
  const button = (name: string) => page.getByRole("button", {name, exact: true});
  await page.locator(".hololive-library-row").first().getByTitle("Play now").click();
  const host = page.locator(".hololive-youtube-api-host");
  const frame = page.locator(".hololive-persistent-player iframe");
  await expect(frame).toBeVisible();
  await frame.evaluate(el => el.setAttribute("data-initial", "true"));
  const seek = page.getByRole("slider", {name: "Seek"});
  await expect(seek).toBeEnabled();
  await seek.press("ArrowRight");
  await expect(host).toHaveAttribute("data-seek", "13");
  await page.getByRole("slider", {name: "Volume"}).press("ArrowLeft");
  await expect(host).toHaveAttribute("data-volume", "64");
  await button("Mute").click();
  await button("Unmute").click();
  await button("Pause").click();
  await button("Play").click();
  await button("Download").click();
  await expect(button("Download MP3")).toBeEnabled();
  await expect(button("Download thumbnail")).toBeEnabled();
  await page.keyboard.press("Escape");
  for (const [width, height] of [[1120,760], [1600,900], [1920,1080]]) {
    await page.setViewportSize({width, height});
    for (const action of ["Expand browser", "Expand video", "Restore split view"]) {
      await button(action).click();
      await expect(frame).toHaveAttribute("data-initial", "true");
      await expect(button("Pause")).toBeVisible();
      if (action === "Expand browser") {
        await expect(frame).toBeHidden();
      } else await expect.poll(async () => {
        const a = await page.locator(".hololive-youtube-frame-anchor").boundingBox();
        const b = await frame.boundingBox();
        return !!a && !!b && b.width >= 200 && b.height >= 200 &&
          Math.abs(a.x-b.x) <= 1 && Math.abs(a.y-b.y) <= 1 && Math.abs(a.width-b.width) <= 1 &&
          Math.abs(a.height-b.height) <= 1 && b.y+b.height <= height;
      }).toBe(true);
      const overflow = await page.locator(".hololive-player-main, .hololive-player-grid, .hololive-player-controls, .hs-tabs, .hs-actions")
        .evaluateAll(nodes => nodes.filter(node => node.clientWidth && (node.scrollWidth > node.clientWidth+1 ||
          node.scrollHeight > node.clientHeight+1)).map(node => node.className));
      expect(overflow).toEqual([]);
    }
  }
  await button("Queue").click();
  await page.keyboard.press("/");
  await page.getByRole("searchbox").fill("Tokino Sora Cover Song");
  await expect(page.locator(".hololive-library-row")).toHaveCount(1);
  await expect(frame).toHaveAttribute("data-initial", "true");
});

test("Player members scroll after a pause and reopen with complete rows", async ({page}) => {
  await page.getByRole("link", {name:"Player"}).click();
  const toggle = page.getByRole("button", {name:"Filter and sort"});
  await toggle.click();
  const panel = page.getByRole("dialog", {name:"Library filters"});
  const grid = panel.getByRole("group", {name:"Members",exact:true});
  const branches = panel.getByRole("group", {name:"Browse members"});
  await expect(branches.getByRole("button")).toHaveText(["All","JP","ID","EN","DEV_IS"]);
  await grid.hover();
  const offset = () => grid.evaluate(list => list.scrollTop);
  for (const delta of [9, 11, 80, 9, -12, -8]) {
    const start = await offset();
    await page.mouse.wheel(0,delta);
    // Let the browser settle each gesture. Mandatory snapping used to undo small moves here.
    await page.waitForTimeout(350);
    expect(await offset()).toBeCloseTo(start + delta, 0);
  }
  await branches.getByRole("button",{name:"EN",exact:true}).click();
  await expect.poll(offset).toBe(0);
  await grid.getByRole("button",{name:"Elizabeth Rose Bloodflame"}).click();
  await expect.poll(()=>grid.evaluate(el=>Array.from(el.querySelectorAll("button span:last-of-type"))
    .every(label=>label.scrollWidth<=label.clientWidth+1 && label.scrollHeight<=label.clientHeight+1))).toBe(true);
  await branches.getByRole("button",{name:"JP",exact:true}).click();
  await grid.getByRole("button",{name:"Tokoyami Towa"}).click();
  await panel.getByRole("button",{name:"Close filters"}).click();
  await expect(page.locator(".hs-chips")).toContainText("2 members");
  await toggle.click();
  await expect(grid.getByRole("button",{name:"Tokoyami Towa"})).toBeInViewport({ratio:1});
  const edges = await grid.evaluate(list=>{
    const rect=list.getBoundingClientRect();
    return Array.from(list.querySelectorAll("button")).map(b=>b.getBoundingClientRect())
      .filter(b=>b.bottom>rect.top && b.top<rect.bottom)
      .every(b=>b.top>=rect.top && b.bottom<=rect.bottom);
  });
  expect(edges).toBe(true);
});

test("Player filters intersect favorites, members, type and vocals in a compact panel", async ({page}) => {
  await page.evaluate(async () => {
    const path = "/src/renderer/apiMock.ts", {api} = await import(path);
    for (const youtubeVideoId of ["tokino-sora-mock-original", "tokino-sora-mock-cover"]) {
      await api.invoke("hololive:music-marker:set", {youtubeVideoId, marker:"favorite"});
    }
  });
  await page.setViewportSize({width:1120,height:730});
  await page.getByRole("link", {name:"Player"}).click();
  const toggle = page.getByRole("button",{name:"Filter and sort"});
  const panel = page.getByRole("dialog",{name:"Library filters"});
  const choice = (label:string, name:string) => panel.getByRole("group",{name:label,exact:true})
    .getByRole("button",{name,exact:true});
  const play = page.locator(".lf-play");
  const shuffle = page.getByRole("button",{name:"Shuffle all"});
  await expect(play).toHaveText("Play all (5)");
  await page.getByRole("separator",{name:"Player width"}).press("End");
  await toggle.click();
  for (const [width,height] of [[1120,730],[960,640],[1600,900]]) {
    await page.setViewportSize({width,height});
    await expect.poll(()=>panel.evaluate(el=>{
      const rect=el.getBoundingClientRect();
      return rect.left>=0 && rect.right<=innerWidth && rect.bottom<=innerHeight &&
        el.scrollWidth<=el.clientWidth && Array.from(el.querySelectorAll(".lf-row button")).every(b=>b.scrollWidth<=b.clientWidth+1);
    })).toBe(true);
  }
  await panel.getByRole("searchbox").fill("sora");
  await choice("Members","Tokino Sora").click();
  await choice("Rating","Favorite").click();
  await expect(play).toHaveText("Play all (2)");
  await choice("Type","Originals").click();
  await choice("Vocals","Solo").click();
  await expect(panel).toContainText("1 song");
  await expect(play).toHaveText("Play all (1)");
  await choice("Vocals","Group").click();
  await expect(play).toHaveText("Play all (0)");
  await expect(play).toBeDisabled();
  await expect(shuffle).toBeDisabled();
  await choice("Vocals","Solo").click();
  await choice("Type","Covers").click();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(page.locator(".hololive-library-row")).toHaveCount(1);
  await play.click();
  await expect(page.locator(".hs-meta strong")).toHaveText("Tokino Sora Cover Song");
  await page.getByRole("button",{name:"Remove Covers"}).click();
  await expect(play).toHaveText("Play all (2)");
  await toggle.click();
  await panel.getByRole("button",{name:"Reset",exact:true}).click();
  await expect(play).toHaveText("Play all (5)");
  await expect(page.locator(".hs-chips")).toHaveCount(0);
});

test("Player Shuffle all keeps its lineup when browsing and stops after one pass", async ({page}) => {
  await page.getByRole("link",{name:"Player"}).click();
  const all = page.locator(".lf-play");
  const current = page.locator(".hs-meta strong");
  const next = page.getByTitle("Next",{exact:true});
  const shuffle = page.getByRole("button",{name:"Shuffle all"});
  const mode = page.getByTitle("Shuffle",{exact:true});
  await expect(all).toHaveText("Play all (5)");
  const songs = await page.locator(".hololive-library-row strong").allInnerTexts();
  await shuffle.click();
  await expect(mode).toHaveAttribute("aria-pressed","true");
  await page.getByRole("button",{name:"Filter and sort"}).click();
  await page.getByRole("group",{name:"Type",exact:true}).getByRole("button",{name:"Covers"}).click();
  await page.getByRole("button",{name:"Close filters"}).click();
  await expect(all).toHaveText("Play all (1)");
  const heard=[await current.innerText()];
  for (let i=1; i<songs.length; i++) {
    const upcoming = await page.locator(".hs-peek strong").innerText();
    await next.click();
    await expect(current).toHaveText(upcoming);
    heard.push(upcoming);
  }
  expect(heard.sort()).toEqual(songs.sort());
  await expect(next).toBeDisabled();
  await all.click();
  await expect(mode).toHaveAttribute("aria-pressed","false");
  await expect(current).toHaveText("Tokino Sora Cover Song");
  await expect(next).toBeDisabled();
  await page.getByRole("button",{name:"Remove Covers"}).click();
  await expect(all).toHaveText("Play all (5)");
  await shuffle.click();
  await expect(next).toBeEnabled();
  await page.locator(".hololive-library-row:not(.playing) .hs-library-song").first().click();
  await expect(mode).toHaveAttribute("aria-pressed","false");
  await expect(next).toBeDisabled();
});

test("Player queue preview matches shuffle, Play next, repeat and autoplay", async ({page}) => {
  await page.getByRole("link", {name: "Player"}).click();
  await page.getByRole("button",{name:/^Play all \(/}).click();
  const current = page.locator(".hs-meta strong");
  const upcoming = page.locator(".hs-peek strong");
  const ended = () => page.evaluate(() => (window as typeof window & {__holoshelfYoutubeEmitEnded: () => void}).__holoshelfYoutubeEmitEnded());
  await expect(upcoming).toBeVisible();
  await page.getByTitle("Shuffle", {exact: true}).click();
  await expect(page.getByTitle("Shuffle", {exact:true})).toHaveAttribute("aria-pressed", "true");
  const next = await upcoming.innerText();
  await page.getByTitle("Next", {exact:true}).click();
  await expect(current).toHaveText(next);
  const pick = page.locator(".hololive-library-row:not(.playing)").first();
  const title = await pick.locator("strong").innerText();
  await pick.getByRole("button", {name:/marker for/}).click();
  await page.getByRole("button", {name:"Play next", exact:true}).click();
  await expect(upcoming).toHaveText(title);
  await ended();
  await expect(current).toHaveText(title);
  await page.getByTitle("Repeat: off").click();
  await page.getByTitle("Repeat: all").click();
  await expect(page.getByTitle("Repeat: one")).toBeVisible();
  await ended();
  await expect(page.locator(".hololive-youtube-api-host")).toHaveAttribute("data-seek", "0");
  await expect(current).toHaveText(title);
  await page.getByTitle("Autoplay: on").click();
  await expect(page.getByTitle("Autoplay: off")).toBeVisible();
  await ended();
  await expect(page.locator(".hs-play")).toHaveAttribute("title","Play");
  await expect(current).toHaveText(title);
});

test("keeps the selected song in the library after YouTube playback errors", async ({ page }) => {
  await page.locator('.hololive-pool .hololive-idol-tile[data-idol-id="tokino-sora"]').first().click();
  const songs = page.locator(".hololive-profile-shelf .hololive-profile-accordion").filter({hasText: "Original Songs"});
  await songs.locator("summary").click();
  const song = songs.getByRole("button", {name: /^Play Tokino Sora Original Song now$/});
  await song.click();
  const autoplay = page.locator(".hololive-persistent-player.mini").getByRole("button", {name: "Toggle autoplay"});
  await autoplay.click();
  await expect(autoplay).toHaveAttribute("title", "Autoplay: off");
  for (const code of [100, 101, 150]) {
    await page.evaluate(code => (window as typeof window & {__holoshelfYoutubeEmitError: (code: number) => void})
      .__holoshelfYoutubeEmitError(code), code);
    await expect(page.getByText(`Error ${code}.`, {exact: true}).last()).toBeVisible();
    await expect(song).toBeVisible();
  }
});

test("plays a profile song and adds it to a playlist", async ({ page }) => {
  await page.getByRole("link", { name: "Player" }).click();
  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  await page.getByTitle("Create playlist").click();
  await page.getByLabel("New playlist name").fill("Shelf Picks");
  await page.getByTitle("Create new playlist").click();
  await expect(page.locator(".hololive-playlist-stack")).toContainText("Shelf Picks");
  await page.getByRole("link", { name: "Tier List" }).click();

  const tokinoTile = page.locator('.hololive-pool .hololive-idol-tile[data-idol-id="tokino-sora"]').first();

  await tokinoTile.click();
  const originals = page.locator(".hololive-profile-shelf .hololive-profile-accordion").filter({ hasText: "Original Songs" });
  await originals.locator("summary").click();
  await originals.getByRole("button", { name: /^Play Tokino Sora Original Song now$/ }).click();
  await expect(originals.locator(".hololive-song-row").first()).toHaveClass(/playing/);
  await expect
    .poll(() => page.evaluate(() => (window as typeof window & { __holoshelfYoutubePlayCount?: number }).__holoshelfYoutubePlayCount ?? 0))
    .toBeGreaterThan(0);
  await expect
    .poll(() =>
      page.evaluate(() => (window as typeof window & { __holoshelfYoutubeLastVideoId?: string | null }).__holoshelfYoutubeLastVideoId)
    )
    .toBe("tokino-sora-mock-original");
  const miniPlayer = page.locator(".hololive-persistent-player.mini");
  await expect(miniPlayer).toBeVisible();
  await page.locator(".hololive-profile-content").click({ position: { x: 8, y: 8 } });
  await expect(miniPlayer).toBeVisible();
  await expect(miniPlayer.locator("iframe")).toHaveAttribute("src", /tokino-sora-mock-original/);
  const expectedEmbedOrigin = await page.evaluate(() => encodeURIComponent(window.location.origin));
  await expect(miniPlayer.locator("iframe")).toHaveAttribute("src", new RegExp(`origin=${expectedEmbedOrigin.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  await miniPlayer.getByTitle("Next Original Songs song").click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as typeof window & { __holoshelfYoutubeLastVideoId?: string | null }).__holoshelfYoutubeLastVideoId)
    )
    .toBe("tokino-sora-mock-original-2");
  await expect(originals.locator(".hololive-song-row").nth(1)).toHaveClass(/playing/);
  await miniPlayer.getByTitle("Next Original Songs song").click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as typeof window & { __holoshelfYoutubeLastVideoId?: string | null }).__holoshelfYoutubeLastVideoId)
    )
    .toBe("tokino-sora-mock-original-3");
  await miniPlayer.getByTitle("Next Original Songs song").click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as typeof window & { __holoshelfYoutubeLastVideoId?: string | null }).__holoshelfYoutubeLastVideoId)
    )
    .toBe("tokino-sora-mock-original");
  await miniPlayer.getByTitle("Next Original Songs song").click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as typeof window & { __holoshelfYoutubeLastVideoId?: string | null }).__holoshelfYoutubeLastVideoId)
    )
    .toBe("tokino-sora-mock-original-2");
  const miniAutoplayToggle = miniPlayer.getByRole("button", { name: "Toggle autoplay" });
  await expect(miniAutoplayToggle).toHaveAttribute("title", "Autoplay: on");
  await miniAutoplayToggle.click();
  await expect(miniAutoplayToggle).toHaveAttribute("title", "Autoplay: off");
  await miniAutoplayToggle.click();
  await expect(miniAutoplayToggle).toHaveAttribute("title", "Autoplay: on");
  await page.evaluate(() => (window as typeof window & { __holoshelfYoutubeEmitEnded?: () => void }).__holoshelfYoutubeEmitEnded?.());
  await expect
    .poll(() =>
      page.evaluate(() => (window as typeof window & { __holoshelfYoutubeLastVideoId?: string | null }).__holoshelfYoutubeLastVideoId)
    )
    .toBe("tokino-sora-mock-original-3");
  await miniPlayer.getByTitle("Next Original Songs song").click();
  await miniPlayer.getByTitle("Next Original Songs song").click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as typeof window & { __holoshelfYoutubeLastVideoId?: string | null }).__holoshelfYoutubeLastVideoId)
    )
    .toBe("tokino-sora-mock-original-2");
  await expect(originals.locator(".hololive-song-row").nth(1)).toHaveClass(/playing/);
  await miniPlayer.getByRole("button", { name: /Unmarked marker for current song/ }).click();
  await miniPlayer.getByRole("menuitemradio", { name: /^Like$/ }).click();
  await expect(miniPlayer.getByRole("button", { name: /Like marker for current song/ })).toBeVisible();
  await expect(originals.getByRole("button", { name: /^Like marker for Tokino Sora Original Song 2$/ })).toBeVisible();
  await miniPlayer.getByRole("button", { name: "Add current song to playlist" }).click();
  await miniPlayer.getByRole("menuitemcheckbox", { name: /Shelf Picks/ }).click();
  await miniPlayer.getByRole("button", { name: "View current song in profile shelf" }).click();
  await expect(page).toHaveURL(/\/module\/hololive\?profile=tokino-sora&group=original-songs&song=tokino-sora-mock-original-2/);
  await expect(originals).toHaveAttribute("open", "");
  await expect(originals.locator('.hololive-song-row[data-song-id="tokino-sora-mock-original-2"]')).toHaveClass(/focused/);
  await page.getByRole("button", { name: "Close profile" }).click();
  await expect(page.locator(".hololive-profile-shelf")).toHaveCount(0);
  await miniPlayer.getByRole("button", { name: "View current song in profile shelf" }).click();
  await expect(page).toHaveURL(/focus=/);
  await expect(page.locator(".hololive-profile-shelf")).toBeVisible();
  await expect(originals).toHaveAttribute("open", "");
  await expect(originals.locator('.hololive-song-row[data-song-id="tokino-sora-mock-original-2"]')).toHaveClass(/focused/);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const content = document.querySelector(".hololive-profile-content");
        const row = document.querySelector('.hololive-song-row[data-song-id="tokino-sora-mock-original-2"]');
        if (!(content instanceof HTMLElement) || !(row instanceof HTMLElement)) {
          return false;
        }

        const contentRect = content.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();
        return rowRect.top >= contentRect.top && rowRect.bottom <= contentRect.bottom;
      })
    )
    .toBe(true);
  const miniBeforeDrag = await miniPlayer.boundingBox();
  const miniHeader = miniPlayer.locator(".hololive-persistent-player-head");
  const headerBox = await miniHeader.boundingBox();
  expect(miniBeforeDrag).not.toBeNull();
  expect(headerBox).not.toBeNull();
  const dragStartX = headerBox!.x + Math.min(48, Math.max(18, headerBox!.width * 0.18));
  const dragStartY = headerBox!.y + headerBox!.height / 2;
  await page.mouse.move(dragStartX, dragStartY);
  await page.mouse.down();
  await page.mouse.move(dragStartX + 140, dragStartY - 80, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await miniPlayer.boundingBox())?.x ?? 0).toBeGreaterThan((miniBeforeDrag?.x ?? 0) + 40);
  await expect(miniPlayer).toHaveAttribute("data-dragging", "false");

  const resizeHandle = miniPlayer.locator(".hololive-persistent-player-resize.se");
  const resizeBox = await resizeHandle.boundingBox();
  expect(resizeBox).not.toBeNull();
  await page.keyboard.down("Shift");
  await page.mouse.move(resizeBox!.x + resizeBox!.width / 2, resizeBox!.y + resizeBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(resizeBox!.x + resizeBox!.width / 2 + 80, resizeBox!.y + resizeBox!.height / 2 + 80, { steps: 8 });
  await page.mouse.up();
  await page.keyboard.up("Shift");
  const miniAfterResize = await miniPlayer.boundingBox();
  expect(miniAfterResize).not.toBeNull();
  expect(Math.abs((miniAfterResize!.width / (miniAfterResize!.height - 30)) - 16 / 9)).toBeLessThan(0.08);

  const eastResizeHandle = miniPlayer.locator(".hololive-persistent-player-resize.e");
  const eastResizeBox = await eastResizeHandle.boundingBox();
  expect(eastResizeBox).not.toBeNull();
  await page.mouse.move(eastResizeBox!.x + eastResizeBox!.width / 2, eastResizeBox!.y + eastResizeBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(eastResizeBox!.x + eastResizeBox!.width / 2 + 44, eastResizeBox!.y + eastResizeBox!.height / 2, { steps: 4 });
  await page.mouse.up();
  const miniAfterEastResize = await miniPlayer.boundingBox();
  expect(miniAfterEastResize).not.toBeNull();
  expect(miniAfterEastResize!.width).toBeGreaterThan(miniAfterResize!.width + 20);

  await expect(originals.getByRole("button", { name: /Add Tokino Sora Original Song to queue/ })).toHaveCount(0);
  await originals.getByRole("button", { name: /^Add Tokino Sora Original Song to playlist$/ }).click();
  await expect(originals.getByRole("menu", { name: /^Choose playlist for Tokino Sora Original Song$/ })).toBeVisible();
  await originals.getByRole("menuitemcheckbox", { name: /Shelf Picks/ }).click();
  await page.getByRole("button", { name: "Close profile" }).click();

  await page.getByRole("link", { name: "Player" }).click();
  await page.getByRole("button", { name: "Queue", exact: true }).click();
  await expect(page.locator(".hololive-queue-panel .hololive-player-song-list li")).toHaveCount(0);
  await expect(page.locator(".hololive-now-playing")).toContainText("Tokino Sora Original Song 2");
  await page.getByRole("button", { name: "Playlists", exact: true }).click();
  const shelfPicks = page.locator(".hololive-playlist-entry").filter({ hasText: "Shelf Picks" });
  await expect(shelfPicks.locator(".hololive-playlist-toggle strong")).toHaveText("2");
  await shelfPicks.locator(".hololive-playlist-toggle").click();
  await expect(shelfPicks.locator(".hololive-player-song-list li")).toHaveCount(2);
  await expect(shelfPicks).toContainText("Tokino Sora Original Song");

  await page.getByRole("link", { name: "Tier List" }).click();
  const reopenedMiniPlayer = page.locator(".hololive-persistent-player.mini");
  await expect(reopenedMiniPlayer).toBeVisible();
  await reopenedMiniPlayer.getByRole("button", { name: "Close mini player" }).click();
  await expect(page.locator(".hololive-persistent-player.mini")).toHaveCount(0);
  await tokinoTile.click();
  const clearedOriginals = page.locator(".hololive-profile-shelf .hololive-profile-accordion").filter({ hasText: "Original Songs" });
  await clearedOriginals.locator("summary").click();
  await expect(clearedOriginals.locator(".hololive-song-row.playing")).toHaveCount(0);
  await expect(clearedOriginals.locator('.hololive-song-row[data-song-id="tokino-sora-mock-original-2"]')).not.toHaveClass(/playing/);
  const playCountAfterClose = await page.evaluate(
    () => (window as typeof window & { __holoshelfYoutubePlayCount?: number }).__holoshelfYoutubePlayCount ?? 0
  );
  await clearedOriginals.getByRole("button", { name: /^Play Tokino Sora Original Song 2 now$/ }).click();
  await expect
    .poll(() => page.evaluate(() => (window as typeof window & { __holoshelfYoutubePlayCount?: number }).__holoshelfYoutubePlayCount ?? 0))
    .toBeGreaterThan(playCountAfterClose);
  await expect
    .poll(() =>
      page.evaluate(() => (window as typeof window & { __holoshelfYoutubeLastVideoId?: string | null }).__holoshelfYoutubeLastVideoId)
    )
    .toBe("tokino-sora-mock-original-2");
  await page.locator(".hololive-persistent-player.mini").getByRole("button", { name: "Close mini player" }).click();
  await expect(page.locator(".hololive-persistent-player.mini")).toHaveCount(0);
  await page.getByRole("button", { name: "Close profile" }).click();
  await page.reload();
  await expect(page.locator(".hololive-persistent-player.mini")).toHaveCount(0);
});

test("does not open an idol profile while dragging", async ({ page }) => {
  const tokinoTile = page.locator('.hololive-pool .hololive-idol-tile[data-idol-id="tokino-sora"]').first();
  const sourceBox = await tokinoTile.boundingBox();

  expect(sourceBox).not.toBeNull();
  await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
  await expect(tokinoTile).toHaveCSS("cursor", "pointer");
  await page.mouse.down();

  try {
    await expect(page.locator("body")).not.toHaveClass(/hololive-idol-dragging/);
    await page.mouse.move(sourceBox!.x + 120, sourceBox!.y + 8, { steps: 8 });
    await expect(page.locator("body")).toHaveClass(/hololive-idol-dragging/);
    await expect(page.locator("body")).toHaveCSS("cursor", "grabbing");
  } finally {
    await page.mouse.up();
  }

  await expect(page.locator(".hololive-profile-shelf")).toHaveCount(0);
});

test("uses Hololive view tabs without a sidebar", async ({ page }) => {
  await expect(page.locator(".sidebar")).toHaveCount(0);
  await expect(page.locator(".nav-item")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Tier List" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Player" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Bracket" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Custom Import" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Settings" })).toBeVisible();
  await expect(page.locator(".hololive-view-switch a")).toHaveText([
    "Tier List",
    "Player",
    "Bracket",
    "Custom Import",
    "Settings"
  ]);

  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/module\/hololive\/settings$/);
  await expect(page.getByRole("link", { name: "Settings" })).toHaveClass(/active/);
  await expect(page.locator(".hololive-settings-page.hololive-settings-layout")).toHaveCount(1);
  await expect(page.locator(".hololive-settings-page > .hololive-settings-layout")).toHaveCount(0);
  await expect(page.locator(".hololive-settings-panel")).toHaveCount(5);
  await page.getByRole("button", { name: /API Keys/ }).click();
  await expect(page.getByRole("button", { name: /^Save$/ })).toBeVisible();
  await page.getByRole("button", { name: /Data Safety/ }).click();
  await expect(page.getByRole("button", { name: "Open data folder" })).toBeVisible();
  await page.getByRole("button", { name: "Export backup" }).click();
  const backupToast = page.locator(".hololive-action-toast");
  await expect(backupToast).toContainText("Backup exported");
  await expect(backupToast).toContainText("Holoshelf Backup mock.holoshelf-backup");
  await expect(backupToast).toHaveCSS("position", "fixed");
  await expect(backupToast).toHaveCSS("top", "42px");
  await expect(backupToast.locator(".hololive-toast-progress")).toBeVisible();
  await backupToast.click();
  await expect(backupToast).toHaveCount(0);

  await page.getByRole("button", { name: "Import backup" }).click();
  const importConfirmToast = page.locator(".hololive-action-toast");
  await expect(importConfirmToast).toContainText("Import backup?");
  await importConfirmToast.getByRole("button", { name: "Import" }).click();
  const importToast = page.locator(".hololive-action-toast");
  await expect(importToast).toContainText("Backup imported");
  await expect(importToast).toContainText("Restarting Holoshelf.");
  await importToast.click();
  await expect(importToast).toHaveCount(0);

  await page.getByRole("button", { name: "Reset local data" }).click();
  const resetWarningToast = page.locator(".hololive-action-toast");
  await expect(resetWarningToast).toContainText("Reset local data?");
  await expect(resetWarningToast).toContainText("custom talents");
  await resetWarningToast.getByRole("button", { name: "Continue" }).click();
  const resetExportToast = page.locator(".hololive-action-toast");
  await expect(resetExportToast).toContainText("Export a backup first?");
  await expect(resetExportToast.getByRole("button", { name: "Export backup" })).toBeVisible();
  await resetExportToast.getByRole("button", { name: "Skip" }).click();
  const resetFinalToast = page.locator(".hololive-action-toast");
  await expect(resetFinalToast).toContainText("Are you sure?");
  await expect(resetFinalToast).toContainText("reset to bundled defaults");
  await expect(resetFinalToast.getByRole("button", { name: "Erase data" })).toBeVisible();
  await resetFinalToast.click();
  await expect(resetFinalToast).toHaveCount(0);
});

test("keeps the Hololive tabs sticky while the page scrolls", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 640 });
  await page.reload();
  await page.locator(".hololive-tier-row").first().waitFor();

  const result = await page.evaluate(() => {
    const tierPage = document.querySelector(".hololive-tier-layout") as HTMLElement;
    const root = document.querySelector("#root") as HTMLElement;
    const switcher = document.querySelector(".hololive-view-switch") as HTMLElement;
    const beforeTop = switcher.getBoundingClientRect().top;
    tierPage.scrollTop = 420;
    const afterTop = switcher.getBoundingClientRect().top;

    return {
      rootWidth: root.getBoundingClientRect().width,
      afterTop,
      beforeTop,
      scrollTop: tierPage.scrollTop,
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
      pageOverflowY: getComputedStyle(tierPage).overflowY,
      globalWorkspaceCount: document.querySelectorAll(".workspace").length,
      globalFrameCount: document.querySelectorAll(".app-frame").length,
      legacyPageCount: document.querySelectorAll(".page").length
    };
  });

  expect(result.scrollTop).toBeGreaterThan(0);
  expect(result.afterTop).toBeGreaterThanOrEqual(0);
  expect(result.afterTop).toBeLessThanOrEqual(result.beforeTop);
  expect(Math.abs(result.rootWidth - result.viewportWidth)).toBeLessThan(2);
  expect(result.pageOverflowY).toBe("auto");
  expect(result.globalWorkspaceCount).toBe(0);
  expect(result.globalFrameCount).toBe(0);
  expect(result.legacyPageCount).toBe(0);
});

test("shows delete row action only from the delete notch", async ({ page }) => {
  const firstRow = page.locator(".hololive-tier-row").first();
  const deleteButton = firstRow.locator(".hololive-tier-delete-button");
  const addButtons = firstRow.locator(".hololive-tier-add-button");

  await expect(deleteButton).toHaveCSS("opacity", "0");
  await expect(addButtons.first()).toHaveCSS("opacity", "0");
  await firstRow.locator(".hololive-tier-label").hover();
  await expect(deleteButton).toHaveCSS("opacity", "0");
  await expect(addButtons.first()).toHaveCSS("opacity", "0");
  await firstRow.locator(".hololive-tier-delete-notch").hover();
  await expect(deleteButton).toHaveCSS("opacity", "1");
  await expect(addButtons.first()).toHaveCSS("opacity", "1");
});

test("adds boards from the portfolio tab strip", async ({ page }) => {
  const tabs = page.locator(".hololive-board-tab");

  await expect(tabs).toHaveCount(1);
  await page.getByTitle("Add board").click();

  await expect(tabs).toHaveCount(2);
  await expect(page.locator(".hololive-board-tab.active")).toContainText("tier list 2");
  await page.mouse.move(12, 12);
  await expect(page.locator(".hololive-board-tab.active .hololive-board-tab-delete")).toHaveCSS("opacity", "0");
  await page.locator(".hololive-board-tab.active").hover();
  await expect(page.locator(".hololive-board-tab.active .hololive-board-tab-delete")).toHaveCSS("opacity", "1");
  const activeNameBox = await page.locator(".hololive-board-tab.active .hololive-board-tab-name").boundingBox();
  const activeDeleteBox = await page.locator(".hololive-board-tab.active .hololive-board-tab-delete").boundingBox();
  const addBoardBox = await page.locator(".hololive-board-add-button").boundingBox();
  expect((activeDeleteBox?.x ?? 0) - ((activeNameBox?.x ?? 0) + (activeNameBox?.width ?? 0))).toBeGreaterThanOrEqual(-1);
  expect(addBoardBox?.width).toBeLessThanOrEqual(26);
  await expect(page.locator(".hololive-board-add-button")).toHaveCSS("border-top-left-radius", "0px");
  await expect(page.locator(".hololive-size-control")).toHaveCount(0);
});

test("inserts new boards to the right of the current tab", async ({ page }) => {
  const tabs = page.locator(".hololive-board-tab");

  await page.getByTitle("Add board").click();
  await expect(tabs).toHaveCount(2);
  await page.locator(".hololive-board-tab").filter({ hasText: "tier list 1" }).locator(".hololive-board-tab-name").click();
  await page.getByTitle("Add board").click();

  await expect(tabs).toHaveCount(3);
  await expect(tabs.nth(0)).toContainText("tier list 1");
  await expect(tabs.nth(1)).toContainText("tier list 3");
  await expect(tabs.nth(2)).toContainText("tier list 2");
});

test("drags board tabs to reorder them", async ({ page }) => {
  const tabs = page.locator(".hololive-board-tab");

  await page.getByTitle("Add board").click();
  await page.getByTitle("Add board").click();
  await expect(tabs).toHaveCount(3);

  const sourceBox = await tabs.nth(2).boundingBox();
  const targetBox = await tabs.nth(0).boundingBox();
  expect(sourceBox).not.toBeNull();
  expect(targetBox).not.toBeNull();

  await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
  await page.mouse.down();
  await page.mouse.move(targetBox!.x + 12, targetBox!.y + 16, { steps: 12 });
  await expect(page.locator("body")).not.toHaveClass(/hololive-dnd-active/);
  await page.mouse.up();

  await expect(tabs.nth(0)).toContainText("tier list 3");
  await expect(tabs.nth(1)).toContainText("tier list 1");
  await expect(tabs.nth(2)).toContainText("tier list 2");
});

test("renames board tabs with a double click", async ({ page }) => {
  const activeTab = page.locator(".hololive-board-tab.active");
  const beforeBox = await activeTab.boundingBox();

  await activeTab.locator(".hololive-board-tab-name").dblclick();
  await expect(activeTab.locator(".hololive-board-rename-input")).toBeVisible();
  const renameBox = await activeTab.boundingBox();
  expect(Math.abs((renameBox?.width ?? 0) - (beforeBox?.width ?? 0))).toBeLessThanOrEqual(1);

  await activeTab.locator(".hololive-board-rename-input").fill("cancelled");
  await page.locator(".hololive-tier-board").click({ position: { x: 240, y: 16 } });
  await expect(activeTab.locator(".hololive-board-tab-name")).toHaveText("tier list 1");

  await activeTab.locator(".hololive-board-tab-name").dblclick();
  await expect(activeTab.locator(".hololive-board-rename-input")).toBeFocused();
  await activeTab.locator(".hololive-board-rename-input").fill("");
  await activeTab.locator(".hololive-board-rename-input").type("favorites");
  await activeTab.locator(".hololive-board-rename-input").press("Enter");

  await expect(activeTab.locator(".hololive-board-tab-name")).toHaveText("favorites");
});

test("adds tier rows from the row options notch", async ({ page }) => {
  const firstRow = page.locator(".hololive-tier-row").first();

  await firstRow.locator(".hololive-tier-delete-notch").hover();
  await firstRow.getByRole("button", { name: "Add row below S" }).click();

  await expect(page.locator(".hololive-tier-row")).toHaveCount(7);
  await expect(page.locator('.hololive-tier-label input[type="text"]').nth(1)).toHaveValue("Tier 7");
});

test("@smoke drags idols into a tier and clears the board", async ({ page }) => {
  const firstTier = page.locator(".hololive-tier-row").first();
  const firstTierDropzone = firstTier.locator(".hololive-tier-dropzone");
  const poolTiles = page.locator(".hololive-pool .hololive-idol-tile");
  const rowBefore = await firstTier.boundingBox();

  await dragCenterTo(page, poolTiles.first(), firstTierDropzone, { x: 36, y: 36 });

  const rowAfter = await firstTier.boundingBox();
  const placedTileBox = await firstTier.locator(".hololive-idol-tile").first().boundingBox();
  expect(Math.abs((rowAfter?.height ?? 0) - (rowBefore?.height ?? 0))).toBeLessThanOrEqual(1);
  expect(Math.abs((rowAfter?.height ?? 0) - ((placedTileBox?.height ?? 0) + 12))).toBeLessThanOrEqual(1);
  await expect(firstTier.locator(".hololive-idol-tile")).toHaveCount(1);
  await expect(firstTier.locator(".hololive-idol-tile").first()).toHaveAttribute("data-idol-id", "tokino-sora");
  await expect(page.locator(".hololive-pool .hololive-idol-tile")).toHaveCount(HOLOLIVE_IDOLS.length - 1);
  await expect(page.locator(".hololive-idol-tile:disabled")).toHaveCount(0);
  await expect(page.locator(".drop-over")).toHaveCount(0);

  const clearButton = page.getByRole("button", { name: /Clear/ });
  await expect(clearButton).toBeEnabled();
  await clearButton.click();

  await expect(firstTier.locator(".hololive-idol-tile")).toHaveCount(0);
  await expect(page.locator(".hololive-pool .hololive-idol-tile")).toHaveCount(HOLOLIVE_IDOLS.length);
  await expect(page.locator(".hololive-pool .hololive-idol-tile").first()).toHaveAttribute("data-idol-id", "tokino-sora");
});

test("slides neighboring idols aside while dragging", async ({ page }) => {
  await page.getByRole("button", { name: /Clear/ }).click();

  const poolTiles = page.locator(".hololive-pool .hololive-idol-tile");
  await expect(poolTiles).toHaveCount(HOLOLIVE_IDOLS.length);

  const sourceBox = await poolTiles.first().boundingBox();
  const targetBox = await poolTiles.nth(5).boundingBox();

  expect(sourceBox).not.toBeNull();
  expect(targetBox).not.toBeNull();

  await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
  await page.mouse.down();

  try {
    await page.mouse.move(targetBox!.x + targetBox!.width / 2, targetBox!.y + targetBox!.height / 2, { steps: 12 });

    await expect
      .poll(
        async () =>
          poolTiles.nth(1).evaluate((element) => {
            const style = getComputedStyle(element);
            return {
              duration: style.transitionDuration,
              property: style.transitionProperty,
              timing: style.transitionTimingFunction,
              transform: style.transform
            };
          }),
        { timeout: 1000 }
      )
      .toMatchObject({
        duration: /^(?!0s)/,
        property: /transform/,
        timing: /cubic-bezier/,
        transform: /^(?!none$)/
      });
  } finally {
    await page.mouse.up();
  }
});

test("shows a translucent placement preview while dragging an idol", async ({ page }) => {
  await page.getByRole("button", { name: /Clear/ }).click();

  const poolTiles = page.locator(".hololive-pool .hololive-idol-tile");
  await expect(poolTiles).toHaveCount(HOLOLIVE_IDOLS.length);

  const sourceBox = await poolTiles.first().boundingBox();
  const targetBox = await poolTiles.nth(5).boundingBox();

  expect(sourceBox).not.toBeNull();
  expect(targetBox).not.toBeNull();

  await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
  await page.mouse.down();

  try {
    await page.mouse.move(targetBox!.x + 4, targetBox!.y + targetBox!.height / 2, { steps: 12 });

    await expect(page.locator(".hololive-idol-tile.dragging")).toHaveCount(1);
    await expect(page.locator(".hololive-idol-tile.dragging")).toHaveAttribute("data-idol-id", "tokino-sora");

    const opacity = await page.locator(".hololive-idol-tile.dragging").evaluate((element) =>
      Number.parseFloat(getComputedStyle(element).opacity)
    );
    const dragVisuals = await page.evaluate(() => {
      const preview = document.querySelector(".hololive-idol-tile.dragging");
      const overlay = document.querySelector(".hololive-idol-tile.overlay");
      const pool = document.querySelector(".hololive-pool");
      const previewStyle = preview ? getComputedStyle(preview) : null;
      const overlayStyle = overlay ? getComputedStyle(overlay) : null;
      const poolStyle = pool ? getComputedStyle(pool) : null;

      return {
        bodyCursor: getComputedStyle(document.body).cursor,
        poolCursor: poolStyle?.cursor ?? null,
        previewShadow: previewStyle?.boxShadow ?? null,
        overlayShadow: overlayStyle?.boxShadow ?? null
      };
    });

    expect(opacity).toBeGreaterThan(0.2);
    expect(opacity).toBeLessThan(0.75);
    expect(dragVisuals.bodyCursor).toBe("grabbing");
    expect(dragVisuals.poolCursor).toBe("grabbing");
    expect(dragVisuals.previewShadow).toContain("inset");
    expect(dragVisuals.previewShadow).not.toContain("14px");
    expect(dragVisuals.overlayShadow).toContain("18px");
    expect(dragVisuals.overlayShadow).not.toContain("30px");
  } finally {
    await page.mouse.up();
  }
});

test("drags within the unranked shelf without blanking the shelf", async ({ page }) => {
  await page.getByRole("button", { name: /Clear/ }).click();

  const poolTiles = page.locator(".hololive-pool .hololive-idol-tile");
  await expect(poolTiles).toHaveCount(HOLOLIVE_IDOLS.length);

  await expect(poolTiles.first()).toHaveAttribute("data-idol-id", "tokino-sora");
  await dragCenterTo(page, poolTiles.first(), poolTiles.nth(4), { x: 4, y: 28 });

  await expect(page.locator(".hololive-pool .hololive-idol-tile")).toHaveCount(HOLOLIVE_IDOLS.length);
  await expect(page.locator(".hololive-tier-row .hololive-idol-tile")).toHaveCount(0);
  await expect(page.locator(".hololive-pool .hololive-idol-tile").first()).toHaveAttribute("data-idol-id", "roboco-san");
  await expect(page.locator(".hololive-pool .hololive-idol-tile").nth(3)).toHaveAttribute("data-idol-id", "tokino-sora");
  await expect(page.locator(".hololive-pool")).toContainText("Unranked");
});

test("places idols before and after target icons without snap-back", async ({ page }) => {
  await page.getByRole("button", { name: /Clear/ }).click();

  const poolTiles = page.locator(".hololive-pool .hololive-idol-tile");
  await expect(poolTiles).toHaveCount(HOLOLIVE_IDOLS.length);

  await dragCenterTo(page, poolTiles.first(), poolTiles.nth(4), { x: 4, y: 32 });
  await expect(poolTiles.nth(3)).toHaveAttribute("data-idol-id", "tokino-sora");

  await page.getByRole("button", { name: /Clear/ }).click();
  await expect(poolTiles.first()).toHaveAttribute("data-idol-id", "tokino-sora");

  await dragCenterTo(page, poolTiles.first(), poolTiles.nth(4), { x: 60, y: 32 });
  await expect(poolTiles.nth(4)).toHaveAttribute("data-idol-id", "tokino-sora");
});

test("drags idols back from a tier into a precise pool position", async ({ page }) => {
  await page.getByRole("button", { name: /Clear/ }).click();

  const firstTier = page.locator(".hololive-tier-row").first();
  const firstTierDropzone = firstTier.locator(".hololive-tier-dropzone");
  const poolDropzone = page.locator(".hololive-pool .hololive-tier-dropzone");
  const poolTiles = page.locator(".hololive-pool .hololive-idol-tile");

  await dragCenterTo(page, poolTiles.first(), firstTierDropzone, { x: 36, y: 36 });
  await expect(firstTier.locator(".hololive-idol-tile")).toHaveCount(1);
  await expect(firstTier.locator(".hololive-idol-tile").first()).toHaveAttribute("data-idol-id", "tokino-sora");

  await dragCenterTo(page, firstTier.locator(".hololive-idol-tile").first(), poolDropzone, { x: 4, y: 36 });
  await expect(firstTier.locator(".hololive-idol-tile")).toHaveCount(0);
  await expect(poolTiles).toHaveCount(HOLOLIVE_IDOLS.length);
  await expect(poolTiles.first()).toHaveAttribute("data-idol-id", "tokino-sora");
});

test("survives repeated icon repositioning without renderer errors or blanking", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await page.getByRole("button", { name: /Clear/ }).click();
  const poolTiles = page.locator(".hololive-pool .hololive-idol-tile");
  await expect(poolTiles).toHaveCount(HOLOLIVE_IDOLS.length);

  const sourceBox = await poolTiles.first().boundingBox();
  expect(sourceBox).not.toBeNull();

  await page.mouse.move(sourceBox!.x + sourceBox!.width / 2, sourceBox!.y + sourceBox!.height / 2);
  await page.mouse.down();

  for (const index of [8, 2, 12, 4, 16, 6, 20, 10]) {
    const targetBox = await poolTiles.nth(index).boundingBox();
    expect(targetBox).not.toBeNull();
    await page.mouse.move(targetBox!.x + targetBox!.width / 2, targetBox!.y + targetBox!.height / 2, { steps: 10 });
  }

  await page.mouse.up();

  await expect(page.locator(".hololive-page.hololive-tier-layout")).toBeVisible();
  await expect(page.locator(".hololive-page > .hololive-tier-layout")).toHaveCount(0);
  await expect(page.locator(".hololive-pool .hololive-idol-tile")).toHaveCount(HOLOLIVE_IDOLS.length);
  expect(pageErrors).toEqual([]);
});

test("drags tier rows by the grip handle", async ({ page }) => {
  const firstGrip = page.locator(".hololive-tier-grip").first();
  const secondRow = page.locator(".hololive-tier-row").nth(1);

  await expect(page.locator('.hololive-tier-label input[type="text"]').first()).toHaveValue("S");
  await dragCenterTo(page, firstGrip, secondRow, { x: 40, y: 36 });

  await expect(page.locator('.hololive-tier-label input[type="text"]').first()).toHaveValue("A");
  await expect(page.locator('.hololive-tier-label input[type="text"]').nth(1)).toHaveValue("S");
});
