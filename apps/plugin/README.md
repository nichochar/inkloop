# inkloop plugin for the Supernote Manta

Two buttons on the tablet that talk to the inkloop hub over HTTPS, so documents and ink no longer wait for a Dropbox sync tap.

- **Fetch**: the inkloop button (a down arrow) in the NOTE and DOC toolbars opens the plugin screen and fetches at once. It calls `GET /v1/device/pending`, saves each waiting PDF as `<Title> [<docid>].pdf` in `Document/Inkloop/`, then `POST /v1/device/ack` for each one. It never overwrites a file. A PDF that is already there is acknowledged again but left alone. The screen shows a line such as "3 new documents" and an Open button for each new file.
- **Done**: the check-box button in the DOC toolbar, shown while a PDF is open. It reads the open file's `<name>.pdf.mark` sidecar and uploads it to `POST /v1/device/ink?doc_id=…&done=true`. A toast confirms it ("Sent: 4 pages of ink. inkloop is reading it now."). If something goes wrong, the plugin screen opens with the reason: not an inkloop document, no saved ink yet, offline, or a bad token.

**Status: none of this has run on a Manta.** Everything below that touches the device is unverified. Work through the [device test checklist](#device-test-checklist) before relying on it.

## Two builds

| Build | Command | Needs | Fetch | Done |
|---|---|---|---|---|
| JS-only | `npm run build:js` → `build/outputs/inkloop-js.snplg` | Node | Shows "this build cannot save files" | Yes |
| Full | `npm run build` → `build/outputs/inkloop.snplg` | Node, JDK 17, Android SDK 35 (`npm run setup-toolchain`) | Yes | Yes |

Fetch needs a native module. React Native has no API that writes bytes to a file, and neither does `sn-plugin-lib`: its `FileUtils` can copy, rename and delete files, but it cannot write one. So the full build bundles [`react-native-fs`](https://github.com/itinance/react-native-fs). Ratta's `buildPlugin.sh` compiles it into an APK (`app.npk`) and lists `com.rnfs.RNFSPackage` in `reactPackages`. Done does not need the native module: it copies the sidecar into the plugin's private folder with the SDK and reads the copy as a Blob.

## Build

```sh
cd apps/plugin
npm install            # standalone: apps/plugin is not part of the root npm workspace
npm test               # vitest: core modules with fakes
npm run typecheck
npm run build:js       # JS-only package, works on any Mac with Node

npm run setup-toolchain   # once: JDK 17 + Android SDK into ~/.cache/inkloop-plugin-toolchain (~1.5 GB)
npm run build             # full package; fails loudly if app.npk / RNFSPackage are missing
```

`npm run build` runs Ratta's unmodified `buildPlugin.sh` from `@supernote-plugin/sn-plugin-template` 1.0.13. The `android/` folder is that template's, renamed to `com.inkloop`. The first Gradle run downloads Gradle 8.13 and its dependencies. It may also install NDK 27.1, which `android/build.gradle` names, if the SDK manager decides it needs it.

Built here: tests (49), typecheck, the Metro bundle and `inkloop-js.snplg`. Not built here: the full package, because this machine has no JDK or Android SDK.

Install either package by copying the `.snplg` into the tablet's `MyStyle` folder (USB with OpenMTP or Android File Transfer, Browse & Access, or Supernote Cloud). Then open **Settings > Apps > Plugins > Add Plugin** and pick the file (docs: "Your First Plugin"). To update, use Add Plugin again and pick the new file. Community notes say that reinstalling from the existing entry reuses the host's old copy.

## Settings: `MyStyle/inkloop.json`

There is no typing on the tablet. Create the file on the Mac and copy it into `MyStyle`, the same way as the plugin:

```json
{
  "hub_url": "https://inkloop.example.com",
  "token": "ilk_…",
  "folder": "Document/Inkloop"
}
```

- `hub_url`: must be `https://`. A port and a path prefix are fine. send-to-mac reports that the plugin host blocks plain HTTP.
- `token`: a device token. Create one with an admin token:
  ```sh
  inkloop token create --name manta --scopes device
  ```
  The token is printed once. Revoke it on the hub if the tablet is lost.
- `folder`: optional, default `Document/Inkloop`. It must be inside `Document`, `EXPORT`, `INBOX`, `MyStyle`, `Note` or `SCREENSHOT`, the only shared folders a plugin can write to. Keep it the same as the hub's `device.folder` (without `/Supernote/`) if you also use Dropbox.

The file is read again on every action, so an edit takes effect at once. The plugin screen shows the hub URL, a masked token and the folder. You can also open the screen from the gear next to inkloop in Settings > Apps > Plugins. The hub must have `device.delivery = "plugin"`, or Fetch says the hub delivers through Dropbox. Done works with either setting.

Permissions: the first use asks for file read, network and (for Fetch) file write. Choose **Always allow**. "Allow this time only" expires when the plugin closes, so you would be asked again each time.

## Layout

| Path | What |
|---|---|
| `src/core/` | Platform-free logic, unit-tested: `filename.ts` (same rule as `packages/core` `parseDeviceFilename`, copied), `config.ts`, `hub.ts` (client, timeouts, error mapping), `fetchDocs.ts` and `done.ts` (orchestration against injected interfaces) |
| `src/device/` | The only code that touches the tablet: `sdk.ts` (every `sn-plugin-lib` call, each with its source), `files.ts` (shared-storage reads, `react-native-fs`), `http.ts` (XMLHttpRequest), `actions.ts` (wiring) |
| `App.tsx`, `src/ui/` | The plugin screen: black on white, 96 px+ targets, no animation or pressed-state flashing, status as text |
| `index.js` | Buttons and listeners |
| `test/` | vitest with a fake hub and a fake file system |

## Where each platform call comes from

| Call | Source |
|---|---|
| `PluginManager.init/registerButton/registerButtonListener/registerConfigButton/showPluginView/closePluginView/getPluginDirPath/hasPermission/requestPermission` | docs.supernote.com API reference; button pattern from "Your First Plugin" |
| `showType: 0` button with `ToastAndroid` feedback | docs (PluginButton.showType); send-to-mac (works end to end on its author's device, NOTE and DOC) |
| `PluginCommAPI.getCurrentFilePath` | docs; used the same way by readwise-supernote-digest and export-Epub-to-pdf |
| `PluginFileAPI.getMarkPages(pdfPath)` | docs; export-Epub-to-pdf calls it with the PDF path and treats the result as 0-based pages (tested on Manta 3.31.45) |
| `PluginFileAPI.openFile(path, -1)` | docs |
| `FileUtils.exists/copyFile/deleteFile` | **Not in the docs.** Exported by sn-plugin-lib 0.2.3 (`src/module/NativeFileUtils.ts`); SuperClaude reads MyStyle files by copying them into the plugin folder this way |
| `XMLHttpRequest` with `responseType = 'blob'` on a `file://` path | SuperClaude (reads plugin-folder files this way); React Native's `BlobModule.supports` only handles `file://` for `blob`, so text is decoded with `FileReader.readAsText` |
| `XMLHttpRequest` to HTTPS with a Blob body and `timeout` | SuperClaude (HTTPS with XHR and a timeout from the tablet); RN `convertRequestBody` sends a Blob natively |
| `react-native-fs` `downloadFile/moveFile/mkdir/exists/unlink/copyFile/scanFile` | react-native-fs 2.20 API; SuperTask (ofples/supernote-plugin-research) ships RNFS and reports reads and writes in MyStyle working on a Manta with firmware 3.29.44 |
| Native modules load at all | export-Epub-to-pdf ships a Kotlin module and was tested on a Manta with 3.31.45; send-to-mac ships a Java module |
| No `new URL()` | React Native 0.79's `URL` throws on `.protocol`, `.origin` and `.pathname` (`Libraries/Blob/URL.js`), so URLs are checked with regexes |

## Device test checklist

Install the full build if you can (otherwise skip 5–6). Put `MyStyle/inkloop.json` in place and use a test item. On the Mac, `inkloop status <id>` (or `GET /v1/items/:id`) shows the hub's side. Riskiest first:

1. **Is the sidecar current while the document is still open?** Open an inkloop PDF, write on a page you have not touched before, and tap Done at once without leaving the document. On the hub, check that the ink received includes that page (the item's events show `ink.received` with a byte count; the review shows the page).
   *If it fails:* the reader keeps ink in memory until the document closes, and there is no documented DOC save call (`saveCurrentNote` is NOTE-only). Done would then send stale ink and finish the item early. The fix is to always leave the document (back to the file list), reopen it and tap Done. Make that the documented habit, or have Done refuse unless the PDF was just opened. Try also whether turning the page is enough to save.
2. **Can the plugin read files in shared storage?** Open the inkloop screen (toolbar button or the gear in Settings > Apps > Plugins). The Settings block should show your hub URL and a masked token.
   *If it shows "No settings yet" with the file present, or "Could not read":* `FileUtils.copyFile` from MyStyle into the plugin folder, or the `file://` Blob read of the copy, does not work on 3.31.45. Done reads the `.mark` the same way, so it will fail too. In the full build, `react-native-fs` copy is tried as a fallback. If that also fails, note the error text.
3. **Does Done upload the `.mark` intact?** After a successful Done, compare the hub's stored sidecar (`items/<id>/ink/<sha256>.mark` in R2, or the byte count in the event) with the file on the tablet: same size, and the review should render. Also check that the toast says the right number of pages.
   *If the size is 0 or wrong:* the Blob request body did not carry the file (RN XHR `send(blob)`). Note the hub's error (`empty_content` = body arrived empty).
4. **Do the Done button and its toast appear?** In DOC with a PDF open, the toolbar should show the check-box button. In NOTE it should show only the inkloop arrow. After tapping Done, a toast appears near the top.
   *If there is no toast:* `ToastAndroid` is refused in DOC. Success is then silent, and you have to check the hub. Errors still open the plugin screen.
5. **(Full build) Does Fetch save a PDF into Document?** With `device.delivery = "plugin"` and one rendered item, tap the inkloop button. You should see "1 new document", the file in the file list under `Document/Inkloop/` (no `.part` file left behind), and the item `delivered` on the hub.
   *If "This build cannot save files":* the package has no `app.npk`/`RNFSPackage` (check `unzip -l`), or the host did not load the native module. *If a write error:* FILE:WRITE was not granted, or RNFS cannot write to `Document` on this firmware.
6. **Does a fetched PDF open and annotate normally?** Tap Open, or find it in the file list, write on it, close it, and check that `<name>.pdf.mark` appears next to it. Then run Done.
   *If the file list does not show it until later:* the tablet's file index did not notice the new file (the best-effort `RNFS.scanFile` did not help). A restart or a folder refresh may be needed.
7. **Do the error paths read well?** In airplane mode, tap Done: you should see "Could not reach the hub. Check Wi-Fi and try again." Tap Done on a non-inkloop PDF: you should see "… is not an inkloop document". Run Fetch twice: the second run should say "No new documents."
8. **Do permissions persist?** Choose "Always allow" once, then close and reopen the plugin. You should not be asked again.

## Known gaps

- No queue: if Done fails, tap it again when back online. Uploads are idempotent on the hub (same bytes, same sha256).
- No on-device settings editor. The JS-only build cannot write files, so settings come from the file only.
- `getMarkPages` is used only for the page count in the message. If it fails, the message gives the size in KB instead.
