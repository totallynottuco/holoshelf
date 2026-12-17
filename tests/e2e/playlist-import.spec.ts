import { expect, test } from "@playwright/test";

test.beforeEach(async ({page})=>{
  await page.route(/https:\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/.*/,r=>r.fulfill({body:""}));
  await page.route("https://i.ytimg.com/**",r=>r.fulfill({body:"",status:404}));
  await page.goto("/#/module/hololive");
  await page.getByRole("link",{name:"Player",exact:true}).click();
  await page.getByRole("button",{name:"Playlists",exact:true}).click();
  await page.evaluate(async()=>{
    const module = "/src/renderer/apiMock.ts", {api}=await import(module), invoke=api.invoke.bind(api);
    const song = {id:"ohMBQsgkKMk", title:"La Roja",channel:"Hakos Baelz Ch. hololive",channelId:"UC",duration:182};
    const entry = {...song,owner:"hakos-baelz",topic:"Original_Song",reason:"Matched",status:"matched",
      candidates:[{...song,marker:"favorite"}]};
    const entries = [entry,{...entry,id:"_9r0xFCiU2Y",title:"La Roja Live Version",channel:"Hakos Baelz - Topic",
      duration:265,status:"review",reason:"Review"},
      {...entry,id:"newSong0001",title:"A new song",owner:"",status:"new",reason:"New",candidates:[]},
      {...entry,id:"private0001",title:"Private video",status:"skipped",reason:"Unavailable",candidates:[]},
      ...Array.from({length:55},(_,i)=>({...entry,id:"v"+String(i).padStart(10,"0"),title:"ビビデバ / THE FIRST TAKE "+i,
        candidates:[{...song,id:"v"+String(i).padStart(10,"0"),marker:null}]}))];
    api.invoke=async (key:string, payload:any)=>{
      if(key==="hololive:playlist-import:scan") {
        if(payload.input==="wait") return new Promise(()=>{});
        if(payload.input==="bad") throw new Error("Playlist unavailable");
        if(payload.input==="long") {
          const matched=Array.from({length:222},(_,i)=>{
            const id="p"+String(i).padStart(10,"0");
            return {...entry,id,title:"Music "+i,candidates:[{...song,id,marker:i%2?"favorite":null}]};
          });
          const reviews=Array.from({length:3},(_,i)=>({...entries[1],id:"review0000"+i,
            candidates:Array.from({length:5},(_,n)=>({...song,id:"option0000"+n,title:"Alternate recording "+n}))}));
          const additions=["[Hololive] DADDY ! DADDY ! DO ! - Masayuki Suzuki (Matsuri, Elizabeth, and friends)",
            "A new song","Long".repeat(80),"Last song"].map((title,i)=>({...entries[2],id:"newSong000"+i,title,
            duration:252,channel:"Hehee / へへ | Hololive Mashups",owner:i===1?"hakos-baelz":""}));
          return {title:"Music & Covers "+"ライブ".repeat(30),entries:[...matched,...reviews,...additions]};
        }
        return {title:"MUSIC VIDEO",entries};
      }
      if(key==="hololive:playlist-import:progress") return {label:"Reading playlist",done:3,total:100};
      if(key==="hololive:playlist-import:cancel") {document.body.dataset.cancelled="true";return;}
      if(key==="hololive:playlist-import:save"){
        document.body.dataset.import=JSON.stringify(payload);
        return {added:58,favorites:57,custom:2,skipped:1,playlists:[],undoToken:"test",failed:[]};
      }
      if(key==="hololive:undo:apply"){document.body.dataset.undone=payload.token;return {applied:true};}
      return invoke(key,payload);
    };
  });
});

