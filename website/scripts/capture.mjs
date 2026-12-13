// Capture the current Electron UI with generated, fictional data in an isolated profile.
// Run `npm run build` first. Never uses the normal Javdex userData directory.
import { _electron } from "playwright-core";
import { mkdir, copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const readme = process.argv.includes("--readme");
const social = process.argv.includes("--social");
if (readme && social) throw new Error("Choose either --readme or --social");
const profile = path.join(
  root, "output/playwright/website-product-profile",
  social ? "social" : readme ? "readme" : "",
);
const screenshots = social ? path.join(profile, "screenshots") : path.join(
  root,
  readme ? "docs/images" : "website/assets/screenshots",
);
const films = [
  [
    "city",
    "夜行城市",
    "她在雨夜重返熟悉的街区，沿着一封旧信，寻找城市里被遗忘的记忆。",
  ],
  [
    "sea",
    "潮汐之后",
    "离开多年后，她回到海边的旧居，在潮起潮落之间，重新理解家与远方。",
  ],
  [
    "forest",
    "山野来信",
    "一封来自山间小站的信，让一段停留在记忆里的旅程再次开始。",
  ],
  [
    "cinema",
    "旧影院",
    "最后一场放映前，年轻的放映员与一座老影院，静静告别一个时代。",
  ],
  [
    "blue",
    "蓝色时刻",
    "摄影师来到山间湖畔，在日夜交接的短暂时刻，找到重新出发的勇气。",
  ],
  [
    "rain",
    "雨幕信号",
    "一场大雨让两条陌生的旅途在旧车站交汇，未能寄出的信终于有了归处。",
  ],
];
const artwork = path.join(root, "website/assets/artwork");
const covers = path.join(profile, "media_assets/covers");
await mkdir(covers, { recursive: true });
await mkdir(screenshots, { recursive: true });
for (const [key] of films) {
  for (const type of readme ? ["Bg"] : ["Cover", "Bg"]) {
    const file = `${key}${type}.webp`;
    await copyFile(path.join(artwork, file), path.join(covers, file));
  }
}
if (readme) {
  // Match the desktop's 800:538 jackets, keeping the titles on the right.
  const { default: sharp } = await import("sharp");
  for (const [key] of films) {
    await sharp(path.join(artwork, `${key}Cover.webp`))
      .resize(1200, 807, { position: "right" })
      .webp({ lossless: true })
      .toFile(path.join(covers, `${key}Cover.webp`));
  }
  await sharp(path.join(artwork, "forestCover.webp"))
    .extract({ left: 1020, top: 58, width: 490, height: 490 })
    .toFile(path.join(covers, "lin.webp"));
}
await writeFile(
  path.join(profile, "settings.json"),
  JSON.stringify(readme
    ? { appearanceMode: "glass", glassTone: "day", coverDisplayMode: "landscape", coverSizePreset: "md" }
    : { theme: "light", coverDisplayMode: "portrait" }),
);
const env = { ...process.env, JAVDEX_TEST_USER_DATA: profile };
delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({
  args: [path.join(root, "website/scripts/capture-entry.cjs")],
  env,
});
try {
  const page = await app.firstWindow();
  await page.waitForLoadState("domcontentloaded");
  async function resize(width, height) {
    await app.evaluate(({ BrowserWindow }, [w, h]) =>
      BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  }
  if (readme) await resize(1280, 752);
  else await resize(1440, 850);
  await page.waitForFunction(() => !!window.api);
  const playlistId = await app.evaluate(
    ({ app }, { root, films, social, readme }) => {
      const require = globalThis.captureRequire;
      const db = new (require(root + "/node_modules/better-sqlite3"))(
        require("node:path").join(app.getPath("userData"), "data/library.db"),
      );
      if (!db.prepare("SELECT count(*) AS n FROM videos").get().n) {
        db.transaction(() => {
          db.prepare(
            "UPDATE media_libraries SET name='我的收藏',icon='film',color='blue' WHERE id=1",
          ).run();
          db.prepare(
            "INSERT INTO media_libraries(id,name,icon,color) VALUES(2,'待看影片','star','amber')",
          ).run();
          db.prepare(
            "INSERT INTO media_library_configs(library_id) VALUES(2)",
          ).run();
          db.prepare(
            "INSERT INTO actresses(id,main_name,profile_summary,scraped_status) VALUES(1,'林澄','虚构演示人物，出演城市与自然主题作品。',1)",
          ).run();
          db.prepare(
            "INSERT INTO actress_names(actress_id,name,type) VALUES(1,'林澄','main')",
          ).run();
          db.prepare(
            "INSERT INTO directors(id,main_name) VALUES(1,'许言')",
          ).run();
          db.prepare(
            "INSERT INTO organizations(id,main_name) VALUES(1,'拾光影像')",
          ).run();
          db.prepare(
            "INSERT INTO organization_roles(organization_id,role) VALUES(1,'maker'),(1,'publisher')",
          ).run();
          db.prepare(
            "INSERT INTO series(id,main_name) VALUES(1,'光与时间')",
          ).run();
          db.prepare(
            "INSERT INTO tags(id,name) VALUES(1,'剧情'),(2,'旅行'),(3,'收藏精选')",
          ).run();
          for (const [i, [key, title, summary]] of films.entries()) {
            const id = i + 1;
            db.prepare(
              "INSERT INTO videos(id,code,title,summary,cover_path,poster_path,rating,release_date,duration_seconds,scraped_status,maker_organization_id,publisher_organization_id,director_id,series_id) VALUES(?,?,?,?,?,?,?,?,?,1,1,1,1,1)",
            ).run(
              id,
              `DEMO-00${id}`,
              title,
              summary,
              `covers/${key}Cover.webp`,
              `covers/${key}Bg.webp`,
              4,
              `2025-0${6 - i}-01`,
              (96 + i * 4) * 60,
            );
            db.prepare(
              "INSERT INTO library_video_memberships(library_id,video_id,discovery_key) VALUES(1,?,?)",
            ).run(id, id * 13001);
            db.prepare(
              "INSERT INTO video_resources(library_id,video_id,kind,locator,resource_key,display_name,is_primary) VALUES(1,?,'web',?,?,?,1)",
            ).run(
              id,
              `https://example.com/demo/${id}`,
              `demo-${id}`,
              `${title} · 演示链接`,
            );
            db.prepare(
              "INSERT INTO video_actress(video_id,actress_id) VALUES(?,1)",
            ).run(id);
            db.prepare(
              "INSERT INTO video_tag(video_id,tag_id) VALUES(?,?)",
            ).run(id, (i % 3) + 1);
          }
        })();
      }
      // Built-in playlists already occupy IDs in a newly created library.
      const existing = db.prepare("SELECT id FROM playlists WHERE name=? AND system_kind IS NULL").get("光与时间");
      const playlistId = existing?.id ?? Number(db.prepare(
        "INSERT INTO playlists(name,description,cover_path) VALUES('光与时间','从一座城市到一片海岸，把想再次回看的作品放在一起。','covers/cityCover.webp')"
      ).run().lastInsertRowid);
      for (let id = 1; id <= 6; id++) db.prepare(
        "INSERT OR IGNORE INTO playlist_video(playlist_id,video_id,position) VALUES(?,?,?)"
      ).run(playlistId, id, id);
      if (social) db.transaction(() => {
        for (let id = 7; id <= 30; id++) {
          if (db.prepare("SELECT 1 FROM videos WHERE id=?").get(id)) continue;
          const original = (id - 1) % films.length + 1;
          db.prepare("INSERT INTO videos(id,code,title,summary,cover_path,poster_path,rating,release_date,duration_seconds,scraped_status,maker_organization_id,publisher_organization_id,director_id,series_id) SELECT ?,?,title,summary,cover_path,poster_path,rating,release_date,duration_seconds,scraped_status,maker_organization_id,publisher_organization_id,director_id,series_id FROM videos WHERE id=?")
            .run(id, `DEMO-${String(id).padStart(3, "0")}`, original);
          db.prepare("INSERT INTO library_video_memberships(library_id,video_id,discovery_key) VALUES(1,?,?)").run(id, id * 13001);
          db.prepare("INSERT INTO video_actress(video_id,actress_id) VALUES(?,1)").run(id);
          db.prepare("INSERT INTO video_tag(video_id,tag_id) VALUES(?,?)").run(id, (id - 1) % 3 + 1);
        }
        // Keep the six artwork themes interleaved under release-date sorting.
        for (let id = 1; id <= 30; id++) db.prepare("UPDATE videos SET release_date=? WHERE id=?")
          .run(`2025-06-${String(31 - id).padStart(2, "0")}`, id);
      })();
      if (readme) db.transaction(() => {
        db.prepare("UPDATE actresses SET avatar_path='covers/lin.webp' WHERE id=1").run();
        db.prepare("INSERT OR IGNORE INTO video_tag(video_id,tag_id) VALUES(3,1),(3,2)").run();
        const update = db.prepare(
          "UPDATE video_resources SET kind='direct', locator=?, display_name=?, quality=? WHERE library_id=1 AND video_id=?",
        );
        films.forEach(([key, title], i) => {
          update.run(`https://example.com/demo/${key}.mp4`, `${title}.mp4`, i % 2 ? "1080p" : "4K", i + 1);
        });
        db.prepare("UPDATE video_resources SET version_label='影院版' WHERE library_id=1 AND video_id=3").run();
      })();
      db.close();
      return playlistId;
    },
    { root, films, social, readme },
  );
  await page.reload();
  async function route(route, name, theme) {
    await page.evaluate((value) => {
      location.hash = value;
    }, route);
    if (theme) await page.locator(`html[data-theme="${theme}"]`).waitFor();
    await page.waitForTimeout(700);
    await page.evaluate(async () => {
      const images = [...document.images];
      images.forEach((i) => (i.loading = "eager"));
      await Promise.all(
        images
          .filter((i) => i.getAttribute("src"))
          .map((i) => i.decode().catch(() => {})),
      );
      await document.fonts.ready;
    });
    await page.screenshot({
      path: path.join(screenshots, `${name}.png`),
      scale: readme ? "device" : "css",
    });
  }
  await route("/libraries/1", "library", readme ? "glass-day" : undefined);
  if (social) {
    console.log("Captured social-preview library with fictional demonstration data.");
  } else if (readme) {
    await page.evaluate(() =>
      window.api.settings.update({ glassTone: "night" }),
    );
    await page.reload();
    await resize(1280, 1024);
    await route("/libraries/1/video/3", "video-detail", "glass-night");
    console.log("Captured current README library and film detail views.");
  } else {
    await route("/libraries/1/video/1", "video-detail");
    await route(`/playlists/${playlistId}`, "playlist");
    await route("/settings/plugins/video", "sources");
    await route("/settings/storage/export", "nfo");
    await page.getByRole("button", { name: "新建媒体库", exact: true }).click();
    await page.getByRole("textbox", { name: "媒体库名称" }).fill("影片收藏");
    await page.getByRole("button", { name: "影片", exact: true }).click();
    await page
      .getByRole("button", { name: "强调色：蓝色", exact: true })
      .click();
    for (let i = 1; i <= 4; i++) {
      await page.getByRole("dialog").screenshot({
        path: path.join(screenshots, `create-${i}.png`),
        scale: "css",
      });
      if (i < 4)
        await page.getByRole("button", { name: "下一步", exact: true }).click();
    }
    await page.keyboard.press("Escape");
    console.log(
      "Captured 9 current application views. Run optimize-assets.py before building the website.",
    );
  }
} finally {
  await app.close();
}
