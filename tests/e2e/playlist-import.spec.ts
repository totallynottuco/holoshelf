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
  await dialog.getByLabel("YouTube links").fill("https://www.youtube.com/playlist?list=playlist123");
  await shot("scan");
  await dialog.getByRole("button",{name:"Scan"}).click();
  await expect(dialog.getByText("56 selected")).toBeVisible();
  await expect(dialog.getByLabel("Select Private video")).toBeDisabled();
  await dialog.getByRole("button",{name:"Next import page"}).click();
  await expect(dialog.getByText("ビビデバ / THE FIRST TAKE 54")).toBeVisible();
  await dialog.getByRole("button",{name:"Previous import page"}).click();
  await dialog.getByRole("button",{name:"Review",exact:true}).click();
  await expect(dialog.getByRole("link",{name:"La Roja Live Version"})).toHaveAttribute("href",/v=_9r0xFCiU2Y/);
  await shot("review");
  await dialog.getByRole("button",{name:"Use existing"}).click();
  await expect(dialog.getByText("56 selected")).toBeVisible();
  await dialog.getByLabel("Add as custom").check();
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