for (const wide of [false,true]) test("YouTube import fits and works in "+(wide?"wide":"split")+" Player",async({page},info)=>{
  await page.setViewportSize(wide?{width:1920,height:1080}:{width:1120,height:730});
  if(wide) await page.getByRole("button",{name:"Expand browser"}).click();
  const dialog=page.getByRole("dialog",{name:"Import from YouTube"});
  const shot=async (stage:string)=>{if(process.env.IMPORT_SCREENSHOTS)await dialog.screenshot({path:info.outputPath(stage+".png")});};
  await page.getByRole("button",{name:"Import from YouTube",exact:true}).click();
  await expect(dialog.getByLabel("YouTube links")).toBeFocused();
  expect((await dialog.getByLabel("YouTube links").boundingBox())!.height).toBeGreaterThan(80);
  await dialog.getByLabel("YouTube links").fill("https://www.youtube.com/playlist?list=playlist123");
  await shot("scan");
  await dialog.getByRole("button",{name:"Scan"}).click();
  await expect(dialog.getByText("56 selected")).toBeVisible();
  await expect(dialog.getByLabel("Select Private video")).toBeDisabled();
  await dialog.getByRole("button",{name:"Next import page"}).click();
  await expect(dialog.getByText("ビビデバ / THE FIRST TAKE 54")).toBeVisible();
  await dialog.getByRole("button",{name:"Previous import page"}).click();
  await dialog.getByRole("button",{name:"Review",exact:true}).click();
  const alignment=await dialog.evaluate(el=>{
    const left=(selector:string)=>Array.from(el.querySelectorAll(selector),node=>node.getBoundingClientRect().left);
    return [left(".pi-tools input,.pi-row input"), left(".pi-source"), left("time"),
      left(".pi-entry .hs-cover")].map(column=>Math.max(...column)-Math.min(...column));
  });
  expect(alignment.every(d=>d<=1)).toBeTruthy();
  await expect(dialog.getByRole("link",{name:"La Roja Live Version"})).toHaveAttribute("href",/v=_9r0xFCiU2Y/);
  await shot("review");
  await dialog.getByRole("button",{name:"Use existing"}).click();
  await expect(dialog.getByText("56 selected")).toBeVisible();
  await dialog.getByRole("button",{name:"Add as custom"}).click();
  await expect(dialog.getByLabel("Talent")).toHaveValue("hakos-baelz");
  await shot("custom");
  await dialog.getByLabel("Select A new song").check();
  await expect(dialog.getByRole("button",{name:"Continue"})).toBeDisabled();
  await dialog.getByLabel("Talent").selectOption("hoshimachi-suisei");
  await dialog.getByLabel("Song type").selectOption("Music_Cover");
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight)).toBe(true);
  await dialog.getByRole("button",{name:"Continue"}).click();
  await dialog.getByRole("checkbox",{name:/Favorites/}).check();
  await shot("destinations");
  await dialog.getByRole("button",{name:"Import",exact:true}).click();
  await expect(dialog.getByText("58 added")).toBeVisible();
  await shot("complete");
  const payload=JSON.parse((await page.locator("body").getAttribute("data-import"))!);
  expect(payload).toMatchObject({newName:"MUSIC VIDEO",favorites:true});
  expect(payload.choices[1]).toMatchObject({target:"_9r0xFCiU2Y",custom:{owner:"hakos-baelz"}});
  expect(payload.choices[2].custom.topic).toBe("Music_Cover");
  await dialog.getByRole("button",{name:"Undo import"}).click();
  await expect(page.locator("body")).toHaveAttribute("data-undone","test");
  await dialog.getByRole("button",{name:"Done"}).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".hololive-player-page")).toHaveAttribute("data-layout",wide?"browse":"split");
});

test("retry and cancel a playlist scan without resetting the Player",async({page})=>{
  await page.getByRole("button",{name:"Expand browser"}).click();
  await page.getByRole("button",{name:"Import from YouTube",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"Import from YouTube"});
  await dialog.getByLabel("YouTube links").fill("bad");
  await dialog.getByRole("button",{name:"Scan"}).click();
  await expect(dialog.getByRole("alert")).toHaveText("Playlist unavailable");
  await dialog.getByLabel("YouTube links").fill("wait");
  await dialog.getByRole("button",{name:"Scan"}).click();
  await expect(dialog.getByText("3 / 100")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("body")).toHaveAttribute("data-cancelled","true");
  await expect(page.locator(".hololive-player-page")).toHaveAttribute("data-layout","browse");
});

