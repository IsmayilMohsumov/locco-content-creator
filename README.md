# locco content creator

A personal AI app for the Mac that helps you make short vertical videos (Reels). It started as [locco](https://github.com/bbzdadem/locco) (chat, image and video generation, a video editor, series and ads, all in one window; MIT licensed) and adds a **Reel studio** on top:

- **Reference Board**: import reference videos (or paste a public Instagram Reel link), capture the exact frames you like, group them into categories with notes about what you liked and why, and export one PDF for Claude. Works on your Mac with no API key.
- **Video Workspace**: after an export, a chat-style page with the prompt that teaches Claude your style and a composer that turns your video idea into a ready-to-paste prompt.
- **Skills, Montage and Silent preview** (inside a project's Reels): turn reference material into reusable editing rules, plan a Reel scene by scene against those rules, and render a silent 1080×1920 MP4 preview locally with Three.js.

Your chats, boards, videos and keys stay on your Mac. Claude and the other models you choose run in the cloud only when you use a feature that needs them.

- [Quick start](#quick-start)
- [Keys and settings](#keys-and-settings)
- [The Reel studio workflow](#the-reel-studio-workflow)
- [Reference Board](#reference-board)
- [Video Workspace](#video-workspace)
- [Skills, Montage and Silent preview](#skills-montage-and-silent-preview)
- [The original locco sections](#the-original-locco-sections)
- [Where your data lives](#where-your-data-lives)
- [Development](#development)
- [Contributing](#contributing)
- [License](#license)

## Quick start

### Requirements

- A Mac (developed and tested on Apple silicon)
- [Node.js](https://nodejs.org) 22 or later, with npm
- Optional, only for the features that need them:
  - a **Claude API key** from [platform.claude.com](https://platform.claude.com) for Skills, the Montage plan, the silent preview and the optional AI helpers
  - **Python 3.9+** for local speech transcription (the one that ships with the Xcode command line tools is enough)
  - **yt-dlp** for importing Instagram Reels (Locco can install it for you from inside the app)

ffmpeg and Three.js come bundled with `npm install`; there is nothing else to install to use the Reference Board.

### Run it from source

```bash
git clone https://github.com/IsmayilMohsumov/locco-content-creator.git
cd locco-content-creator
npm install
npm run dev
```

The app opens in a window.

**Using it from a terminal that sets `ELECTRON_RUN_AS_NODE`** (some editors' terminals do): start it with `env -u ELECTRON_RUN_AS_NODE npm run dev`, otherwise Electron runs as plain Node and no window appears.

**To try it right away:** click **Reference Board** in the sidebar, then **Upload videos** and choose a few MP4s. No key or account is needed for that part.

### Install it as an app

```bash
npm run install-app
```

This builds `locco.app`, copies it into `/Applications` and opens it. The build isn't code-signed, so the first time macOS may say it can't check the app. Right-click it in Applications, choose **Open**, then confirm.

### Check your setup

```bash
npm run typecheck
npm run check
```

`npm run check` ends with "All checks passed."

## Keys and settings

Keys are entered in **Settings** (bottom of the sidebar). They're encrypted with the macOS keychain (Electron `safeStorage`) and saved only on your Mac. **No key is stored in this repository, and none is needed to run the Reference Board.**

| Setting | Needed for | Notes |
|---|---|---|
| Claude API key | Skill drafting, the Montage plan, the silent preview's scene script, and the Reference Board's optional AI helpers (Refine goal, category AI mode, video prompt). Also sends chat calls to Claude straight to Anthropic. | Calls go directly to Anthropic and are billed to your Anthropic account. Saving it checks the key first. |
| ElevenLabs API key (optional) | Voice generation, sound effects and music in the original sections | Not used by the Reel studio. |
| kie.ai API key | The original sections: Create, Series, Ads, Edit's generated media, and non-Claude chat models | The field is no longer in the Settings dialog. For development, start the app with `KIE_API_KEY=your-key npm run dev`. The Reel studio does not use it. |

Settings also holds a few advanced options (a short "About you", the default chat model) under **Advanced**.

Never commit keys, `.env` files or anything from your app data folder; `.gitignore` already excludes `.env` files.

## The Reel studio workflow

1. **Collect references.** Open **Reference Board**. Create a board per topic (for example "Gym" and "Map"). Import videos, scrub to a moment, **Add frame**, tick frames and group them into categories with notes.
2. **Say what the board is for.** Write the **Board goal** (what kind of videos you want and what the references should teach). Optionally use **Refine with AI**.
3. **Export the board.** **Export board** saves one PDF and opens the board's **Video Workspace**.
4. **Teach Claude your style.** In the workspace press **Copy prompt for Claude**, open Claude on the web, attach the PDF and the source videos, paste the prompt, and save the skill it writes.
5. **Make your first video.** Back in the workspace, type the video idea (or narration), optionally the skill's name, and **Generate video prompt**. Copy the reply into the same Claude chat. Claude makes the video there; Locco only prepares the prompts.

Inside a project, Reels can instead be planned and previewed locally (see [Skills, Montage and Silent preview](#skills-montage-and-silent-preview)).

## Reference Board

Open it from the sidebar (below **Edit**). It keeps any number of saved boards.

- **Boards.** Pick a board from the list at the top, create one with **New board**, rename with the pencil. Each board has its own goal, videos, frames, categories, notes and latest PDF export. Everything is saved as you work, including before the first export. Anything saved before boards existed lives in a board called "My Reference Board".
- **Videos.** **Upload videos** copies MP4 or MOV files into Locco's storage, so they stay if you move the originals. A compact picker above the player switches between a board's videos, and a strip of one-second thumbnails seeks the player. **Show in Finder**, next to the picker, opens the folder and selects the actual file of the video you're on (an Instagram import in its board folder, or an older video in `uploads`); if the file has been moved or deleted it says so.
- **Capture frames.** Play or scrub to a moment and press **Add frame**. The frame on screen is saved at the video's own resolution, with its real timestamp (hundredths of a second when it falls between seconds). **Selected frames** on the right shows only the active video's frames.
- **Categories.** Tick frames, **Create category**, add a note about what you liked and why. A frame can be in several categories, and a category can hold frames from several videos of the same board. **Categories** is collapsible and remembers whether it was open. Optionally use **AI mode** in the category form: your rough note and the ticked frames (resized copies, up to 20) are sent to Claude, and you review the name and description before saving.
- **Board goal.** Printed at the start of the exported PDF. **Refine with AI** (optional) sends only the goal text and shows a suggestion for you to accept or ignore.
- **Import from Instagram.** Paste a public Reel link. Locco downloads it with yt-dlp on your Mac, converts it so QuickTime can open it (MP4, H.264 video, AAC audio; compatible streams are copied untouched), and adds it to the open board. The MP4 is saved in that board's own folder, `Reference Boards/<board name>/instagram-<shortcode>.mp4` inside Locco's data folder (see below), so each board's imports are easy to find in Finder. The folder is named after the board when it is first made and never changes, so renaming a board doesn't move or break anything; two boards can't share a folder (a clash gets the board's short id added). Importing the same Reel again into a board adds nothing new. The import goes to the board you started it on, even if you switch boards while it runs. If yt-dlp isn't installed, **Install yt-dlp** downloads the official standalone build from GitHub into Locco's `tools` folder after checking its published checksum (`brew install yt-dlp` also works). Private posts or posts Instagram only shows to logged-in users can't be imported; Locco then says so and shows the manual route (download the video yourself and use **Upload videos**). No Claude call is made by importing.
- **Export board.** Saves one PDF, built locally with Electron's PDF printing: the goal, then each category's name, note (as real text) and frames at full resolution, grouped by source video in time order, each labelled with the filename and timestamp. A board that would exceed 100 pages is refused with advice on what to remove.

Everything on the board works without any API key. Only the clearly labelled AI helpers use your Claude key, and only when you press their button.

## Video Workspace

A successful export opens the board's workspace, a full-width page:

- A message that the reference is ready, with **Open PDF** and **Copy prompt for Claude** (the prompt that teaches Claude your style, built from the goal in that export; expand it to read it).
- A composer at the bottom: **What video do you want to create with this skill?** plus an optional **Claude skill name** (for example `/map-explainer-reel`). The name is used exactly; if you leave it blank the prompt says "the skill we just saved in this chat".
- Your idea appears as your message and the generated video prompt as the reply, which you can edit and copy. Narration you write is kept word for word, and for historical, statistical or disputed topics the prompt asks Claude to verify facts with reliable sources and use neutral wording.
- **Back to board** returns to the editor; **Open video workspace** in the board's toolbar comes back without exporting again. The latest idea, skill name and prompt are saved with the board and are there after a restart.

Only submitting an idea calls Anthropic, and it sends just your idea, the skill name and that board's goal, category names and notes (no images, videos, PDF contents or other boards). Opening the workspace, opening the PDF and copying prompts make no API call.

### Visual preview (map)

Type an idea in the same box and press **Create visual preview** to get a short silent 9:16 map video on the same page, before you go to Claude Web. No video prompt is needed first.

- One Claude request per new plan (Claude Sonnet 5.5, your key). It carries only your idea and this board's goal, category names and notes. The reply is a structured plan of 2–3 scenes, 8–12 seconds in total, using broad map, highlight, pan/zoom, place labels and short captions. Locco checks the plan before drawing and refuses one that names a location it can't draw; it never substitutes another place.
- The map is drawn on this Mac with Three.js from bundled Natural Earth 1:10m country data (the `world-atlas` package) and encoded with ffmpeg. Highlights use real polygons, including Kaliningrad Oblast as its own region. Natural Earth draws de facto borders: Crimea is inside Russia's polygon, for example.
- Supported: 58 European and neighbouring countries (see the list under **What the map can draw** in the card), the region **Kaliningrad**, and 16 cities as labels and zoom targets. Anything else is reported as unsupported.
- **Edit preview** (next to the video) opens a compact editor with one section per scene: caption, highlight colour, zoom target, zoom level and duration. Targets must be supported locations, and each error is shown beside its control. **Apply and render** checks the edit with the same rules as a planned preview and draws it locally with no Claude request; the edited plan and its video are saved together only after the render succeeds. If rendering fails, the last playable preview stays and your edits stay in the editor for a retry. **Cancel** discards unapplied edits. A new AI plan is still its own explicit button.
- **Use this preview in Claude Web:** beside a playable preview, **Show preview in Finder** selects the exact MP4 in the player, and **Copy prompt with preview** copies a prompt built on this Mac (no Claude request) from your idea and the plan that actually produced that MP4: the exact skill name if you entered one (otherwise “the skill we saved in this chat”), the idea as the scope of the full Reel, and for each scene the camera framing, zoom target and timing, highlight colours, labels and captions. You attach the MP4 and paste the prompt in Claude Web. Each video records its own plan, so unapplied edits or a newer plan whose render failed never change the prompt; the card says which video the prompt describes.
- The plan and the latest successful video are saved with the board. **Render again** redraws the saved plan with no Claude request. If planning or rendering fails, the last video is kept. If you switch boards while it runs, the result is saved to the board it started on.

## Skills, Montage and Silent preview

These live inside a project's **Reels** (create a project, then **New Reel**).

### Skills

Each project has a **Skills** section for turning reference videos into reusable editing rules: import screenshots into the Inspiration Board, group them into named categories with notes, import the original MP4s, then **Create Skill Draft**. Claude gets the whole board, your notes, frames sampled from each video and a word-timed transcript of what is said, writes editing rules with a narration-to-edit example, and tells you what it could and couldn't use. Nothing is saved until you approve it. Drafting needs only a **Claude key**; importing, organizing, playing videos and writing rules by hand need no keys. Music and sound effects are not analyzed.

#### Local transcription (faster-whisper)

Speech in the reference videos is transcribed on your Mac with [faster-whisper](https://github.com/SYSTRAN/faster-whisper). Nothing is uploaded and no key is needed. Word times are estimates. Without it, a draft is still made from the board, notes and frames, and the draft says which videos have no transcript and why.

One-time setup, inside locco:

1. Open a skill and find **Local transcription**.
2. Pick a model and press **Set up local transcription**. It creates a Python environment, installs faster-whisper and downloads the model, which takes a few minutes and about 1.7 GB for the default. The Python that comes with the Xcode command line tools (3.9) is enough; if locco says Python wasn't found, run `brew install python` and press the button again.
3. **Large v3 Turbo** (about 1.6 GB) is the default and the better choice for Azerbaijani. **Small** (about 0.5 GB) is faster and less accurate.
4. Set the language spoken in the videos, or leave it on automatic detection. Press **Transcribe videos** to try it without drafting.

Transcripts are kept with the skill and reused until the language setting or the video changes. Setup only needs internet while it installs and downloads; transcribing works offline. To keep the environment and models somewhere else (an external drive, say), start locco with `LOCCO_WHISPER_DIR=/path/to/folder`.

### Montage plan (Reels)

Open a Reel and switch from **Chat** to **Montage**. Choose one of the project's approved skills, write or paste the exact narration and the visual brief, and press **Confirm brief**. **Create Montage Plan** then asks Claude (your Claude key) for a scene-by-scene plan that follows the skill's approved rules.

- The narration is never rewritten. Claude only says where each scene ends; Locco cuts the scenes out of your confirmed text, so every scene is word for word.
- Each scene shows what appears on screen, the exact words whose being spoken triggers the change, the assets needed, any reusable visual elements and an optional Three.js scene description. Everything except the narration is editable.
- Timing is provisional: it's estimated from the word count (at the pace of the skill's reference videos if they were transcribed) and labelled as such. A voiceover will set the real timing in a later step.
- **Reusable visual elements** are described once per project and can be attached to scenes of any Reel in it. Claude may suggest new ones, which you can add with one click.
- **Approve plan** locks it. It's saved with the Reel and is still there after a restart; **Reopen for editing** unlocks it. An approved plan can be rendered as a silent preview (next section). Voiceover and the final export are not part of this version.

The plan request contains only the confirmed brief, the chosen skill's approved rules and example, and that project's instructions and elements: no chat history, no other skill, no other project.

### Silent preview

Once a Reel's montage plan is approved, **Montage → 4 · Silent preview → Render silent preview** makes a 1080×1920 MP4 with no audio track. Claude writes a scene script from the plan once (the only Anthropic call; model and token usage are listed under the video) and it is saved, so rendering again reuses it. Three.js draws the frames in a hidden window and ffmpeg encodes them. Timing is the plan's provisional word timing. No ElevenLabs key or MP3 is needed. Voiceover and audio alignment are not part of this version.

## The original locco sections

These come from the original locco app and need a kie.ai key (see [Keys](#keys-and-settings)).


### Chat

- Pick a model under the message box. You can switch at any time and the new model sees the whole conversation.
- Attach images and PDFs by dropping them in or with the paperclip.
- Ask for media in plain words ("make a 9:16 video of this photo"). The assistant picks a model, shows the price and runs it. The result appears in the chat and in the Create gallery.
- Text you've typed but not sent is kept when you go to another section.
- Chats can be renamed, deleted or moved into a project from the sidebar.

### Agent mode

Turn on agent mode in a chat for requests that need several steps, such as "make three product shots, then animate the best one". The agent makes something, looks at the result, and decides what to do next. It stops when the job is done, after a fixed number of steps, or when it reaches the agent budget from Settings.

### Projects

A project groups chats. Each project has **Instructions** that every chat in it follows (the goal, tone, brand colours, audience) and **Files** that every chat can read. The project page also shows everything made in its chats.

### Create

- Choose **Image**, **Video** or **Audio**, then a model. Each model shows the options it supports, such as shape, length, quality and reference images, along with an estimated price.
- Everything you make goes into a gallery, newest first. Jobs keep running in the background with live progress.
- From any result you can reuse its prompt and settings, use it as a reference, animate an image, upscale it with Topaz, copy a video's motion onto a character, ask about it in chat, show it in Finder or move it to the Trash.

### Series

1. Start a series with an idea. locco writes a series bible and a cast.
2. Characters, places and products (elements) have reference pictures, so they look the same in every shot. Characters can have an ElevenLabs voice.
3. Each episode goes through five steps: **Script → Scenes → Voices → Video → Cut**.
   - **Script**: written by one model and reviewed by another, so no model grades its own work. Revise it until you're happy.
   - **Scenes**: the script becomes shots, each with a still picture.
   - **Voices**: the lines are spoken by each character's voice, and the shots are timed to them.
   - **Video**: each still is animated with the video model you choose.
   - **Cut**: everything is put together in order, ready to open in Edit.
4. Episodes can be duplicated to try another version.

### Ads

1. Write a product brief: what it is, who it's for, the clip length, and which characters and elements appear. The character and element pickers show one row, and **See more** opens the full list.
2. Choose how many ads to write. locco picks a different format for each.
3. Choose the **video model** up front. Scripts are written to what that model does well and avoid what it gets wrong. If you switch models later at the Video step, locco offers to re-plan the shots for the new one.
4. Each ad then goes through the same five steps as a series episode. Ads can be duplicated.

**Formats**

| Standard | Viral (with **Viral** turned on) |
|---|---|
| Pet moment | Concept vs product |
| Compilation | Store reaction |
| Prank / skit | Then vs now |
| Reaction / gift | Comic disaster |
| Before / after | Fake danger |
| Problem → fix | Mystery close-up |
| Satisfying / ASMR | Stranger reactions |
| This vs that | Kid reaction |
| 3 ways to use it | Revenge / prank |
| Unboxing | Countdown / challenge |
| How to use | |
| POV | |

Viral mode puts the hook first. The very first frame has to be absurd, alarming or strange on its own. Viral ads use short hook lines on screen, a spectacular but believable payoff, and end with a "Comment WORD" call to action.

### Edit

A timeline editor for putting videos together, whether they come from a Series or Ads cut or are your own clips.

- **Tracks** for the main video, overlays (picture in picture), text and audio.
- **Clip options** are in tabs:
  - **Frame**: fill the frame (crop, bars or blurred background), reframe, zoom, mirror. For overlays, also size, position, rotation, opacity and crop.
  - **Motion**: push in, pull out or pan across a clip, and the transition into it (cut, crossfade, dip to black, flash, zoom).
  - **Timing**: speed, speed ramps, playing backwards, holding the last frame.
  - **Sound**: clip sound on or off, volume, fades, left and right balance, and **Extract sound** to move it to its own track.
  - **Colour**: brightness, contrast, saturation and warmth, with **Apply to all clips** so AI clips match.
- **Text and captions**: outline, title or box styles, fonts, colours, position and how they come in. Automatic captions light up each word as it's spoken.
- **Audio**: music can lower itself while someone speaks.
- **Keys** (◆) make a setting change over the length of a clip.
- Deleting a clip leaves its extracted sound and any text in place.
- Edits can be duplicated from the **Your edits** list.
- **Export** to MP4 at up to 1080p, the whole video or just a marked part.

**Keyboard shortcuts**

| Keys | Action |
|---|---|
| Space | Play / pause |
| J K L | Play backwards, pause, play (press again for 2×, 4×) |
| ← → | One frame back or forward (⇧ for one second) |
| ↑ ↓ | Previous or next cut |
| Home / End | Go to the start or end |
| S or ⌘B | Split at the playhead |
| F | Freeze the frame at the playhead for a second |
| ⌫ | Delete the selected items |
| ⇧ or ⌘ click | Select more than one |
| ⌘A | Select everything |
| ⌘C ⌘X ⌘V | Copy, cut, paste at the playhead |
| ⌘D | Duplicate |
| ⌥← ⌥→ | Nudge the selected text, sound or overlay by a frame (⇧ for a second) |
| I O | Mark the part to export (⌥X clears it) |
| M | Add or remove a marker |
| + − or pinch | Zoom the timeline |
| ⇧Z | Fit the whole video |
| ⇧⌘F | Full-screen preview |
| ⌘Z ⇧⌘Z | Undo / redo |

## Models

locco covers about 70 models through kie.ai. The list and prices are kept in `src/shared/media-models.json` and `src/shared/prices.ts`, and are refreshed with `npm run sync-models`.

- **Chat**: Claude Sonnet 5.5, Claude Opus 5.5, Claude Haiku 5.5, GPT 6 Sol, Gemini 3.8 Flash
- **Image**: Nano Banana Pro and 2, GPT Image 2, Seedream 5, Flux 2, Ideogram V3, Imagen 4, Qwen Image 3, Wan 2.7 Image, Grok Imagine and more, plus Topaz upscale and background removal
- **Video**: Kling 3.0 and 4.0, Veo 3.1, Seedance 2.0 and 2.5, Hailuo 2.3, Wan 3.0, PixVerse V6, MiniMax H3, Vidu Q4, Grok Imagine and more, plus avatars, lip sync, motion control and Topaz video upscale
- **Audio**: Suno V6 (with extend and vocal split), ElevenLabs speech, and transcription. With your own ElevenLabs key you also get your own voices, sound effects, music and voice isolation.

Prices shown in the app are estimates. kie.ai reports the real cost after each job.

## Where your data lives

Everything is stored in the app's data folder on your Mac:

```
~/Library/Application Support/locco/
```

That folder holds the database (`locco.db`, SQLite) with your chats, projects, skills, series, edits and encrypted keys, along with a `media` folder of everything you've made, an `uploads` folder of files you've attached (including skill screenshots, videos and Reference Board uploads), a `Reference Boards` folder with one folder per board for its Instagram imports (`Reference Boards/Map/instagram-<shortcode>.mp4`), a `skills` folder with a readable `SKILL.md` for each saved skill, and a `whisper` folder with the local transcription environment and model once you've set it up. Delete the folder to start fresh.

Nothing is sent anywhere except the requests to the services you use: Anthropic (your Claude key), kie.ai and ElevenLabs if you use those sections, GitHub only if you press **Install yt-dlp**, and Instagram only when you import a Reel. Reference Board boards live in the same database, with their videos in `uploads`, thumbnails, captured frames and previews in `media`, and the tools Locco installs for you in `tools`.

## Development

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Runs the app with hot reload |
| `npm run typecheck` | Type-checks the whole project |
| `npm run check` | Runs the self-checks: every model has a price, and the timeline logic works |
| `npm run sync-models` | Refreshes the model list and prices from kie.ai |
| `npm run build` | Builds without packaging |
| `npm run dist` | Builds `dist/mac-arm64/locco.app` |
| `npm run install-app` | Builds, installs into `/Applications` and opens it |

### Stack

Electron, React 19, TypeScript, Tailwind CSS 4, electron-vite, and Node's built-in SQLite. ffmpeg comes bundled through `ffmpeg-static`.

### Layout

```
src/main/       Electron main process
  index.ts        App start, window, settings, and the IPC handlers
  kie.ts          kie.ai calls: tasks, polling, uploads, credits
  chat.ts         Chat replies, streaming, tool calls, agent mode
  assistant.ts    The tool that lets chat make images and videos
  claude.ts       Direct Anthropic calls when a Claude key is set
  eleven.ts       ElevenLabs voices, speech, sound effects, music
  tasks.ts        Generation jobs and the gallery
  media.ts        Downloading and storing media files
  series.ts       Series and ad writing, scenes, voice timing, the cut
  editor.ts       Edit projects, thumbnails, the ffmpeg export
  db.ts           The SQLite database
  skills.ts       Skills: board, categories, reference videos, drafting rules
  whisper.ts      Local faster-whisper transcription
  montage.ts      Reel montage plans and reusable visual elements
  preview.ts      Silent preview: scene script, Three.js render, ffmpeg encode
  refboard.ts     Reference Board: boards, videos, thumbnails, frames, categories
  refexport.ts    Reference Board PDF export
  refai.ts        Optional Claude helpers on the Reference Board
  instagram.ts    Instagram import with yt-dlp
  normalize.ts    Makes imported video QuickTime-compatible
src/preload/    The bridge the window uses to call the main process
src/renderer/   The React interface (one file per section: Chat, Create, Series, Episode, Studio for Edit, Settings, Skill, Montage, RefBoard, VideoWorkspace…)
                  preview.html + src/preview/  the hidden page that draws a silent preview with Three.js
src/shared/     Code both sides use: types, models, prices, ad formats, timeline logic
scripts/        Model sync and self-checks
design/         The app icon and logo sources
```

`PLAN.md` has the original design notes.

## Contributing

Pull requests are welcome.

1. Fork the repo and create a branch.
2. Make your change and run `npm run typecheck` and `npm run check`.
3. Open a pull request saying what it changes and why.

Never commit API keys, `.env` files or anything from your app data folder.

## License

[MIT](LICENSE)