test("YouTube import keeps fields, selections and focus aligned across filters",async({page},info)=>{
  await page.setViewportSize({width:960,height:640});
  const dialog=page.locator(".pi-dialog");
  const shot=async (stage:string)=>{if(process.env.IMPORT_SCREENSHOTS)await dialog.screenshot({path:info.outputPath(stage+".png")});};
  const button=(name: string|RegExp)=>dialog.getByRole("button",{name,exact:true});
  const selectAll=dialog.getByRole("checkbox",{name:"Select all"});
  const talent=dialog.getByLabel("Talent",{exact:true});
  const fields=dialog.locator(".pi-fields");
  const list=dialog.locator(".pi-list");
  const checkBounds=async()=>{
    const geometry=await dialog.evaluate(el=>{
      const rect=(selector:string)=>el.querySelector(selector)!.getBoundingClientRect();
      const list=rect(".pi-list"), fields=rect(".pi-fields"), entry=rect(".pi-entry[data-open=true]");
      const controls=Array.from(el.querySelectorAll(".pi-fields input,.pi-fields select"),e=>e.getBoundingClientRect());
      return {
        visible:fields.bottom<=list.bottom && fields.top>=list.top,
        centered:Math.abs((fields.left-entry.left)-(entry.right-fields.right))<=1,
        uniform:controls.every(rect=>rect.y===controls[0].y && rect.height===controls[0].height),
        gutter:entry.left-el.getBoundingClientRect().left>=10 && fields.left-entry.left>=10,
        overflow:[el,...el.querySelectorAll(".pi-list,.pi-row,.pi-fields,.pi-tools,nav,footer")].some(e=>e.scrollWidth>e.clientWidth)
      };
    });
    expect(geometry).toEqual({visible:true,centered:true,uniform:true,gutter:true,overflow:false});
  };
  await page.getByRole("button",{name:"Import from YouTube",exact:true}).click();
  await dialog.getByLabel("YouTube links").fill("long");
  await page.keyboard.press("Enter");
  await expect(button("All 229")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(button("Skipped 0")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(button("New 4")).toBeFocused();
  const topEdge=(await dialog.boundingBox())!.y;
  await dialog.locator(".pi-row").first().click();
  await page.mouse.move(0,0);
  expect((await dialog.boundingBox())!.y).toBe(topEdge);
  await expect(fields).toBeVisible();
  await expect(dialog.getByText("Add as custom")).toHaveCount(0);
  await expect(selectAll).not.toBeChecked();
  await checkBounds();
  await shot("new");
  await selectAll.check();
  await expect(talent).toBeFocused();
  await expect(button("Continue")).toBeDisabled();
  await expect(button("3 incomplete")).toBeVisible();
  await talent.selectOption("hoshimachi-suisei");
  await button("2 incomplete").click();
  await expect(talent).toBeFocused();
  await talent.selectOption("hakos-baelz");
  await button("1 incomplete").click();
  await expect(talent).toBeFocused();
  await checkBounds();
  await talent.selectOption("hakos-baelz");
  await dialog.getByLabel("Song title").fill("");
  await expect(button("Continue")).toBeDisabled();
  await button("1 incomplete").click();
  await expect(dialog.getByLabel("Song title")).toBeFocused();
  await dialog.getByLabel("Song title").fill("My track");
  await expect(button("Continue")).toBeEnabled();
  await button("Skipped 0").click();
  await expect(dialog.getByText("No songs here")).toBeVisible();
  await expect(selectAll).toHaveCount(0);
  await button("Review 3").click();
  await dialog.locator(".pi-entry").last().getByRole("checkbox").check();
  await button("Add as custom").click();
  await checkBounds();
  await expect(button("Selected")).toHaveCount(0);
  await button("Use existing").last().click();
  await expect(button("Selected")).toBeVisible();
  await button("New 4").click();
  await expect(selectAll).toBeChecked();
  await dialog.locator(".pi-entry").last().locator(".pi-status").click();
  await expect(dialog.getByLabel("Song title")).toHaveValue("My track");
  await checkBounds();
  await selectAll.uncheck();
  await expect(dialog.getByText("223 selected")).toBeVisible();
  await button("All 229").click();
  await button("Clear").click();
  await expect(dialog.getByText("0 selected")).toBeVisible();
  await button("Matched only").click();
  await expect(dialog.getByText("222 selected")).toBeVisible();
  await button("Include new").click();
  await expect(dialog.getByText("226 selected · 4 custom")).toBeVisible();
  const checks=list.getByRole("checkbox");
  await checks.first().press("ArrowDown");
  await expect(checks.nth(1)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(checks.nth(1)).not.toBeChecked();
  await button("Next import page").click();
  await expect(button("Previous import page")).toBeEnabled();
  await list.evaluate(e=>{e.scrollTop=440;});
  const top=await list.evaluate(e=>e.scrollTop);
  await button("Continue").click();
  await button("Back").click();
  expect(await list.evaluate(e=>e.scrollTop)).toBe(top);
  await expect(dialog.getByText("2 / 5")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("button",{name:"Import from YouTube",exact:true})).toBeFocused();
  await expect(page.locator("body")).not.toHaveAttribute("data-import",/.+/);
});

test("YouTube import from an existing playlist fits a narrow browser and keeps the destination",async({page},info)=>{
  await page.setViewportSize({width:1120,height:730});
  await page.getByRole("separator",{name:"Player width"}).press("End");
  const name="Roadtrip "+"2026 ".repeat(12).trim();
  await page.getByTitle("Create playlist").click();
  await page.getByLabel("New playlist name").fill(name);
  await page.getByTitle("Create new playlist").click();
  const header=page.locator(".hololive-playlist-entry.expanded .hololive-playlist-row");
  const dialog=page.locator(".pi-dialog");
  const trigger=header.getByRole("button",{name:/Import from YouTube into Roadtrip/});
  await expect(trigger).toBeVisible();
  expect(await header.evaluate(el=>el.clientWidth>=el.scrollWidth)).toBe(true);
  if(process.env.IMPORT_SCREENSHOTS)await header.screenshot({path:info.outputPath("narrow.png")});
  await trigger.click();
  await dialog.getByLabel("YouTube links").fill("scan");
  await page.keyboard.press("Enter");
  await dialog.getByRole("button",{name:"Continue"}).click();
  await expect(dialog.getByRole("checkbox",{name:/New playlist/})).not.toBeChecked();
  const current=dialog.getByRole("checkbox",{name:/Roadtrip/});
  await expect(current).toBeChecked();
  await current.uncheck();
  await expect(dialog.getByRole("button",{name:"Import",exact:true})).toBeDisabled();
  await current.check();
  await dialog.getByRole("checkbox",{name:/Favorites/}).check();
  if(process.env.IMPORT_SCREENSHOTS)await dialog.screenshot({path:info.outputPath("existing.png")});
  await dialog.getByRole("button",{name:"Import",exact:true}).click();
  await expect(dialog.getByText("58 added")).toBeVisible();
  const payload=JSON.parse((await page.locator("body").getAttribute("data-import"))!);
  expect(payload).toMatchObject({newName:"",favorites:true,playlists:[expect.any(String)]});
});
